// SPDX-License-Identifier: AGPL-3.0-or-later
//! Datenbankgrenze für das Archiv. Nur der Programmstart darf initialisieren
//! oder migrieren. Pro Auftrag wird eine eigene SQLite-Verbindung geöffnet.
pub(crate) mod repository;

use crate::{Result, check, draft, listen, orte, photo};
use rusqlite::{Connection, TransactionBehavior};
use std::{fs, path::Path, time::Duration};

/// Status und Sicherungen müssen auch ältere Bestände lesen können.
pub(crate) fn inspect(path: &Path) -> Result<Connection> {
    open_archive(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
}

/// Eine konsistente Sicht für alle Abfragen desselben Auftrags.
pub(crate) fn read<T>(path: &Path, op: impl FnOnce(&Connection) -> Result<T>) -> Result<T> {
    run(&mut inspect(path)?, TransactionBehavior::Deferred, op)
}

/// Die Schreibsperre gilt bereits beim Versionsabgleich und bei der Sicherung.
pub(crate) fn write<T>(path: &Path, op: impl FnOnce(&Connection) -> Result<T>) -> Result<T> {
    write_on(&mut connect(path)?, op)
}

/// Die CLI behält die beim Start geprüfte Verbindung auch nach dem Einlesen der Eingabe.
pub(crate) fn write_on<T>(
    db: &mut Connection,
    op: impl FnOnce(&Connection) -> Result<T>,
) -> Result<T> {
    run(db, TransactionBehavior::Immediate, op)
}

/// Eine Vorschau führt die tatsächlichen Schreibschritte aus. Der äußere
/// Auftrag darf anschließend den Entwurf oder einen Freigabevermerk speichern.
/// Auch bei einer fehlgeschlagenen Vorschau bleiben keine Teilschritte stehen.
pub(crate) fn simulate<T>(db: &Connection, op: impl FnOnce(&Connection) -> Result<T>) -> Result<T> {
    db.execute_batch("SAVEPOINT simulation")?;
    let result = op(db);
    db.execute_batch("ROLLBACK TO simulation; RELEASE simulation")?;
    result
}

fn run<T>(
    db: &mut Connection,
    behavior: TransactionBehavior,
    op: impl FnOnce(&Connection) -> Result<T>,
) -> Result<T> {
    let tx = db.transaction_with_behavior(behavior)?;
    check(
        schema_version(&tx)? == SCHEMA_VERSION,
        "Bitte zuerst das Archiv aktualisieren.",
    )?;
    let result = op(&tx)?;
    tx.commit()?;
    Ok(result)
}

pub(crate) fn connect(path: &Path) -> Result<Connection> {
    open_archive(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE)
}

fn open_archive(path: &Path, flags: rusqlite::OpenFlags) -> Result<Connection> {
    let db = Connection::open_with_flags(path, flags)?;
    db.busy_timeout(Duration::from_secs(20))?;
    db.execute_batch("PRAGMA foreign_keys=ON;PRAGMA trusted_schema=OFF;")?;
    Ok(db)
}

pub(crate) fn read_current(path: &Path) -> Result<Connection> {
    let db = inspect(path)?;
    check(
        schema_version(&db)? == SCHEMA_VERSION,
        "Bitte zuerst das Archiv aktualisieren.",
    )?;
    Ok(db)
}

pub(crate) fn check_archive(db: &Connection) -> Result<()> {
    check(
        db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='coins'")?
            .exists([])?,
        "Archivschema fehlt.",
    )
}

pub(crate) const SCHEMA_VERSION: i64 = 9;

pub(crate) fn schema_version(db: &Connection) -> Result<i64> {
    let version = db.query_one("PRAGMA user_version", [], |r| r.get(0))?;
    check(
        matches!(version, 0 | 3..=SCHEMA_VERSION),
        if matches!(version, 1 | 2) {
            "Älterer Bestand. Eine externe Sicherung erstellen und die Kopie mit upgrade umstellen."
        } else {
            "Unbekannte Datenbankversion. Passende Programmversion verwenden."
        },
    )?;
    Ok(version)
}

fn migrate_schema(db: &mut Connection) -> Result<()> {
    // Fremdschlüssel in unveränderten Tabellen behalten beim Austausch der
    // alten Tabellen ihre Namen. Vor dem Commit alle Verweise prüfen.
    db.execute_batch("PRAGMA foreign_keys=OFF; PRAGMA legacy_alter_table=ON;")?;
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    // Ein parallel gestarteter Dienst kann die Umstellung inzwischen erledigt haben.
    let version = schema_version(&tx)?;
    if version != SCHEMA_VERSION {
        if version != 0 || tx.prepare("SELECT 1 FROM sqlite_schema")?.exists([])? {
            draft::migration_backup(&tx)?;
        }
        if version < 4 {
            tx.execute_batch(draft::SCHEMA)?;
        }
        if version < 5 {
            tx.execute_batch(listen::SCHEMA)?;
        }
        if version < 7 {
            if version == 6 {
                tx.execute_batch(
                    "ALTER TABLE containers ADD COLUMN cover TEXT REFERENCES pictures(id);",
                )?;
            } else if tx
                .prepare("SELECT 1 FROM sqlite_schema WHERE name='coins'")?
                .exists([])?
            {
                orte::migrate(&tx)?;
            } else {
                check(version == 0, "Ungültiges Datenbankschema.")?;
                tx.execute_batch(include_str!("schema.sql"))?;
            }
            tx.execute_batch(
                "UPDATE containers SET cover=p.id FROM pictures p
                 WHERE containers.id=p.box AND p.side='einband';",
            )?;
        }
        // Version 8 ergänzt ausschließlich die Belege. Ein von Hand gewählter
        // oder entfernter Einband aus Version 7 bleibt unverändert.
        if version < 8 {
            tx.execute_batch(
                "CREATE TABLE operation_receipts (
            preview TEXT PRIMARY KEY, digest TEXT NOT NULL,
            result TEXT NOT NULL CHECK(json_valid(result))
        ) STRICT;",
            )?;
        }
        // Die frühere Aufnahmeserie und die aktuellen Hauptbilder bleiben erhalten.
        // Ältere Archive haben schema.sql oben schon bei der Umstellung auf Bereiche gelesen.
        if version >= 6 {
            tx.execute_batch(include_str!("schema.sql"))?;
        }
        check(
            !tx.prepare("PRAGMA foreign_key_check")?.exists([])?
                && tx.query_one("PRAGMA integrity_check", [], |row| row.get::<_, String>(0))?
                    == "ok",
            "Integritätsprüfung nach Umstellung fehlgeschlagen.",
        )?;
        tx.pragma_update(None, "user_version", SCHEMA_VERSION)?;
    }
    tx.commit()?;
    db.execute_batch("PRAGMA legacy_alter_table=OFF; PRAGMA foreign_keys=ON;")?;
    Ok(())
}

