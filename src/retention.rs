// SPDX-License-Identifier: AGPL-3.0-or-later
//! Eine Kopie wird erst durch den Prüfbeleg der abgeschlossenen Online-Sicherung
//! verwaltbar. Dateinamen allein reichen dafür nie aus.
use crate::{Error, Result, check};
use rusqlite::TransactionBehavior;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;
use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Serialize, Deserialize, PartialEq, Eq, Clone, Copy)]
#[serde(deny_unknown_fields)]
struct Identity {
    device: u64,
    inode: u64,
    created: Option<SystemTime>,
}

#[derive(Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct FileState {
    identity: Identity,
    bytes: u64,
    modified: SystemTime,
    changed: (i64, i64),
}

#[cfg(unix)]
fn state(meta: fs::Metadata) -> Result<FileState> {
    use std::os::unix::fs::MetadataExt;
    check(
        meta.is_file() && meta.nlink() == 1,
        "Keine einzelne reguläre Datei.",
    )?;
    Ok(FileState {
        identity: Identity {
            device: meta.dev(),
            inode: meta.ino(),
            created: meta.created().ok(),
        },
        bytes: meta.len(),
        modified: meta.modified()?,
        changed: (meta.ctime(), meta.ctime_nsec()),
    })
}

#[cfg(not(unix))]
fn state(_: fs::Metadata) -> Result<FileState> {
    Err(Error::bad(
        "Sicherungsrotation benötigt Unix-Dateikennungen.",
    ))
}

fn inspect(path: &Path) -> Result<FileState> {
    state(fs::symlink_metadata(path)?)
}

fn open_regular(path: &Path) -> Result<(File, FileState)> {
    let before = inspect(path)?;
    let file = File::open(path)?;
    check(
        state(file.metadata()?)? == before,
        "Datei wurde ausgetauscht.",
    )?;
    Ok((file, before))
}

fn id(name: &str) -> Option<&str> {
    let id = name.strip_prefix("sicherung-")?.strip_suffix(".sqlite3")?;
    (id.len() == 32
        && id
            .bytes()
            .all(|c| c.is_ascii_digit() || matches!(c, b'a'..=b'f')))
    .then_some(id)
}

#[derive(Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct Record {
    source: Identity,
    backup: FileState,
    digest: String,
}

fn record(source: Identity, file: &Path, name: &str) -> Result<Record> {
    let (mut reader, backup) = open_regular(file)?;
    check(backup.identity != source, "Archiv ist keine Sicherung.")?;
    let mut sha = Sha256::new();
    sha.update(b"numismatik/backup/v1");
    sha.update(serde_json::to_vec(&(source, &backup, name))?);
    let mut buffer = vec![0; 128 * 1024];
    loop {
        let n = reader.read(&mut buffer)?;
        if n == 0 {
            break;
        }
        sha.update(&buffer[..n]);
    }
    check(inspect(file)? == backup, "Sicherung wurde verändert.")?;
    Ok(Record {
        source,
        backup,
        digest: hex::encode(sha.finalize()),
    })
}

// Ausschließlich nach cli::backup aufrufen. Migrationen und manuell
// angegebene Backup-Ziele erhalten absichtlich keinen Prüfbeleg.
pub fn register(archive: &Path, name: &str) -> Result<()> {
    if !cfg!(unix) {
        return Ok(());
    }
    let id = id(name).ok_or_else(|| Error::bad("Unbekannte Sicherung."))?;
    let file = archive.with_file_name(name);
    let data = record(inspect(archive)?.identity, &file, name)?;
    let mut marker = tempfile::NamedTempFile::new_in(
        archive
            .parent()
            .ok_or_else(|| Error::bad("Ordner fehlt."))?,
    )?;
    marker.write_all(&serde_json::to_vec(&data)?)?;
    marker.as_file().sync_all()?;
    marker
        .persist_noclobber(archive.with_file_name(format!(".numismatik-{id}.json")))
        .map_err(|e| e.error)?;
    Ok(())
}

struct CopyInfo {
    name: String,
    marker: String,
    stamp: FileState,
    backup: FileState,
}

impl CopyInfo {
    fn unchanged(&self, dir: &Path) -> Result<bool> {
        for suffix in ["-wal", "-shm", "-journal"] {
            if !matches!(fs::symlink_metadata(dir.join(format!("{}{suffix}",self.name))),
                Err(e) if e.kind()==io::ErrorKind::NotFound)
            {
                return Ok(false);
            }
        }
        Ok(inspect(&dir.join(&self.name))? == self.backup
            && inspect(&dir.join(&self.marker))? == self.stamp)
    }
}

