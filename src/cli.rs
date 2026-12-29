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

fn read_local(root: &Path, name: &str) -> Result<Vec<u8>> {
    let path = external(&root.join(name))?;
    check(path.starts_with(root), "Ungültiger Bildpfad.")?;
    let info = path.metadata()?;
    check(
        info.is_file() && info.len() <= photo::MAX_BYTES as u64,
        "Ungültige Bilddatei.",
    )?;
    Ok(fs::read(path)?)
}

pub(crate) fn require_empty(db: &Connection) -> Result<()> {
    if db.prepare("SELECT 1 FROM containers UNION ALL SELECT 1 FROM batches UNION ALL SELECT 1 FROM types")?.exists([])? {
        return Err(Error::new(409, "Erstimport nur in einen leeren Bestand."));
    }
    Ok(())
}

struct Sheet {
    info: Value,
    coins: Value,
    pictures: [(String, photo::Picture); 2],
}

pub(crate) struct Migration {
    index: Value,
    sheets: Vec<Sheet>,
    cover: Option<photo::Picture>,
}

fn prepare_local(file: &Path) -> Result<Migration> {
    let path = external(file)?;
    let dir = path.parent().ok_or_else(|| Error::bad("Ordner fehlt."))?;
    let index = serde_json::from_slice(&fs::read(&path)?)?;
    prepare_migration(index, |name| read_local(dir, name))
}

// Dateizugriffe und AVIF-Konvertierung erfolgen ohne SQLite-Schreibsperre.
// Bei HTTP kann der Leser ausschließlich bereits hochgeladene Daten liefern.
pub(crate) fn prepare_migration(
    data: Value,
    mut read: impl FnMut(&str) -> Result<Vec<u8>>,
) -> Result<Migration> {
    let album = &data["album"];
    let id = field(album, "id")?;
    let country = field(album, "land")?;
    let entries = data["muenzen"]
        .as_array()
        .filter(|entries| !entries.is_empty())
        .ok_or_else(|| Error::bad("Münzliste fehlt."))?;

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
    let photos = data["fotos"]
        .as_object()
        .ok_or_else(|| Error::bad("Fotoliste fehlt."))?;
    check(
        photos.len() == sheets.len() * 2 + usize::from(photos.contains_key("einband"))
            && sheets.keys().all(|n| {
                photos.contains_key(&format!("{n}v")) && photos.contains_key(&format!("{n}r"))
            }),
        "Die Fotoliste muss je belegtem Blatt genau ein Bildpaar und optional den Einband enthalten.",
    )?;
    let mut load = |meta: &Value| -> Result<photo::Picture> {
        let pic = photo::picture(
            read(field(meta, "pfad")?)?,
            meta["quelldatei"].as_str().unwrap_or_default(),
        )?;
        check(
            meta["sha256"] == pic.digest
                && meta["breite"] == pic.width
                && meta["hoehe"] == pic.height,
            "Bild stimmt nicht mit der Fotoliste überein.",
        )?;
        Ok(pic)
    };
    let mut ready = Vec::with_capacity(sheets.len());
    for (sheet, items) in sheets {
        let info = json!({
            "album": id, "name": album["name"], "art": "Album",
            "blatt": sheet, "modus": "umblättern", "anzahl": items.len(),
        });
        let pictures = [
            ("vorn".to_owned(), load(&photos[&format!("{sheet}v")])?),
            ("hinten".to_owned(), load(&photos[&format!("{sheet}r")])?),
        ];
        ready.push(Sheet {
            info,
            coins: Value::Array(items),
            pictures,
        });
    }
    let cover = photos.get("einband").map(load).transpose()?;
    Ok(Migration {
        index: data,
        sheets: ready,
        cover,
    })
}

