// SPDX-License-Identifier: AGPL-3.0-or-later
//! Fertige Antworten pro Ansicht. PRAGMA data_version ist ausschließlich
//! zwischen Abfragen auf derselben SQLite-Verbindung vergleichbar.
use crate::{Error, Result, read_current, store};
use axum::body::Bytes;
use flate2::{Compression, write::GzEncoder};
use rusqlite::Connection;
use serde_json::Value;
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::Mutex,
    time::SystemTime,
};

const LIMIT: usize = 32 * 1024 * 1024;

#[derive(Clone)]
pub(super) struct Snapshot {
    pub raw: Bytes,
    pub gzip: Bytes,
}

impl Snapshot {
    fn encode(data: Value) -> Result<Self> {
        let raw = serde_json::to_vec(&data)?.into_boxed_slice();
        drop(data);
        let mut encoder = GzEncoder::new(Vec::new(), Compression::new(4));
        encoder.write_all(&raw)?;
        let gzip = encoder.finish()?.into_boxed_slice();
        Ok(Self {
            raw: raw.into(),
            gzip: gzip.into(),
        })
    }

    fn fits(&self) -> bool {
        self.raw.len().saturating_add(self.gzip.len()) <= LIMIT
    }
}

// Auch eine gleich große, atomar ausgetauschte Datei erkennen. ctime erfasst
// unter Unix zusätzlich geänderte Rechte und Links bei der Miniaturdatei.
#[derive(PartialEq, Eq)]
struct FileState {
    #[cfg(unix)]
    identity: (u64, u64),
    #[cfg(unix)]
    changed: (i64, i64),
    #[cfg(not(unix))]
    created: Option<SystemTime>,
    modified: SystemTime,
    bytes: u64,
}

impl FileState {
    fn read(path: &Path) -> Result<Self> {
        #[cfg(unix)]
        use std::os::unix::fs::MetadataExt;
        let meta = fs::symlink_metadata(path)?;
        if !meta.is_file() || meta.len() == 0 {
            return Err(Error::new(503, "Archivdatei nicht verfügbar."));
        }
        Ok(Self {
            #[cfg(unix)]
            identity: (meta.dev(), meta.ino()),
            #[cfg(unix)]
            changed: (meta.ctime(), meta.ctime_nsec()),
            #[cfg(not(unix))]
            created: meta.created().ok(),
            modified: meta.modified()?,
            bytes: meta.len(),
        })
    }

    fn same_file(&self, other: &Self) -> bool {
        #[cfg(unix)]
        {
            self.identity == other.identity
        }
        #[cfg(not(unix))]
        {
            self.created == other.created
        }
    }
}

#[derive(PartialEq, Eq)]
struct Version {
    data: i64,
    thumbnails: Option<FileState>,
}

struct Reader {
    path: PathBuf,
    file: FileState,
    db: Connection,
    cached: Option<(Version, Snapshot)>,
}

impl Reader {
    fn version(&self, thumbnails: bool) -> Result<Version> {
        Ok(Version {
            data: self
                .db
                .query_one("PRAGMA data_version", [], |row| row.get(0))?,
            thumbnails: if thumbnails {
                FileState::read(&self.path.with_file_name("miniaturen.cache")).ok()
            } else {
                None
            },
        })
    }
}

// Eigene Verbindung und Sperre je Ansicht. Gleichzeitige Abrufe derselben
// Ansicht teilen sich den Aufbau. Ein Export blockiert die Startseite nicht.
#[derive(Default)]
struct Slot(Mutex<Option<Reader>>);

impl Slot {
    fn query(
        &self,
        path: &Path,
        thumbnails: bool,
        build: impl FnOnce(&Connection) -> Result<Value>,
    ) -> Result<Snapshot> {
        self.load(path, thumbnails, |db| {
            let tx = db.transaction()?;
            let value = build(&tx)?;
            tx.commit()?;
            Ok(value)
        })
    }

