// SPDX-License-Identifier: AGPL-3.0-or-later
mod cli;
mod draft;
mod intake;
mod listen;
mod mcp;
mod orte;
mod photo;
mod retention;
mod store;
#[cfg(test)]
mod tests;
mod thumbnails;
mod web;

use rusqlite::Connection;
use std::{
    env, fmt, fs, io,
    path::{Path, PathBuf},
    time::Duration,
};

#[derive(Debug)]
pub struct Error {
    status: u16,
    message: String,
}
pub type Result<T> = std::result::Result<T, Error>;
impl Error {
    pub fn new(status: u16, message: impl Into<String>) -> Self {
        Self {
            status,
            message: message.into(),
        }
    }
    pub fn bad(message: impl Into<String>) -> Self {
        Self::new(400, message)
    }
}
impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}
impl std::error::Error for Error {}
impl From<rusqlite::Error> for Error {
    fn from(e: rusqlite::Error) -> Self {
        use rusqlite::ErrorCode::*;
        match e.sqlite_error_code() {
            Some(ConstraintViolation) => Self::new(409, "Konflikt mit vorhandenem Bestand."),
            Some(DatabaseBusy | DatabaseLocked) => {
                Self::new(503, "Datenbank belegt. Bitte erneut versuchen.")
            }
            _ => Self::new(500, "Datenbankfehler."),
        }
    }
}
impl From<io::Error> for Error {
    fn from(e: io::Error) -> Self {
        Self::new(500, format!("Dateizugriff fehlgeschlagen ({})", e.kind()))
    }
}
impl From<serde_json::Error> for Error {
    fn from(_: serde_json::Error) -> Self {
        Self::bad("Ungültiges JSON.")
    }
}
pub fn check(ok: bool, msg: &str) -> Result<()> {
    if ok { Ok(()) } else { Err(Error::bad(msg)) }
}

fn root() -> Result<PathBuf> {
    let dir = env::current_dir()?;
    if dir.join("Cargo.toml").is_file() {
        Ok(dir)
    } else {
        Ok(PathBuf::from(env!("CARGO_MANIFEST_DIR")))
    }
}
pub fn external(input: &Path) -> Result<PathBuf> {
    let path = if input.is_absolute() {
        input.to_owned()
    } else {
        env::current_dir()?.join(input)
    };
    let resolved = match path.canonicalize() {
        Ok(p) => p,
        Err(e) if e.kind() == io::ErrorKind::NotFound && !path.is_symlink() => {
            let parent = path
                .parent()
                .ok_or_else(|| Error::bad("Pfad fehlt."))?
                .canonicalize()?;
            parent.join(
                path.file_name()
                    .ok_or_else(|| Error::bad("Dateiname fehlt."))?,
            )
        }
        Err(e) => return Err(e.into()),
    };
    check(
        !resolved.starts_with(root()?) && !resolved.starts_with(env!("CARGO_MANIFEST_DIR")),
        "Private Daten müssen außerhalb des Quellordners liegen.",
    )?;
    Ok(resolved)
}

fn data_path(allow_create: bool) -> Result<PathBuf> {
    let dir = if let Some(location) = env::var_os("ARCHIVE_DIR") {
        PathBuf::from(location)
    } else {
        env::home_dir()
            .ok_or_else(|| Error::bad("ARCHIVE_DIR fehlt."))?
            .join("Numismatik-Privat")
    };
    let dir = external(&dir)?;
    check(
        !root()?.starts_with(&dir),
        "Der Quellordner muss vom Bestand getrennt sein.",
    )?;
    if !dir.exists() {
        check(allow_create, "Datenbank fehlt.")?;
        let mut b = fs::DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            b.mode(0o700);
        }
        b.create(&dir)?;
    }
    external(&dir.join("archiv.sqlite3"))
}
fn connect(path: &Path) -> Result<Connection> {
    open_archive(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE)
}