pub(crate) fn migrate(db: &Connection, migration: Migration) -> Result<Value> {
    // Ein anderer Schreiber kann während der Vorbereitung importiert haben.
    require_empty(db)?;
    let Migration {
        index: data,
        sheets,
        cover,
    } = migration;
    let album = &data["album"];
    let id = field(album, "id")?;
    let country = field(album, "land")?;
    let entries = data["muenzen"]
        .as_array()
        .ok_or_else(|| Error::bad("Münzliste fehlt."))?;
    let photos = data["fotos"]
        .as_object()
        .ok_or_else(|| Error::bad("Fotoliste fehlt."))?;
    store::add_types(db, &data["ausgaben"])?;
    for sheet in sheets {
        let uid = store::new_batch(db, &sheet.info, &sheet.pictures)?;
        store::add_coins(db, &uid, &sheet.coins, true)?;
    }
    if let Some(cover) = cover {
        store::save_pic(db, Some(id), None, "einband", &cover)?;
    }
    db.execute(
        "UPDATE containers SET updated=?, country=? WHERE id=?",
        params![field(album, "stand")?, country, id],
    )?;

    // Vor dem Commit aus SQLite zurücklesen und mit allen ursprünglichen Angaben vergleichen.
    let mut saved_photos = db.prepare(
        "SELECT CASE p.side WHEN 'einband' THEN 'einband' WHEN 'vorn' THEN b.sheet||'v'
             WHEN 'hinten' THEN b.sheet||'r' ELSE '' END, p.digest
         FROM pictures p LEFT JOIN batches b ON p.batch=b.id
         JOIN files f ON f.id=p.id JOIN previews v ON v.id=p.id
         WHERE length(f.avif)>0 AND length(v.avif)>0",
    )?;
    let digests = saved_photos
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
        .collect::<rusqlite::Result<HashMap<_, _>>>()?;
    check(
        digests.len() == photos.len()
            && photos.iter().all(|(id, photo)| {
                digests
                    .get(id)
                    .is_some_and(|digest| photo["sha256"] == *digest)
            }),
        "Abweichung bei den übernommenen Fotos.",
    )?;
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
    let template =
        json!({"serie": uid, "fotosatz":batch["fotosatz"], "ausgaben": {}, "muenzen": []});
    put(
        &mut archive,
        "ergebnis.json",
        &serde_json::to_vec(&template)?,
    )?;
    archive.into_inner()?.finish()?.flush()?;
    Ok(())
}

// Aktuelle Fotos und ursprüngliche Münzserie können nach einer neuen Aufnahme
// voneinander abweichen. Maßgeblich ist die konkrete Bildzuordnung.
fn invalid_capture(db: &Connection, version: i64) -> Result<bool> {
    let pairs = if version >= 9 {
        // Zusätzliche Einzelbilder dürfen nie als Hauptbild eingesetzt oder
        // mit einer anderen Aufnahme zu einem neuen Paar kombiniert werden.
        "UNION ALL SELECT 1 FROM supplements s WHERE s.num=m.num
            AND s.kind='paar' AND s.id=m.front AND s.back=m.back"
    } else {
        ""
    };
    if db
        .prepare(&format!(
            "SELECT 1 FROM coins m WHERE NOT EXISTS (
        SELECT 1 FROM captures c WHERE c.num=m.num AND c.front=m.front AND c.back IS m.back
        {pairs}
    ) UNION ALL
    SELECT 1 FROM captures c
    JOIN pictures f ON f.id=c.front LEFT JOIN pictures b ON b.id=c.back
    WHERE f.batch IS NOT c.batch OR (c.back IS NOT NULL AND b.batch IS NOT c.batch)
    LIMIT 1"
        ))?
        .exists([])?
    {
        return Ok(true);
    }
    if version < 9 {
        return Ok(false);
    }
    Ok(db.prepare(
        "SELECT 1 FROM supplements s JOIN pictures f ON f.id=s.id LEFT JOIN pictures b ON b.id=s.back
         WHERE f.batch IS NOT NULL OR b.batch IS NOT NULL OR f.box IS NOT NULL OR b.box IS NOT NULL
            OR f.side <> CASE s.kind WHEN 'paar' THEN 'vorn' WHEN 'rand' THEN 'detail' ELSE s.kind END
            OR b.side <> 'hinten' OR EXISTS (SELECT 1 FROM supplements x WHERE x.id=s.back)
         UNION ALL
         SELECT 1 FROM pictures p
         WHERE p.batch IS NULL AND p.box IS NULL AND p.side <> 'einband'
           AND NOT EXISTS (SELECT 1 FROM supplements s WHERE s.id=p.id OR s.back=p.id)
         LIMIT 1"
    )?.exists([])?)
}

const INVALID_COVER: &str = "
    SELECT 1 FROM containers c JOIN pictures p ON c.cover=p.id
    WHERE p.box IS NOT c.id COLLATE NOCASE LIMIT 1";