    fn load(
        &self,
        path: &Path,
        thumbnails: bool,
        build: impl FnOnce(&mut Connection) -> Result<Value>,
    ) -> Result<Snapshot> {
        let mut slot = self
            .0
            .lock()
            .map_err(|_| Error::new(503, "Ansicht nicht verfügbar."))?;
        let file = FileState::read(path).inspect_err(|_| *slot = None)?;
        if slot
            .as_ref()
            .is_none_or(|r| r.path != path || r.file != file)
        {
            // Alte Verbindung vor der erneuten Öffnung schließen, auch wenn
            // die neue Datenbank fehlt oder noch nicht zum Schema passt.
            *slot = None;
            *slot = Some(Reader {
                path: path.into(),
                file,
                db: read_current(path)?,
                cached: None,
            });
        }
        let reader = slot.as_mut().expect("Leser geöffnet");
        let before = reader.version(thumbnails)?;
        if let Some((version, data)) = &reader.cached
            && *version == before
        {
            return Ok(data.clone());
        }

        reader.cached = None;
        crate::check(
            crate::schema_version(&reader.db)? == crate::SCHEMA_VERSION,
            "Bitte zuerst das Archiv aktualisieren.",
        )?;
        let value = build(&mut reader.db)?;
        let snapshot = Snapshot::encode(value)?;
        // Während der Aufbereitung sind neue Commits möglich. Nur einen
        // unveränderten Stand für weitere Aufrufe behalten.
        if !reader.file.same_file(&FileState::read(path)?) {
            *slot = None;
            return Err(Error::new(503, "Archiv wurde ausgetauscht."));
        }
        if snapshot.fits() && reader.version(thumbnails)? == before {
            reader.cached = Some((before, snapshot.clone()));
        }
        Ok(snapshot)
    }
}

#[derive(Default)]
pub(crate) struct Snapshots {
    catalog: Slot,
    full: Slot,
    start: Slot,
    pictures: Slot,
}

impl Snapshots {
    pub(super) fn get(&self, path: &Path, full: bool) -> Result<Snapshot> {
        if full {
            self.full.query(path, false, store::collection)
        } else {
            self.catalog.query(path, true, store::catalog_index)
        }
    }

    pub(super) fn start(&self, path: &Path) -> Result<Snapshot> {
        self.start.query(path, false, super::reports::start)
    }

    pub(super) fn pictures(&self, path: &Path) -> Result<Snapshot> {
        // Die Bildkennungen aus der Startseite sind unveränderlich. Jede
        // Abfrage endet vor dem Dekodieren, ohne den WAL-Checkpoint aufzuhalten.
        self.pictures.load(path, true, |db| {
            let data = serde_json::from_slice::<Value>(&self.start(path)?.raw)?;
            super::reports::pictures(db, &data)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{photo, thumbnails};
    use flate2::read::GzDecoder;
    use serde_json::json;
    use std::{
        io::{Cursor, Read},
        sync::{Arc, Barrier},
    };

    fn decode(snapshot: &Snapshot) -> Result<Value> {
        let mut bytes = vec![];
        GzDecoder::new(&snapshot.gzip[..]).read_to_end(&mut bytes)?;
        assert_eq!(bytes, snapshot.raw);
        Ok(serde_json::from_slice(&bytes)?)
    }

    #[test]
    fn reuses_answers_until_another_connection_commits() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("archiv.sqlite3");
        let mut writer = crate::init(&path)?;
        let cache = Snapshots::default();
        let old = cache.get(&path, false)?;
        let full = cache.get(&path, true)?;
        assert_eq!(decode(&old)?, store::catalog_index(&writer)?);
        assert_eq!(decode(&full)?, store::collection(&writer)?);
        let tx = writer.transaction()?;
        tx.execute(
            "INSERT INTO containers(id,name,kind) VALUES('A','Test','Album')",
            [],
        )?;
        assert_eq!(cache.get(&path, false)?.raw.as_ptr(), old.raw.as_ptr());
        tx.commit()?;
        assert_eq!(
            decode(&cache.get(&path, false)?)?["alben"]["A"]["name"],
            "Test"
        );
        assert_eq!(
            decode(&cache.get(&path, true)?)?["alben"]["A"]["name"],
            "Test"
        );
        assert_eq!(
            writer.query_one("PRAGMA wal_checkpoint(TRUNCATE)", [], |r| r
                .get::<_, i64>(0))?,
            0
        );
        for slot in [&cache.full, &cache.catalog] {
            let guard = slot.0.lock().unwrap();
            let reader = guard.as_ref().unwrap();
            assert!(reader.db.is_readonly("main")?);
            assert!(reader.db.is_autocommit());
        }
        Ok(())
    }

    #[test]
    fn detects_commit_during_generation_without_mixing_versions() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("archiv.sqlite3");
        let writer = crate::init(&path)?;
        let cache = Snapshots::default();
        let old = cache.catalog.query(&path, true, |reader| {
            let before = store::catalog_index(reader)?;
            writer.execute(
                "INSERT INTO containers(id,name,kind) VALUES('A','Neu','Album')",
                [],
            )?;
            assert_eq!(store::catalog_index(reader)?, before);
            Ok(before)
        })?;
        assert_eq!(decode(&old)?["alben"], json!({}));
        assert!(
            cache
                .catalog
                .0
                .lock()
                .unwrap()
                .as_ref()
                .unwrap()
                .cached
                .is_none()
        );
        assert_eq!(
            decode(&cache.get(&path, false)?)?["alben"]["A"]["name"],
            "Neu"
        );
        Ok(())
    }

    #[test]
    fn reopens_replaced_database_and_never_serves_a_removed_archive() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("archiv.sqlite3");
        let next = dir.path().join("next.sqlite3");
        let cache = Snapshots::default();
        assert!(cache.start(&path).is_err());
        assert!(!path.exists());
        drop(crate::init(&path)?);
        crate::init(&next)?.execute(
            "INSERT INTO containers(id,name,kind) VALUES('B','Ersatz','Album')",
            [],
        )?;
        cache.start(&path)?;
        assert_eq!(decode(&cache.get(&path, false)?)?["alben"], json!({}));
        fs::rename(next, &path)?;
        assert_eq!(
            decode(&cache.get(&path, false)?)?["alben"]["B"]["name"],
            "Ersatz"
        );
        fs::remove_file(&path)?;
        assert!(cache.get(&path, false).is_err());
        assert!(cache.start(&path).is_err());
        assert!(!path.exists());
        Ok(())
    }

