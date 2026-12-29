// SPDX-License-Identifier: AGPL-3.0-or-later
//! Optionale, privat gespeicherte Listenausschnitte. Nur die CLI baut sie auf.

use crate::{Error, Result, check, photo, store};
use image::{Rgb, RgbImage, codecs::jpeg::JpegEncoder, imageops};
use rusqlite::{Connection, OpenFlags, params};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs, io,
    path::{Path, PathBuf},
};

const SIZE: u32 = 256;
const SCALE: f64 = 0.93;
const CACHE_ID: i64 = 0x4d494e31; // MIN1
const ALGORITHM: u32 = 1;
const SIDES: [(&str, &str, &str); 2] = [
    ("vorn", "fotoVorn", "miniVorn"),
    ("hinten", "fotoHinten", "miniHinten"),
];

struct Crop<'a> {
    photo: &'a str,
    x: f64,
    y: f64,
    size: f64,
}

fn crop<'a>(coin: &'a Value, side: &str, photo: &str) -> Option<(String, Crop<'a>)> {
    let num = store::coin_number(coin["id"].as_str()?).ok()?;
    let photo = coin[photo].as_str()?;
    let region = &coin[side];
    let x = region[0].as_f64()?;
    let y = region[1].as_f64()?;
    let size = region[2].as_f64()? * SCALE;
    // Die Drehung übernimmt der Browser, sie ändert den Bildinhalt nicht.
    let digest = Sha256::new()
        .chain_update(ALGORITHM.to_be_bytes())
        .chain_update(SIZE.to_be_bytes())
        .chain_update(x.to_be_bytes())
        .chain_update(y.to_be_bytes())
        .chain_update(size.to_be_bytes())
        .chain_update(photo)
        .finalize();
    let id = format!("{num:016x}{}", hex::encode(&digest[..24]));
    Some((id, Crop { photo, x, y, size }))
}

fn path(db: &Connection) -> Result<PathBuf> {
    db.path()
        .filter(|s| !s.is_empty())
        .and_then(|s| Path::new(s).parent())
        .map(|dir| dir.join("miniaturen.cache"))
        .ok_or_else(|| Error::bad("Archivpfad fehlt."))
}

fn open(path: &Path) -> Result<Connection> {
    let meta = fs::symlink_metadata(path)?;
    let invalid = "Miniaturdatei oder Zugriffsrechte ungültig.";
    check(meta.is_file(), invalid)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        check(meta.mode() & 0o077 == 0 && meta.nlink() == 1, invalid)?;
    }
    let db = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )?;
    db.busy_timeout(std::time::Duration::ZERO)?;
    db.execute_batch("PRAGMA trusted_schema=OFF;")?;
    let format: i64 = db.query_one("PRAGMA application_id", [], |r| r.get(0))?;
    check(format == CACHE_ID, invalid)?;
    Ok(db)
}