fn integrity(db: &Connection) -> Result<(String, i64)> {
    let mut result: String = db.query_row("PRAGMA integrity_check", [], |row| row.get(0))?;
    let references = db.query_one("SELECT count(*) FROM pragma_foreign_key_check", [], |row| {
        row.get(0)
    })?;
    // Ein Fremdschlüssel entdeckt verwaiste Dateien, aber keine fehlenden
    // Bilddaten zu vorhandenen Metadaten. Vor dem AVIF-Upgrade galten andere Spalten.
    if result == "ok" {
        let version: i64 = db.query_one("PRAGMA user_version", [], |r| r.get(0))?;
        let sql = match version {
            1 | 2 => {
                "SELECT count(*) FROM pictures p LEFT JOIN files f ON f.id=p.id
                 WHERE coalesce(length(f.original),0)=0"
            }
            _ => {
                "SELECT count(*) FROM pictures p LEFT JOIN files f ON f.id=p.id
                 LEFT JOIN previews v ON v.id=p.id
                 WHERE coalesce(length(f.avif),0)=0 OR coalesce(length(v.avif),0)=0"
            }
        };
        let missing: i64 = db.query_one(sql, [], |r| r.get(0))?;
        if missing > 0 {
            let noun = if missing == 1 {
                "Aufnahme"
            } else {
                "Aufnahmen"
            };
            result = format!("Fehlende oder leere Bilddaten bei {missing} {noun}.");
        } else if version >= 6 && invalid_capture(db, version)? {
            result = "Fehlende oder widersprüchliche Bildzuordnung.".into();
        } else if version >= 7 && db.prepare(INVALID_COVER)?.exists([])? {
            result = "Einband gehört zu einem anderen Behälter.".into();
        }
    }
    Ok((result, references))
}

// Die explizite Stichprobe braucht den Bilddecoder. Eine Sicherung muss
// unabhängig davon auf einem reinen SQLite-System möglich bleiben.
fn image_sample(db: &Connection) -> Result<usize> {
    let version: i64 = db.query_one("PRAGMA user_version", [], |r| r.get(0))?;
    let legacy = matches!(version, 1 | 2);
    let mut samples = db.prepare(
        "SELECT id, width, height, digest FROM pictures WHERE rowid IN
         ((SELECT min(rowid) FROM pictures), (SELECT max(rowid) FROM pictures))",
    )?;
    let mut rows = samples.query([])?;
    let mut count = 0;
    while let Some(row) = rows.next()? {
        let id: String = row.get(0)?;
        let dims: (u32, u32) = (row.get(1)?, row.get(2)?);
        let image = if legacy {
            let raw: Vec<u8> =
                db.query_one("SELECT original FROM files WHERE id=?", [&id], |r| r.get(0))?;
            check(
                hex::encode(Sha256::digest(&raw)) == row.get::<_, String>(3)?,
                "Prüfsumme der Eingabe weicht ab.",
            )?;
            photo::decode_original(&raw)?
        } else {
            let preview: Vec<u8> =
                db.query_one("SELECT avif FROM previews WHERE id=?", [&id], |r| r.get(0))?;
            photo::decode_container(&preview)?;
            let avif: Vec<u8> =
                db.query_one("SELECT avif FROM files WHERE id=?", [&id], |r| r.get(0))?;
            photo::decode_container(&avif)?
        };
        check(
            (image.width(), image.height()) == dims,
            "Bildgröße weicht ab.",
        )?;
        count += 1;
    }
    Ok(count)
}

fn status_with_images(db: &Connection) -> Result<Value> {
    let mut report = status(db)?;
    if report["integritaet"] == "ok" && report["verweise"] == 0 {
        match image_sample(db) {
            Ok(n) => report["bildstichprobe"] = n.into(),
            Err(error) => {
                report["integritaet"] = format!("Bildstichprobe fehlgeschlagen. {error}").into()
            }
        }
    }
    Ok(report)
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
        use rusqlite::backup::{Backup, StepResult};

        let mut target = Connection::open(temp.path())?;
        // Auf der tatsächlichen Quelle genau einen Lesestand festhalten.
        // Im WAL dürfen andere Verbindungen während der Kopie weiter schreiben.
        let snapshot = db
            .is_autocommit()
            .then(|| rusqlite::Transaction::new_unchecked(db, TransactionBehavior::Deferred))
            .transpose()?;
        db.prepare("SELECT 1 FROM sqlite_schema LIMIT 1")?
            .exists([])?;
        {
            let copy = Backup::new(db, &mut target)?;
            let mut retries = 0;
            loop {
                match copy.step(128)? {
                    StepResult::Done => break,
                    StepResult::More => continue,
                    StepResult::Busy if retries < 3 => {
                        retries += 1;
                        std::thread::sleep(Duration::from_millis(25));
                    }
                    // Locked bedeutet, dass die Quelle selbst schreibt.
                    // Dann kann nur der Aufrufer die Sperre auflösen.
                    _ => return Err(Error::new(503, "Datenbank für Sicherung belegt.")),
                }
            }
        }
        if let Some(snapshot) = snapshot {
            snapshot.commit()?;
        }
        let (result, references) = integrity(&target)?;
        check(result == "ok" && references == 0, "Backup ungültig.")?;
    }
    temp.persist_noclobber(path).map_err(|error| error.error)?;
    Ok(())
}

