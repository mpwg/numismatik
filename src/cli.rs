// SPDX-License-Identifier: AGPL-3.0-or-later
//! Lokale Verwaltung. Nur der Export schreibt Binärdaten auf die Standardausgabe.

use crate::{Error, Result, check, external, photo, store};
use flate2::{Compression, write::GzEncoder};
use rusqlite::{Connection, TransactionBehavior, params};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::io::{self, Write};
use std::path::Path;
use std::time::Duration;

fn field<'a>(obj: &'a Value, key: &str) -> Result<&'a str> {
    obj[key]
        .as_str()
        .ok_or_else(|| Error::bad(format!("Textfeld „{key}“ fehlt.")))
}

fn load_picture(root: &Path, meta: &Value) -> Result<photo::Picture> {
    let path = external(&root.join(field(meta, "pfad")?))?;
    check(path.starts_with(root), "Ungültiger Bildpfad.")?;
    let info = path.metadata()?;
    check(
        info.is_file() && info.len() <= photo::MAX_BYTES as u64,
        "Ungültige Bilddatei.",
    )?;
    let pic = photo::picture(
        fs::read(path)?,
        meta["quelldatei"].as_str().unwrap_or_default(),
    )?;
    check(
        meta["sha256"] == pic.digest && meta["breite"] == pic.width && meta["hoehe"] == pic.height,
        "Bild stimmt nicht mit der Fotoliste überein.",
    )?;
    Ok(pic)
}

pub(crate) fn migrate(db: &Connection, file: &Path) -> Result<Value> {
    if db.prepare("SELECT 1 FROM containers UNION ALL SELECT 1 FROM batches UNION ALL SELECT 1 FROM types")?.exists([])? {
        return Err(Error::new(409, "Erstimport nur in einen leeren Bestand."));
    }
    let path = external(file)?;
    let dir = path.parent().ok_or_else(|| Error::bad("Ordner fehlt."))?;
    let data: Value = serde_json::from_slice(&fs::read(&path)?)?;
    let album = &data["album"];
    let id = field(album, "id")?;
    let country = field(album, "land")?;
    let entries = data["muenzen"]
        .as_array()
        .ok_or_else(|| Error::bad("Münzliste fehlt."))?;
    store::add_types(db, &data["ausgaben"])?;

    // Blattreihenfolge und die Reihenfolge innerhalb jedes Blatts bestimmen die laufenden IDs.
    let mut sheets = BTreeMap::<i64, Vec<Value>>::new();
    for coin in entries {
        let sheet = coin["blatt"]
            .as_i64()
            .ok_or_else(|| Error::bad("Blatt fehlt."))?;
        check(
            coin["album"] == id
                && coin["fotoVorn"] == format!("{sheet}v")
                && coin["fotoHinten"] == format!("{sheet}r"),
            "Unklare Fotozuordnung.",
        )?;
        let mut item = coin.clone();
        item["land"] = country.into();
        sheets.entry(sheet).or_default().push(item);
    }
    let photos = &data["fotos"];
    for (sheet, items) in sheets {
        let info = json!({
            "album": id, "name": album["name"], "art": "Album",
            "blatt": sheet, "modus": "umblättern", "anzahl": items.len(),
        });
        let pictures = [
            (
                "vorn".to_owned(),
                load_picture(dir, &photos[format!("{sheet}v")])?,
            ),
            (
                "hinten".to_owned(),
                load_picture(dir, &photos[format!("{sheet}r")])?,
            ),
        ];
        let uid = store::new_batch(db, &info, &pictures)?;
        store::add_coins(db, &uid, &Value::Array(items), true)?;
    }
    if let Some(cover) = photos.get("einband") {
        store::save_pic(db, Some(id), None, "einband", &load_picture(dir, cover)?)?;
    }
    db.execute(
        "UPDATE containers SET updated=?, country=? WHERE id=?",
        params![field(album, "stand")?, country, id],
    )?;

    // Vor dem Commit aus SQLite zurücklesen und mit allen ursprünglichen Angaben vergleichen.
    let collection = store::collection(db)?;
    let mut imported = HashMap::new();
    for coin in collection["muenzen"]
        .as_array()
        .ok_or_else(|| Error::bad("Münzliste fehlt."))?
    {
        imported.insert(field(coin, "id")?, coin);
    }
    let count = imported.len();
    for coin in entries {
        let saved = imported
            .remove(field(coin, "id")?)
            .ok_or_else(|| Error::bad("Abweichende Münzkennung."))?;
        check(
            coin.as_object().is_some_and(|fields| {
                fields.iter().all(|(k, v)| {
                    matches!(k.as_str(), "fotoVorn" | "fotoHinten") || saved.get(k) == Some(v)
                })
            }),
            "Abweichung bei der Übernahme.",
        )?;
    }
    check(imported.is_empty(), "Abweichende Anzahl bei der Übernahme.")?;
    Ok(json!({"anzahl": count}))
}