fn keys(path: &Path) -> Result<HashSet<String>> {
    let db = open(path)?;
    // Der Index enthält alle Kennungen. Keine JPEG-Daten in die Liste laden.
    Ok(db
        .prepare("SELECT id FROM thumbnails")?
        .query_map([], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?)
}

pub fn annotate(db: &Connection, coins: &mut [Value]) -> Result<()> {
    // Fehlende oder beschädigte Miniaturen dürfen den Katalog nie blockieren.
    let Ok(keys) = path(db).and_then(|p| keys(&p)) else {
        return Ok(());
    };
    for coin in coins {
        for (side, photo, field) in SIDES {
            if let Some((id, _)) = crop(coin, side, photo)
                && keys.contains(&id)
            {
                coin[field] = true.into();
            }
        }
    }
    Ok(())
}

fn valid(bytes: &[u8], digest: &[u8]) -> bool {
    bytes.starts_with(&[0xff, 0xd8])
        && bytes.ends_with(&[0xff, 0xd9])
        && Sha256::digest(bytes).as_slice() == digest
}

fn cached(path: &Path, id: &str) -> Result<Vec<u8>> {
    let cache = open(path)?;
    let (bytes, hash): (Vec<u8>, Vec<u8>) = cache.query_one(
        "SELECT jpeg, digest FROM thumbnails WHERE id=? AND length(jpeg)<=524288 AND length(digest)=32",
        [id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    check(valid(&bytes, &hash), "Miniatur unlesbar.")?;
    Ok(bytes)
}

pub fn read(db: &Connection, id: &str) -> Result<Vec<u8>> {
    let missing = || Error::new(404, "Miniatur fehlt.");
    let (coin, requested) = id.split_once('-').ok_or_else(missing)?;
    let num = store::coin_number(coin)?;
    let (side, photo, _) = SIDES
        .into_iter()
        .find(|(side, _, _)| *side == requested)
        .ok_or_else(missing)?;
    let coins = store::coin_rows(db, Some(num), false)?;
    let (key, _) = coins
        .first()
        .and_then(|coin| crop(coin, side, photo))
        .ok_or_else(missing)?;
    path(db)
        .and_then(|p| cached(&p, &key))
        .map_err(|_| missing())
}

fn render(source: &RgbImage, crop: &Crop<'_>) -> Result<Vec<u8>> {
    // Direkt im Zielraster abtasten, auch wenn der Ausschnitt über das Foto
    // hinausreicht. So bleiben Mittelpunkt und Speicherbedarf unabhängig vom Rand.
    let samples = SIZE * (crop.size / f64::from(SIZE)).ceil().clamp(1.0, 3.0) as u32;
    let offset = |px| ((f64::from(px) + 0.5) / f64::from(samples) - 0.5) * crop.size;
    let sampled = RgbImage::from_fn(samples, samples, |x, y| {
        let u = (crop.x + offset(x)) / f64::from(source.width());
        let v = (crop.y + offset(y)) / f64::from(source.height());
        imageops::sample_bilinear(source, u as f32, v as f32).unwrap_or(Rgb([0xdd, 0xd4, 0xc6])) // Hintergrund von .crop
    });
    let image = if samples > SIZE {
        imageops::thumbnail(&sampled, SIZE, SIZE)
    } else {
        sampled
    };
    let mut bytes = vec![];
    JpegEncoder::new_with_quality(&mut bytes, 86)
        .encode_image(&image)
        .map_err(|_| Error::new(500, "JPEG-Kodierung fehlgeschlagen."))?;
    Ok(bytes)
}

pub fn generate(db: &Connection) -> Result<Value> {
    let path = path(db)?;
    let coins = store::coin_rows(db, None, false)?;
    let mut pending = HashMap::new();
    for coin in &coins {
        for (side, photo, _) in SIDES {
            if let Some((id, region)) = crop(coin, side, photo) {
                pending.insert(id, region);
            }
        }
    }
    let total = pending.len();

    // Austausch erst nach erfolgreichem Abschluss. Bis dahin können Webanfragen
    // den alten Stand ohne Sperre lesen. Temporäre Datei im selben Verzeichnis.
    let tmp = tempfile::NamedTempFile::new_in(path.parent().unwrap())?;
    let mut out = Connection::open_with_flags(
        tmp.path(),
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )?;
    let tx = out.transaction()?;
    tx.pragma_update(None, "application_id", CACHE_ID)?;
    tx.execute_batch("CREATE TABLE thumbnails(id TEXT PRIMARY KEY, jpeg BLOB NOT NULL, digest BLOB NOT NULL) STRICT;")?;
    let mut insert = tx.prepare("INSERT INTO thumbnails VALUES(?,?,?)")?;
    match fs::symlink_metadata(&path) {
        Ok(_) => {
            let previous = open(&path)?;
            let mut rows = previous.prepare(
                "SELECT id, jpeg, digest FROM thumbnails WHERE length(jpeg)<=524288 AND length(digest)=32",
            )?;
            let mut rows = rows.query([])?;
            while let Some(row) = rows.next()? {
                let id: String = row.get(0)?;
                let bytes: Vec<u8> = row.get(1)?;
                let digest: Vec<u8> = row.get(2)?;
                if valid(&bytes, &digest) && pending.remove(&id).is_some() {
                    insert.execute(params![id, bytes, digest])?;
                }
            }
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => {}
        Err(e) => return Err(e.into()),
    }
    let created = pending.len();
    let mut groups = HashMap::<_, Vec<_>>::new();
    for (id, crop) in pending {
        groups.entry(crop.photo).or_default().push((id, crop));
    }
    let photos = groups.len();
    let mut file = db.prepare("SELECT avif FROM files WHERE id=?")?;
    for (photo, entries) in groups {
        let raw: Vec<u8> = file.query_one([photo], |r| r.get(0))?;
        let source = photo::decode_container(&raw)?.into_rgb8();
        for (id, crop) in entries {
            let bytes = render(&source, &crop)?;
            let digest = Sha256::digest(&bytes);
            insert.execute(params![id, bytes, digest.as_slice()])?;
        }
    }
    drop(insert);
    tx.commit()?;
    drop(out);
    tmp.persist(path).map_err(|e| e.error)?;
    Ok(json!({"miniaturen": total, "neu": created, "dekodierteFotos": photos}))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    fn fixture() -> Result<(tempfile::TempDir, Connection)> {
        let dir = tempfile::tempdir()?;
        let db = crate::init(&dir.path().join("archiv.sqlite3"))?;
        let mut png = Cursor::new(Vec::new());
        RgbImage::from_pixel(128, 64, Rgb([22, 114, 55]))
            .write_to(&mut png, image::ImageFormat::Png)
            .unwrap();
        let photo = photo::picture(png.into_inner(), "test.png")?;
        let info =
            json!({"album":"TEST","name":"Test","art":"Album","blatt":2,"modus":"einseitig"});
        let uid = store::new_batch(&db, &info, &[("vorn".into(), photo)])?;
        store::add_types(&db, &json!({"T":{"name":"Probe"}}))?;
        store::add_coins(
            &db,
            &uid,
            &json!([
                {"typ":"T","reihe":1,"fach":1,"vorn":[0,32.25,44,90]},
                {"typ":"T","reihe":1,"fach":2,"vorn":[92,32,28,0]}
            ]),
            false,
        )?;
        Ok((dir, db))
    }

    #[test]
    fn shared_sheet_decoded_once_and_old_crop_invalidated() -> Result<()> {
        let (_dir, db) = fixture()?;
        let changes = db.total_changes();
        let mut coins = store::coin_rows(&db, None, false)?;
        annotate(&db, &mut coins)?;
        assert!(coins[0].get("miniVorn").is_none());
        assert!(!path(&db)?.exists());
        assert_eq!(
            generate(&db)?,
            json!({"miniaturen":2, "neu":2, "dekodierteFotos":1})
        );
        assert_eq!(generate(&db)?["dekodierteFotos"], 0);
        assert_eq!(db.total_changes(), changes);
        annotate(&db, &mut coins)?;
        assert!(coins[0].get("miniHinten").is_none());
        assert_eq!(coins[0]["miniVorn"], true);
        assert_eq!(coins[1]["miniVorn"], true);
        let id = "M0001-vorn";
        let (key, _) = crop(&coins[0], "vorn", "fotoVorn").unwrap();
        let bytes = read(&db, id)?;
        let rgb = image::load_from_memory(&bytes).unwrap().into_rgb8();
        assert_eq!(rgb.dimensions(), (SIZE, SIZE));
        // Rand links auffüllen, nicht zentrieren oder drehen.
        assert!(rgb.get_pixel(120, 128)[0] > 200);
        assert!(rgb.get_pixel(136, 128)[0] < 60);
        for invalid in [
            "invalid",
            "M0001-hinten",
            "M0001-links",
            "M1-vorn",
            "M0003-vorn",
            &key,
        ] {
            assert_eq!(read(&db, invalid).unwrap_err().status, 404);
        }
        db.execute(
            "UPDATE coins SET details=json_set(details,'$.vorn[0]',8) WHERE num=1",
            [],
        )?;
        assert_eq!(read(&db, id).unwrap_err().status, 404);
        let mut coins = store::coin_rows(&db, None, false)?;
        annotate(&db, &mut coins)?;
        assert!(coins[0].get("miniVorn").is_none());
        assert_eq!(generate(&db)?["neu"], 1);
        assert!(!keys(&path(&db)?)?.contains(&key));
        assert_ne!(read(&db, id)?, bytes);
        Ok(())
    }

    #[test]
    fn damaged_cache_falls_back_and_symlinks_are_ignored() -> Result<()> {
        let (_dir, db) = fixture()?;
        generate(&db)?;
        let path = path(&db)?;
        let mut coins = store::coin_rows(&db, None, false)?;
        annotate(&db, &mut coins)?;
        let id = "M0001-vorn";
        let (key, _) = crop(&coins[0], "vorn", "fotoVorn").unwrap();
        Connection::open(&path)?
            .execute("UPDATE thumbnails SET jpeg=x'FFD8FFD9' WHERE id=?", [key])?;
        assert_eq!(read(&db, id).unwrap_err().status, 404);
        assert_eq!(generate(&db)?["neu"], 1);
        read(&db, id)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::{MetadataExt, symlink};
            assert_eq!(fs::metadata(&path)?.mode() & 0o777, 0o600);
            let other = path.with_extension("other");
            fs::rename(&path, &other)?;
            symlink(&other, &path)?;
            assert_eq!(read(&db, id).unwrap_err().status, 404);
            assert!(generate(&db).is_err());
            assert!(path.is_symlink());
            fs::remove_file(&path)?;
            fs::rename(&other, &path)?;
        }
        fs::write(&path, b"unreadable")?;
        let mut plain = store::coin_rows(&db, None, false)?;
        annotate(&db, &mut plain)?;
        assert!(plain[0].get("miniVorn").is_none());
        assert_eq!(read(&db, id).unwrap_err().status, 404);
        assert!(generate(&db).is_err());
        assert_eq!(fs::read(path)?, b"unreadable");
        Ok(())
    }
}