fn open_archive(path: &Path, flags: rusqlite::OpenFlags) -> Result<Connection> {
    let db = Connection::open_with_flags(path, flags)?;
    db.busy_timeout(Duration::from_secs(20))?;
    db.execute_batch("PRAGMA foreign_keys=ON;PRAGMA trusted_schema=OFF;")?;
    Ok(db)
}

fn read_current(path: &Path) -> Result<Connection> {
    let db = open_archive(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    check(
        schema_version(&db)? == SCHEMA_VERSION,
        "Bitte zuerst das Archiv aktualisieren.",
    )?;
    Ok(db)
}

fn archive_id() -> Result<Option<String>> {
    match env::var("ARCHIVE_ID") {
        Err(env::VarError::NotPresent) => Ok(None),
        Ok(id)
            if (1..=96).contains(&id.len())
                && id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b)) =>
        {
            Ok(Some(id))
        }
        _ => Err(Error::bad("ARCHIVE_ID ungültig.")),
    }
}

// Nur ein explizites init darf eine fehlende Kennung zuweisen. Ein vorhandener
// Marker wird niemals geändert, auch nicht bei einem erneuten init.
fn needs_marker(path: &Path, id: &str, initialize: bool) -> Result<bool> {
    let marker = path.with_file_name("archive.id");
    let invalid = "Archivkennung fehlt oder stimmt nicht überein.";
    let meta = match fs::symlink_metadata(&marker) {
        Err(e) if e.kind() == io::ErrorKind::NotFound && initialize => return Ok(true),
        Err(_) => return Err(Error::bad(invalid)),
        Ok(meta) => meta,
    };
    check(meta.is_file() && meta.len() <= 97, invalid)?;
    let content = fs::read_to_string(marker)?;
    check(
        content.strip_suffix('\n').unwrap_or(&content) == id,
        invalid,
    )?;
    check(
        path.is_file() && path.metadata()?.len() > 0,
        "Datenbank fehlt.",
    )?;
    check_archive(&open_archive(
        path,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    )?)?;
    Ok(false)
}

fn check_archive(db: &Connection) -> Result<()> {
    check(
        db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='coins'")?
            .exists([])?,
        "Archivschema fehlt.",
    )
}

fn write_marker(path: &Path, id: &str) -> Result<()> {
    use std::io::Write;
    let dir = path
        .parent()
        .ok_or_else(|| Error::bad("Archivordner fehlt."))?;
    let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
    writeln!(tmp, "{id}")?;
    tmp.persist_noclobber(dir.join("archive.id"))
        .map_err(|e| e.error)?;
    Ok(())
}

const SCHEMA_VERSION: i64 = 8;

fn schema_version(db: &Connection) -> Result<i64> {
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
        tx.execute_batch(
            "CREATE TABLE operation_receipts (
            preview TEXT PRIMARY KEY, digest TEXT NOT NULL,
            result TEXT NOT NULL CHECK(json_valid(result))
        ) STRICT;",
        )?;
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