    #[test]
    fn thumbnails_invalidate_only_views_with_images() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("archiv.sqlite3");
        let db = crate::init(&path)?;
        let mut png = Cursor::new(Vec::new());
        image::RgbImage::new(64, 64)
            .write_to(&mut png, image::ImageFormat::Png)
            .unwrap();
        let uid = store::new_batch(
            &db,
            &json!({"album":"TEST","name":"Test","art":"Album","blatt":2,"modus":"einseitig"}),
            &[(
                "vorn".to_owned(),
                photo::picture(png.into_inner(), "test.png")?,
            )],
        )?;
        store::apply_batch(
            &db,
            &uid,
            &json!({"serie":uid,"ausgaben":{"T":{"name":"Probe"}},
             "muenzen":[{"typ":"T","reihe":1,"fach":1,"vorn":[32,32,28,0]}]}),
        )?;
        let cache = Snapshots::default();
        let catalog = cache.get(&path, false)?;
        let pictures = cache.pictures(&path)?;
        let start = cache.start(&path)?;
        assert!(decode(&catalog)?["muenzen"][0].get("miniVorn").is_none());
        thumbnails::generate(&db)?;
        assert_eq!(
            decode(&cache.get(&path, false)?)?["muenzen"][0]["miniVorn"],
            true
        );
        let with_thumbnails = cache.pictures(&path)?;
        assert_ne!(with_thumbnails.raw.as_ptr(), pictures.raw.as_ptr());
        thumbnails::generate(&db)?;
        assert_ne!(
            cache.pictures(&path)?.raw.as_ptr(),
            with_thumbnails.raw.as_ptr()
        );
        assert_eq!(cache.start(&path)?.raw.as_ptr(), start.raw.as_ptr());
        fs::remove_file(dir.path().join("miniaturen.cache"))?;
        assert_eq!(cache.get(&path, false)?.raw, catalog.raw);
        Ok(())
    }

    #[test]
    fn simultaneous_requests_share_one_result() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("archiv.sqlite3");
        drop(crate::init(&path)?);
        let cache = Arc::new(Snapshots::default());
        let barrier = Arc::new(Barrier::new(4));
        let workers: Vec<_> = (0..4)
            .map(|_| {
                let cache = cache.clone();
                let barrier = barrier.clone();
                let path = path.clone();
                std::thread::spawn(move || {
                    barrier.wait();
                    cache.get(&path, false)
                })
            })
            .collect();
        let mut values = workers.into_iter().map(|w| w.join().unwrap());
        let first = values.next().unwrap()?;
        for value in values {
            assert_eq!(first.gzip.as_ptr(), value?.gzip.as_ptr());
        }
        Ok(())
    }
}