fn verify(dir: &Path, source: Identity, name: &str, now: SystemTime) -> Result<CopyInfo> {
    let id = id(name).ok_or_else(|| Error::bad("Keine verwaltete Sicherung."))?;
    let marker = format!(".numismatik-{id}.json");
    let (reader, stamp) = open_regular(&dir.join(&marker))?;
    check(stamp.bytes < 1024, "Prüfbeleg ungültig.")?;
    let mut bytes = Vec::new();
    reader.take(1024).read_to_end(&mut bytes)?;
    let expected: Record = serde_json::from_slice(&bytes)?;
    check(
        serde_json::to_vec(&expected)? == bytes
            && expected.source == source
            && expected.backup.modified <= now
            && expected.backup.modified >= UNIX_EPOCH,
        "Prüfbeleg gehört nicht zum Archiv.",
    )?;
    let info = CopyInfo {
        name: name.to_owned(),
        marker,
        stamp,
        backup: expected.backup,
    };
    check(
        info.unchanged(dir)?
            && record(source, &dir.join(name), name)?.digest == expected.digest
            && info.unchanged(dir)?,
        "Sicherung oder Prüfbeleg verändert.",
    )?;
    Ok(info)
}

fn day(time: SystemTime) -> u64 {
    time.duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
        / 86_400
}

// UTC-Kalendertage und Montag bis Sonntag. Die neue Kopie belegt in
// Vorschau und Ausführung bereits einen der drei jüngsten Plätze.
fn rotation(times: impl Iterator<Item = SystemTime>, now: SystemTime) -> Vec<bool> {
    let today = day(now);
    let week = |d: u64| (d + 3) / 7;
    let mut days = BTreeSet::from([today]);
    let mut weeks = BTreeSet::from([week(today)]);
    times
        .enumerate()
        .map(|(i, time)| {
            let d = day(time);
            let daily = today.saturating_sub(d) < 7 && days.insert(d);
            let weekly = week(today).saturating_sub(week(d)) < 4 && weeks.insert(week(d));
            i >= 2 && !daily && !weekly
        })
        .collect()
}

pub fn run(archive: &Path, apply: bool) -> Result<Value> {
    let dir = archive
        .parent()
        .ok_or_else(|| Error::bad("Ordner fehlt."))?;
    let lock = File::open(dir)?;
    lock.try_lock()
        .map_err(|_| Error::bad("Sicherungsrotation belegt oder nicht unterstützt."))?;
    let result = rotate(archive, dir, apply);
    // Explizit freigeben, auch wenn ein parallel gestarteter Bilddecoder die
    // Dateibeschreibung bis zum exec noch mit dem Elternprozess teilt.
    lock.unlock()?;
    result
}