pub(crate) fn init(path: &Path) -> Result<Connection> {
    if !path.try_exists()? {
        let mut f = fs::OpenOptions::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            f.mode(0o600);
        }
        f.write(true).create_new(true).open(path)?;
    }
    prepare_archive(connect(path)?)
}

pub(crate) fn open_existing(path: &Path) -> Result<Connection> {
    // Nach den Vorprüfungen kann der Pfad bereits fehlen oder auf eine leere
    // Datei zeigen. Ohne CREATE öffnen und diese Verbindung weiterverwenden.
    let db = connect(path)?;
    check_archive(&db)?;
    prepare_archive(db)
}

fn prepare_archive(mut db: Connection) -> Result<Connection> {
    let current = schema_version(&db)?;
    db.execute_batch("PRAGMA journal_mode=WAL;")?;
    if current != SCHEMA_VERSION {
        migrate_schema(&mut db)?;
    }
    Ok(db)
}

pub(crate) fn upgrade(path: &Path) -> Result<()> {
    let mut db = connect(path)?;
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let v: i64 = tx.query_one("PRAGMA user_version", [], |r| r.get(0))?;
    check(
        v == 1 || v == 2,
        "Nur Datenbankversionen 1 und 2 benötigen ein Upgrade.",
    )?;
    draft::migration_backup(&tx)?;
    tx.execute_batch("CREATE TABLE new_files(id TEXT PRIMARY KEY REFERENCES pictures(id), avif BLOB NOT NULL) STRICT;
       CREATE TABLE new_previews(id TEXT PRIMARY KEY REFERENCES pictures(id), avif BLOB NOT NULL) STRICT;")?;
    let ids = tx
        .prepare("SELECT id FROM pictures")?
        .query_map([], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for id in &ids {
        let (raw,digest,w,h):(Vec<u8>,String,u32,u32)=tx.query_one("SELECT f.original,p.digest,p.width,p.height FROM pictures p JOIN files f ON p.id=f.id WHERE p.id=?",[id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?)))?;
        let pic = photo::picture(raw, "")?;
        check(
            pic.digest == digest && (pic.width, pic.height) == (w, h),
            "Bildgröße oder Prüfsumme abweichend.",
        )?;
        tx.execute(
            "INSERT INTO new_files VALUES(?,?)",
            rusqlite::params![id, pic.avif],
        )?;
        tx.execute(
            "INSERT INTO new_previews VALUES(?,?)",
            rusqlite::params![id, pic.preview],
        )?;
        tx.execute(
            "UPDATE pictures SET extension=? WHERE id=?",
            rusqlite::params![pic.extension, id],
        )?;
    }
    tx.execute_batch(
        "DROP TABLE files; DROP TABLE IF EXISTS previews;
        ALTER TABLE new_files RENAME TO files; ALTER TABLE new_previews RENAME TO previews;
        PRAGMA user_version=3;",
    )?;
    check(
        !tx.prepare("PRAGMA foreign_key_check")?.exists([])?,
        "Ungültige Bildverweise.",
    )?;
    tx.commit()?;
    db.execute_batch("VACUUM; PRAGMA wal_checkpoint(TRUNCATE);")?;
    println!("{} Bilddateien konvertiert.", ids.len());
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn read_only_and_rollback_are_enforced_by_sqlite() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("test.sqlite3");
        let db = init(&path)?;
        db.execute_batch("CREATE TABLE sample(id INTEGER PRIMARY KEY) STRICT;")?;
        read(&path, |db| {
            assert!(db.is_readonly("main")?);
            assert!(db.execute("INSERT INTO sample VALUES (1)", []).is_err());
            assert!(db.query_one("PRAGMA foreign_keys", [], |row| row.get::<_, bool>(0))?);
            Ok(())
        })?;
        let failed = write(&path, |db| {
            db.execute("INSERT INTO sample VALUES (1)", [])?;
            check(false, "Abbruch")
        });
        assert!(failed.is_err());
        write(&path, |db| {
            db.execute("INSERT INTO sample VALUES (1)", [])?;
            Ok(())
        })?;
        let count = |db: &Connection| -> Result<i64> {
            Ok(db.query_one("SELECT COUNT(*) FROM sample", [], |r| r.get(0))?)
        };
        read(&path, |reader| {
            assert_eq!(count(reader)?, 1);
            write(&path, |writer| {
                writer.execute("INSERT INTO sample VALUES (2)", [])?;
                Ok(())
            })?;
            assert_eq!(count(reader)?, 1);
            Ok(())
        })?;
        assert_eq!(read(&path, count)?, 2);
        Ok(())
    }

    #[test]
    fn preview_never_commits_and_preserves_surrounding_writes() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("test.sqlite3");
        init(&path)?;
        write(&path, |db| {
            db.execute("INSERT INTO types VALUES('A','{}')", [])?;
            for fail in [true, false] {
                let result = simulate(db, |db| {
                    db.execute("INSERT INTO types VALUES('B','{}')", [])?;
                    check(!fail, "Vorschau fehlgeschlagen")?;
                    crate::store::issues(db)
                });
                if fail {
                    assert!(result.is_err());
                } else {
                    assert_eq!(result?, serde_json::json!({"A":{},"B":{}}));
                }
                assert_eq!(crate::store::issues(db)?, serde_json::json!({"A":{}}));
            }
            db.execute("INSERT INTO types VALUES('C','{}')", [])?;
            Ok(())
        })?;
        assert_eq!(
            read(&path, crate::store::issues)?,
            serde_json::json!({"A":{},"C":{}})
        );
        Ok(())
    }

    #[test]
    fn runtime_neither_creates_nor_migrates_an_archive() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("test.sqlite3");
        assert!(write(&path, |_| Ok(())).is_err());
        assert!(!path.exists());
        let db = init(&path)?;
        db.pragma_update(None, "user_version", SCHEMA_VERSION - 1)?;
        assert!(read(&path, |_| Ok(())).is_err());
        assert!(write(&path, |_| Ok(())).is_err());
        assert_eq!(schema_version(&db)?, SCHEMA_VERSION - 1);
        Ok(())
    }
}