fn put<W: Write>(archive: &mut tar::Builder<W>, name: &str, data: &[u8]) -> io::Result<()> {
    let mut header = tar::Header::new_ustar();
    header.set_mode(0o600);
    header.set_size(data.len() as u64);
    archive.append_data(&mut header, name, data)
}

pub fn bundle<W: Write>(db: &Connection, uid: &str, output: W) -> Result<()> {
    let mut batch = store::one_batch(db, store::key(uid)?)?;
    // Für die Serie nur ihre eigenen Bildmarkierungen exportieren.
    // Der heutige Ort kann vom Aufnahmeort in serie.json abweichen.
    batch["zuordnungen"]=Value::Array(store::json_rows(db,
        "SELECT json_object('id',printf('M%04d',m.num),'version',m.version,
             'fotoVorn',c.front,'fotoHinten',c.back,'vorn',json(c.front_region),'hinten',json(c.back_region),
             'reihe',c.row_no,'fach',c.pocket,'lage',c.position,
             'ort',json_object('album',coalesce(m.box,a.box),'blatt',a.sheet,'bereich',m.area,
                   'reihe',m.row_no,'fach',m.pocket,'lage',m.position))
         FROM captures c JOIN coins m ON c.num=m.num LEFT JOIN areas a ON a.id=m.area
         WHERE c.batch=? ORDER BY c.rowid",[uid])?);
    let mut archive = tar::Builder::new(GzEncoder::new(output, Compression::fast()));
    let mut stmt = db.prepare(
        "SELECT p.digest,f.avif FROM pictures p JOIN files f ON p.id=f.id
         WHERE p.id=? AND p.batch=?",
    )?;
    let photos = batch["fotos"]
        .as_array_mut()
        .ok_or_else(|| Error::bad("Fotoliste fehlt."))?;
    for (i, p) in photos.iter_mut().enumerate() {
        let mut rows = stmt.query([field(p, "id")?, uid])?;
        let row = rows.next()?.ok_or_else(|| Error::bad("Fotodatei fehlt."))?;
        let side = field(p, "seite")?;
        check(
            matches!(side, "vorn" | "hinten" | "detail"),
            "Ungültige Bildseite.",
        )?;
        let view = format!("{}-{side}.avif", i + 1);
        let avif = row
            .get_ref(1)?
            .as_blob()
            .map_err(|_| Error::bad("Fotodatei fehlt."))?;
        put(&mut archive, &view, avif)?;
        p["ansicht"] = view.into();
        p["sha256"] = hex::encode(Sha256::digest(avif)).into();
        p["eingangSha256"] = row.get::<_, String>(0)?.into();
    }
    put(&mut archive, "serie.json", &serde_json::to_vec(&batch)?)?;
    let template = json!({"serie": uid, "ausgaben": {}, "muenzen": []});
    put(
        &mut archive,
        "ergebnis.json",
        &serde_json::to_vec(&template)?,
    )?;
    archive.into_inner()?.finish()?.flush()?;
    Ok(())
}

fn integrity(db: &Connection) -> Result<(String, i64)> {
    let result = db.query_row("PRAGMA integrity_check", [], |row| row.get(0))?;
    let references = db.query_one("SELECT count(*) FROM pragma_foreign_key_check", [], |row| {
        row.get(0)
    })?;
    Ok((result, references))
}

pub fn status(db: &Connection) -> Result<Value> {
    let (result, references) = integrity(db)?;
    let count = |sql| db.query_one(sql, [], |row| row.get::<_, i64>(0));
    Ok(json!({
        "muenzen": count("SELECT count(*) FROM coins")?,
        "bilder": count("SELECT count(*) FROM files")?,
        "offen": count("SELECT count(*) FROM batches WHERE finished IS NULL")?,
        "integritaet": result, "verweise": references,
    }))
}

pub fn backup(db: &Connection, file: &Path) -> Result<()> {
    let path = external(file)?;
    check(!path.try_exists()?, "Sicherungsdatei existiert bereits.")?;
    // Erst die geprüfte, geschlossene Kopie unter dem endgültigen Namen bereitstellen.
    let dir = path
        .parent()
        .ok_or_else(|| Error::bad("Zielordner fehlt."))?;
    let temp = tempfile::NamedTempFile::new_in(dir)?;
    {
        let mut target = Connection::open(temp.path())?;
        rusqlite::backup::Backup::new(db, &mut target)?.run_to_completion(
            128,
            Duration::from_millis(5),
            None,
        )?;
        let (result, references) = integrity(&target)?;
        check(result == "ok" && references == 0, "Backup ungültig.")?;
    }
    temp.persist_noclobber(path).map_err(|error| error.error)?;
    Ok(())
}

pub fn run(db: &mut Connection, args: &[String]) -> Result<()> {
    let action = args.first().map_or("", String::as_str);
    let file = match action {
        "init" | "status" | "list" | "dump" => {
            check(args.len() == 1, "Unerwartetes Argument.")?;
            ""
        }
        "migrate" | "export" | "draft" | "save" | "preview" | "accept" | "backup" => {
            check(
                args.len() == 2 && !args[1].is_empty(),
                "Datei oder Serienkennung fehlt.",
            )?;
            args[1].as_str()
        }
        _ => return Err(Error::bad("Unbekannter Befehl.")),
    };
    if action == "backup" {
        return backup(db, Path::new(file));
    }
    let result = match action {
        "save" | "preview" | "accept" => {
            // Auf Eingabe warten, bevor die Schreibsperre angefordert wird.
            let data: Value = if file == "-" {
                serde_json::from_reader(io::stdin().lock())?
            } else {
                serde_json::from_slice(&fs::read(external(Path::new(file))?)?)?
            };
            let uid = field(&data, "serie")?;
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let op = match action {
                "save" => "speichern",
                "preview" => "pruefen",
                _ => "uebernehmen",
            };
            let result = crate::draft::run(&tx, uid, op, &data)?;
            tx.commit()?;
            result
        }
        "migrate" => {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let result = migrate(&tx, Path::new(file))?;
            tx.commit()?;
            result
        }
        _ => {
            let tx = db.transaction()?;
            let result = match action {
                "export" => return bundle(&tx, file, io::stdout().lock()),
                "draft" => crate::draft::read(&tx, file)?,
                "list" => store::batches(&tx, None)?,
                "dump" => store::collection(&tx)?,
                _ => status(&tx)?,
            };
            tx.commit()?;
            result
        }
    };
    writeln!(io::stdout().lock(), "{result}")?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Cursor, Read};

    fn sample(tint: u8) -> Vec<u8> {
        let mut png = Cursor::new(Vec::new());
        image::RgbImage::from_pixel(64, 64, image::Rgb([tint, 0, 0]))
            .write_to(&mut png, image::ImageFormat::Png)
            .unwrap();
        png.into_inner()
    }

    #[test]
    fn export_has_one_avif_and_distinct_digests() -> Result<()> {
        let db = Connection::open_in_memory()?;
        db.execute_batch(include_str!("schema.sql"))?;
        let png = sample(10);
        let input_sum = hex::encode(Sha256::digest(&png));
        let info = json!({
            "album":"TEST", "name":"Muster", "art":"Album", "blatt":1, "modus":"einseitig"
        });
        let pictures = [("vorn".to_owned(), photo::picture(png, "bild.png")?)];
        let uid = store::new_batch(&db, &info, &pictures)?;
        store::apply_batch(
            &db,
            &uid,
            &json!({"serie":uid,"ausgaben":{"T":{"name":"Test"}},
            "muenzen":[{"typ":"T","reihe":1,"fach":2,"vorn":[32,32,8,0]}]}),
        )?;
        crate::orte::move_coin(&db, "M0001", &json!({"version":1,"ort":null}))?;
        let mut bytes = vec![];
        bundle(&db, &uid, &mut bytes)?;
        let mut archive = tar::Archive::new(flate2::read::GzDecoder::new(bytes.as_slice()));
        let mut files = HashMap::new();
        for entry in archive.entries()? {
            let mut entry = entry?;
            let mut data = vec![];
            entry.read_to_end(&mut data)?;
            assert_eq!(entry.header().mode()?, 0o600);
            files.insert(entry.path()?.to_string_lossy().into_owned(), data);
        }
        assert_eq!(files.len(), 3);
        let template: Value = serde_json::from_slice(&files["ergebnis.json"])?;
        assert_eq!(template, json!({"serie":uid, "ausgaben":{}, "muenzen":[]}));
        let manifest: Value = serde_json::from_slice(&files["serie.json"])?;
        assert_eq!(manifest["zuordnungen"][0]["fach"], 2);
        assert!(manifest["zuordnungen"][0]["ort"]["fach"].is_null());
        let photo = &manifest["fotos"][0];
        let avif = &files["1-vorn.avif"];
        assert_eq!(&avif[4..12], b"ftypavif");
        assert_eq!(photo["ansicht"], "1-vorn.avif");
        assert!(photo.get("original").is_none());
        assert_eq!(photo["sha256"], hex::encode(Sha256::digest(avif)));
        assert_eq!(photo["eingangSha256"], input_sum);
        Ok(())
    }

    #[test]
    fn migrate_checks_photos_and_rolls_back() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let mut db = crate::init(&dir.path().join("test.sqlite3"))?;
        let file = dir.path().join("index.json");
        let args = ["migrate".into(), file.to_string_lossy().into_owned()];
        let mut index = json!({
            "album":{"id":"TEST","name":"Muster","land":"Testland","stand":"2024-01-01"},
            "ausgaben":{"TEST":{"name":"Mustermünze"}},
            "muenzen":[{
                "id":"M9009","album":"TEST","blatt":2,"reihe":1,"fach":1,"typ":"TEST",
                "fotoVorn":"2v","fotoHinten":"2r","vorn":[30,30,40,0],"hinten":[31,32,41,90]
            }]
        });
        for (i, key) in ["2v", "2r", "einband"].into_iter().enumerate() {
            let name = format!("{key}.png");
            let path = dir.path().join(&name);
            fs::write(&path, sample(i as u8))?;
            index["fotos"][key] = json!({
                "pfad": name, "breite": 64, "hoehe": 64,
                "sha256":hex::encode(Sha256::digest(fs::read(path)?))
            });
        }
        let mut damaged = index.clone();
        damaged["fotos"]["einband"]["sha256"] = "falsch".into();
        fs::write(&file, serde_json::to_vec(&damaged)?)?;
        assert!(run(&mut db, &args).is_err());
        assert_eq!(store::boxes(&db)?, json!({}));
        assert_eq!(status(&db)?["bilder"], 0);

        fs::write(&file, serde_json::to_vec(&index)?)?;
        run(&mut db, &args)?;
        assert_eq!(run(&mut db, &args).unwrap_err().status, 409);
        let collection = store::collection(&db)?;
        assert_eq!(collection["muenzen"][0]["id"], "M9009");
        assert_eq!(collection["muenzen"][0]["land"], "Testland");
        assert_eq!(collection["alben"]["TEST"]["stand"], "2024-01-01");
        assert_eq!(status(&db)?["bilder"], 3);
        Ok(())
    }

    #[test]
    fn backup_includes_wal_and_never_overwrites() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let db = crate::init(&dir.path().join("test.sqlite3"))?;
        let path = dir.path().join("kopie.sqlite3");
        db.execute(
            "INSERT INTO containers(id,name,kind) VALUES('TEST','Muster','Album')",
            [],
        )?;
        backup(&db, &path)?;
        db.execute("DELETE FROM containers", [])?;
        assert!(backup(&db, &path).is_err());
        let copy = crate::connect(&path)?;
        assert_eq!(store::boxes(&copy)?["TEST"]["name"], "Muster");
        assert_eq!(integrity(&copy)?, ("ok".into(), 0));
        Ok(())
    }
}