pub fn arguments(args: &[String]) -> Result<(&str, &str)> {
    let action = args.first().map_or("", String::as_str);
    let file = match action {
        "status" if args.len() == 2 && args[1] == "--bilder" => "--bilder",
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
    Ok((action, file))
}

pub fn run(db: &mut Connection, args: &[String]) -> Result<()> {
    let (action, file) = arguments(args)?;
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
            require_empty(db)?;
            let prepared = prepare_local(Path::new(file))?;
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let result = migrate(&tx, prepared)?;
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
                "status" if file == "--bilder" => status_with_images(&tx)?,
                _ => status(&tx)?,
            };
            tx.commit()?;
            result
        }
    };
    writeln!(io::stdout().lock(), "{result}")?;
    if matches!(action, "status" | "init")
        && (result["integritaet"] != "ok" || result["verweise"] != 0)
    {
        return Err(Error::new(500, "Archivprüfung fehlgeschlagen."));
    }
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
        let photos = json!({"vorn":pictures[0].1.id,"hinten":null,"modus":"einseitig"});
        assert_eq!(
            template,
            json!({"serie":uid, "fotosatz":photos, "ausgaben":{}, "muenzen":[]})
        );
        let manifest: Value = serde_json::from_slice(&files["serie.json"])?;
        assert_eq!(template["fotosatz"], manifest["fotosatz"]);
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
        let mut extra = index.clone();
        extra["fotos"]["3v"] = index["fotos"]["2v"].clone();
        extra["fotos"]["3r"] = index["fotos"]["2r"].clone();
        let mut missing = index.clone();
        missing["fotos"].as_object_mut().unwrap().remove("2r");
        for invalid in [extra, missing] {
            fs::write(&file, serde_json::to_vec(&invalid)?)?;
            let err = run(&mut db, &args).unwrap_err();
            assert!(err.message.contains("Fotoliste"));
            assert_eq!(store::issues(&db)?, json!({}));
            assert_eq!(status(&db)?["bilder"], 0);
        }
        let mut empty = index.clone();
        empty["muenzen"] = json!([]);
        empty["fotos"] = json!({});
        fs::write(&file, serde_json::to_vec(&empty)?)?;
        assert_eq!(run(&mut db, &args).unwrap_err().status, 400);
        assert_eq!(store::issues(&db)?, json!({}));
        let mut damaged = index.clone();
        damaged["fotos"]["einband"]["sha256"] = "falsch".into();
        fs::write(&file, serde_json::to_vec(&damaged)?)?;
        assert!(run(&mut db, &args).is_err());
        assert_eq!(store::boxes(&db)?, json!({}));
        assert_eq!(status(&db)?["bilder"], 0);

        // Ein zweiter Schreiber kann während der Bildvorbereitung buchen.
        // Der Erstimport muss dies unter der späteren Schreibsperre erkennen.
        let other = crate::connect(&dir.path().join("test.sqlite3"))?;
        other.busy_timeout(std::time::Duration::ZERO)?;
        require_empty(&db)?;
        let root = dir.path().canonicalize()?;
        let prepared = prepare_migration(index.clone(), |name| {
            assert!(db.is_autocommit());
            if name == "2r.png" {
                other.execute(
                    "INSERT INTO containers(id,name,kind) VALUES('OTHER','A','Album')",
                    [],
                )?;
            }
            read_local(&root, name)
        })?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        assert_eq!(migrate(&tx, prepared).unwrap_err().status, 409);
        tx.rollback()?;
        assert_eq!(
            other.execute("DELETE FROM containers WHERE id='OTHER'", [])?,
            1
        );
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
    fn image_sample_checks_originals_on_pre_avif_archives() -> Result<()> {
        let db = Connection::open_in_memory()?;
        db.execute_batch(include_str!("schema.sql"))?;
        db.execute_batch(
            "DROP TABLE files; DROP TABLE previews;
             CREATE TABLE files(id TEXT PRIMARY KEY, original BLOB NOT NULL, jpeg BLOB NOT NULL) STRICT;",
        )?;
        let png = sample(33);
        let digest = hex::encode(Sha256::digest(&png));
        db.execute(
            "INSERT INTO pictures VALUES('pic',NULL,NULL,'einband',64,64,?,'png','')",
            [digest],
        )?;
        db.execute("INSERT INTO files VALUES('pic',?,X'00')", [png])?;
        for version in [1, 2] {
            db.pragma_update(None, "user_version", version)?;
            assert_eq!(status_with_images(&db)?["bildstichprobe"], 1);
        }
        db.execute_batch("UPDATE pictures SET digest='wrong';")?;
        assert_ne!(status_with_images(&db)?["integritaet"], "ok");
        Ok(())
    }

    #[test]
    fn image_sample_is_optional_and_backup_requires_active_captures() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let mut db = crate::init(&dir.path().join("test.sqlite3"))?;
        let copy = dir.path().join("backup.sqlite3");
        assert_eq!(status_with_images(&db)?["bildstichprobe"], 0);
        let batch = store::new_batch(
            &db,
            &json!({"album":"TEST", "name":"Test", "art":"Album", "blatt":1, "modus":"umblättern"}),
            &[
                ("vorn".to_owned(), photo::picture(sample(25), "v.png")?),
                ("hinten".to_owned(), photo::picture(sample(75), "h.png")?),
            ],
        )?;
        store::apply_batch(
            &db,
            &batch,
            &json!({"serie":batch, "ausgaben":{"T":{"name":"Test"}},
                "muenzen":[{"typ":"T","reihe":1,"fach":1,"vorn":[32,32,8,0],"hinten":[32,32,8,0]}]}),
        )?;
        let args = ["status".into(), "--bilder".into()];
        assert_eq!(status_with_images(&db)?["bildstichprobe"], 2);
        db.execute(
            "UPDATE previews SET avif=X'1234' WHERE id=(SELECT back FROM coins)",
            [],
        )?;
        assert_eq!(status(&db)?["integritaet"], "ok");
        assert!(run(&mut db, &args).is_err());
        db.execute("UPDATE captures SET back=NULL", [])?;
        assert_ne!(status(&db)?["integritaet"], "ok");
        assert!(backup(&db, &copy).is_err());
        assert!(!copy.exists());
        Ok(())
    }

    #[test]
    fn backup_rejects_missing_or_empty_image_data() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let mut db = crate::init(&dir.path().join("test.sqlite3"))?;
        let path = dir.path().join("kopie.sqlite3");
        db.execute_batch(
            "INSERT INTO containers(id,name,kind) VALUES('TEST','Muster','Album');
             INSERT INTO pictures VALUES('pic','TEST',NULL,'einband',64,64,'test','avif','');",
        )?;
        for change in [
            "INSERT INTO files VALUES('pic',X'01');",
            "INSERT INTO previews VALUES('pic',X'');",
            "UPDATE previews SET avif=X'02'; UPDATE files SET avif=X'';",
            "DELETE FROM files;",
        ] {
            db.execute_batch(change)?;
            let report = status(&db)?;
            assert_eq!(report["verweise"], 0);
            assert_ne!(report["integritaet"], "ok");
            assert!(run(&mut db, &["status".into()]).is_err());
            assert_eq!(backup(&db, &path).unwrap_err().message, "Backup ungültig.");
            assert!(!path.exists());
        }
        db.execute_batch("INSERT INTO files VALUES('pic',X'01');")?;
        backup(&db, &path)?;
        assert_eq!(status(&crate::connect(&path)?)?["integritaet"], "ok");
        Ok(())
    }

    #[test]
    fn backup_preserves_read_snapshot_and_refuses_its_own_write_transaction() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("test.sqlite3");
        let destination = dir.path().join("kopie.sqlite3");
        let mut reader = crate::init(&path)?;
        let writer = crate::connect(&path)?;
        writer.execute(
            "INSERT INTO containers(id,name,kind) VALUES('A','Alt','Album')",
            [],
        )?;
        writer.execute_batch(
            "CREATE TABLE fixture(data BLOB); INSERT INTO fixture VALUES(zeroblob(1048576));",
        )?;
        let snapshot = reader.transaction()?;
        assert_eq!(store::boxes(&snapshot)?["A"]["name"], "Alt");
        writer.execute("UPDATE containers SET name='Neu'", [])?;
        backup(&snapshot, &destination)?;
        assert!(!snapshot.is_autocommit());
        snapshot.commit()?;
        assert_eq!(
            store::boxes(&crate::connect(&destination)?)?["A"]["name"],
            "Alt"
        );
        assert_eq!(store::boxes(&reader)?["A"]["name"], "Neu");

        let other = dir.path().join("andere.sqlite3");
        let tx = reader.transaction_with_behavior(TransactionBehavior::Immediate)?;
        assert_eq!(backup(&tx, &other).unwrap_err().status, 503);
        assert!(!other.exists());
        tx.rollback()?;
        backup(&reader, &other)?;
        assert!(reader.is_autocommit());
        assert_eq!(store::boxes(&crate::connect(&other)?)?["A"]["name"], "Neu");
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