fn init(path: &Path) -> Result<Connection> {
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

fn open_existing(path: &Path) -> Result<Connection> {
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

fn upgrade(path: &Path) -> Result<()> {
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
#[tokio::main(worker_threads = 2)]
async fn main() -> std::process::ExitCode {
    match run().await {
        Ok(()) => std::process::ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("Fehler: {e}");
            std::process::ExitCode::FAILURE
        }
    }
}
async fn run() -> Result<()> {
    let args: Vec<_> = env::args().skip(1).collect();
    let action = args.first().map_or("serve", String::as_str);
    if action == "sicherungen" {
        let apply = match &args[1..] {
            [] => false,
            [flag] if flag == "--bereinigen" => true,
            _ => {
                return Err(Error::bad(
                    "Aufruf mit sicherungen oder sicherungen --bereinigen.",
                ));
            }
        };
        let path = data_path(false)?;
        if apply && let Some(id) = archive_id()? {
            needs_marker(&path, &id, false)?;
        }
        println!("{}", retention::run(&path, apply)?);
        return Ok(());
    }
    // Auch ein Tippfehler darf weder einen Ordner anlegen noch migrieren.
    let read_only = action == "mcp" && args.get(1).is_some_and(|s| s == "--read-only");
    match action {
        "mcp" if read_only => check(args.len() == 2, "Unerwartetes Argument.")?,
        "serve" | "upgrade" | "mcp" | "import" | "miniaturen" => {
            check(args.len() <= 1, "Unerwartetes Argument.")?;
        }
        _ => {
            cli::arguments(&args)?;
        }
    }
    let identity = match action {
        "serve" | "init" => archive_id()?,
        _ => None,
    };
    let allow_create =
        matches!(action, "migrate" | "init") || (action == "serve" && identity.is_none());
    let path = data_path(allow_create)?;
    check(allow_create || path.is_file(), "Datenbank fehlt.")?;
    let assign = match identity.as_deref() {
        Some(id) if needs_marker(&path, id, action == "init")? => Some(id),
        _ => None,
    };
    if action == "upgrade" {
        return upgrade(&path);
    }
    if action == "miniaturen" {
        println!("{}", thumbnails::generate(&read_current(&path)?)?);
        return Ok(());
    }
    if matches!(action, "status" | "backup") {
        // Insbesondere bei der Diagnose einer alten Sicherung nie das
        // Schema aktualisieren oder den Journalmodus der Quelle verändern.
        let mut db = open_archive(&path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        return cli::run(&mut db, &args);
    }
    let mut db = if read_only {
        read_current(&path)?
    } else if allow_create && (identity.is_none() || assign.is_some()) {
        init(&path)?
    } else {
        open_existing(&path)?
    };
    if action == "mcp" || action == "import" {
        drop(db);
        return if action == "mcp" {
            mcp::serve(path, read_only).await
        } else {
            intake::receive(&path)
        };
    }
    if action == "serve" {
        drop(db);
        web::serve(path).await
    } else {
        cli::run(&mut db, &args)?;
        if let Some(id) = assign {
            write_marker(&path, id)?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod volume_tests {
    use super::*;

    #[test]
    fn existing_archive_disappearing_after_marker_check_is_not_recreated() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("archiv.sqlite3");
        drop(init(&path)?);
        write_marker(&path, "test")?;
        assert!(!needs_marker(&path, "test", false)?);
        let original = dir.path().join("original.sqlite3");
        fs::rename(&path, &original)?;
        assert!(open_existing(&path).is_err());
        assert!(!path.exists());
        fs::write(&path, [])?;
        assert!(open_existing(&path).is_err());
        assert_eq!(fs::metadata(&path)?.len(), 0);
        assert_eq!(schema_version(&open_existing(&original)?)?, SCHEMA_VERSION);
        Ok(())
    }

    #[test]
    fn only_explicit_init_can_identify_a_volume() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("archiv.sqlite3");
        assert!(needs_marker(&path, "test", false).is_err());
        assert!(needs_marker(&path, "test", true)?);
        drop(init(&path)?);
        assert!(needs_marker(&path, "test", false).is_err());
        write_marker(&path, "test")?;
        assert!(!needs_marker(&path, "test", false)?);
        assert!(!needs_marker(&path, "test", true)?);
        assert!(needs_marker(&path, "other", false).is_err());
        assert!(needs_marker(&path, "other", true).is_err());
        assert!(write_marker(&path, "other").is_err());
        assert_eq!(fs::read_to_string(dir.path().join("archive.id"))?, "test\n");
        fs::remove_file(&path)?;
        assert!(needs_marker(&path, "test", false).is_err());
        assert!(!path.exists());
        fs::write(&path, [])?;
        assert!(needs_marker(&path, "test", false).is_err());
        Ok(())
    }
}