fn rotate(archive: &Path, dir: &Path, apply: bool) -> Result<Value> {
    let source = inspect(archive)?.identity;
    let new = if apply {
        let mut db = crate::connect(archive)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        check(
            crate::schema_version(&tx)? == crate::SCHEMA_VERSION,
            "Bitte zuerst das Archiv aktualisieren.",
        )?;
        let name = crate::draft::backup(&tx)?;
        tx.commit()?;
        Some(name)
    } else {
        None
    };
    let now = SystemTime::now();
    let fresh = new
        .as_ref()
        .map(|name| verify(dir, source, name, now))
        .transpose()?;
    // Nach dem neuen Stand entstandene Sicherungen gehören erst zum nächsten Lauf.
    let cutoff = fresh.as_ref().map_or(now, |copy| copy.backup.modified);
    let mut copies = Vec::new();
    let mut skipped = 0;
    for entry in fs::read_dir(dir)? {
        let Some(name) = entry?.file_name().to_str().map(str::to_owned) else {
            continue;
        };
        if !name.starts_with("sicherung-")
            || !name.ends_with(".sqlite3")
            || Some(&name) == new.as_ref()
        {
            continue;
        }
        match verify(dir, source, &name, cutoff) {
            Ok(info) => copies.push(info),
            Err(_) => skipped += 1,
        }
    }
    copies.sort_by(|a, b| {
        b.backup
            .modified
            .cmp(&a.backup.modified)
            .then_with(|| b.name.cmp(&a.name))
    });
    let plan = rotation(copies.iter().map(|c| c.backup.modified), cutoff);
    let mut removed = 0;
    let mut bytes = 0;
    // Bei konkurrierenden Änderungen vor dem ersten Löschvorgang abbrechen.
    if apply {
        for copy in copies.iter().chain(&fresh) {
            check(copy.unchanged(dir)?, "Sicherungsbestand hat sich geändert.")?;
        }
    }
    for (copy, prune) in copies.iter().zip(plan) {
        if !prune {
            continue;
        }
        if let Some(fresh) = &fresh {
            check(
                inspect(archive)?.identity == source
                    && fresh.unchanged(dir)?
                    && copy.unchanged(dir)?,
                "Sicherungsbestand hat sich geändert.",
            )?;
            fs::remove_file(dir.join(&copy.name))?;
            if inspect(&dir.join(&copy.marker))? == copy.stamp {
                fs::remove_file(dir.join(&copy.marker))?;
            }
        }
        removed += 1;
        bytes += copy.backup.bytes;
    }
    Ok(
        json!({"vorschau":!apply,"sicherung":new,"uebersprungen":skipped,
        "behalten":copies.len()+1-removed,"entfernen":removed,"bytes":bytes}),
    )
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use rusqlite::Connection;
    use std::{os::unix::fs::symlink, time::Duration};

    fn backup(db: &mut Connection) -> Result<String> {
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let name = crate::draft::backup(&tx)?;
        tx.commit()?;
        Ok(name)
    }

    #[test]
    fn retains_distinct_latest_daily_and_weekly_copies() {
        let now = UNIX_EPOCH + Duration::from_secs(74 * 86_400); // Montag
        let ages = [0, 0, 0, 1, 1, 2, 6, 7, 8, 9, 15, 21, 22];
        let cuts = rotation(
            ages.iter()
                .map(|age| now - Duration::from_secs(age * 86_400)),
            now,
        );
        assert_eq!(
            cuts,
            [
                false, false, true, false, true, false, false, true, false, true, false, true, true
            ]
        );
        assert_eq!(
            rotation([UNIX_EPOCH; 3].into_iter(), now),
            [false, false, true]
        );
    }

    #[test]
    fn rotation_requires_fresh_backup_and_preserves_unmanaged_files() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("archiv.sqlite3");
        let mut db = crate::init(&path)?;
        let file = |s: &str| dir.path().join(s);
        let old = "sicherung-00000000000000000000000000000000.sqlite3";
        fs::write(file(old), b"alt")?;
        let mut other = crate::init(&file("other.sqlite3"))?;
        let foreign = backup(&mut other)?;
        let protected = crate::draft::migration_backup(&db)?;
        assert!(protected.starts_with("sicherung-migration-"));
        let changed = backup(&mut db)?;
        fs::write(file(&changed), b"veraendert")?;
        let linked = backup(&mut db)?;
        fs::hard_link(file(&linked), file("anderer-name"))?;
        let symbolic = backup(&mut db)?;
        fs::rename(file(&symbolic), file("umbenannt"))?;
        symlink(file("umbenannt"), file(&symbolic))?;
        let wal = backup(&mut db)?;
        fs::write(file(&format!("{wal}-wal")), b"wal")?;
        let bad = backup(&mut db)?;
        fs::write(
            file(&format!(".numismatik-{}.json", id(&bad).unwrap())),
            b"{}",
        )?;
        let copies = (0..4)
            .map(|_| backup(&mut db))
            .collect::<Result<Vec<_>>>()?;
        let before = fs::read_dir(dir.path())?.count();
        let preview = run(&path, false)?;
        assert_eq!(preview["vorschau"], true);
        assert_eq!(preview["uebersprungen"], 8);
        assert_eq!(preview["entfernen"], 2);
        assert_eq!(fs::read_dir(dir.path())?.count(), before);
        db.execute_batch("PRAGMA foreign_keys=OFF; INSERT INTO previews VALUES('orphan',X'00'); PRAGMA foreign_keys=ON;")?;
        assert!(run(&path, true).is_err());
        assert!(copies.iter().all(|n| file(n).is_file()));
        db.execute("DELETE FROM previews WHERE id='orphan'", [])?;
        let applied = run(&path, true)?;
        assert_eq!(applied["vorschau"], false);
        assert_eq!(applied["entfernen"], 2);
        assert_eq!(applied["behalten"], 3);
        assert!(file(applied["sicherung"].as_str().unwrap()).is_file());
        assert_eq!(copies.iter().filter(|n| file(n).is_file()).count(), 2);
        for keep in [
            old, &foreign, &protected, &changed, &linked, &symbolic, &wal, &bad,
        ] {
            assert!(file(keep).is_file());
        }
        assert!(file(&symbolic).is_symlink());
        assert_eq!(fs::read(file(&changed))?, b"veraendert");
        Ok(())
    }
}
