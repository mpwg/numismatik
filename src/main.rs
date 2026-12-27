// SPDX-License-Identifier: AGPL-3.0-or-later
mod cli;
mod draft;
mod intake;
mod listen;
mod mcp;
mod orte;
mod photo;
mod store;
#[cfg(test)]
mod tests;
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

fn data_path() -> Result<PathBuf> {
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
    let db = Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE)?;
    db.busy_timeout(Duration::from_secs(20))?;
    db.execute_batch("PRAGMA foreign_keys=ON;PRAGMA trusted_schema=OFF;")?;
    Ok(db)
}

const SCHEMA_VERSION: i64 = 7;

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
            draft::backup(&tx)?;
        }
        if version < 4 {
            tx.execute_batch(draft::SCHEMA)?;
        }
        if version < 5 {
            tx.execute_batch(listen::SCHEMA)?;
        }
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
    if !path.exists() {
        let mut f = fs::OpenOptions::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            f.mode(0o600);
        }
        f.write(true).create_new(true).open(path)?;
    }
    let mut db = connect(path)?;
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
    draft::backup(&tx)?;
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
    let path = data_path()?;
    check(
        matches!(action, "serve" | "migrate" | "init") || path.is_file(),
        "Datenbank fehlt.",
    )?;
    if action == "upgrade" {
        return upgrade(&path);
    }
    if action == "backup" {
        return cli::run(&mut connect(&path)?, &args);
    }
    let mut db = init(&path)?;
    if action == "mcp" || action == "import" {
        check(args.len() == 1, "Unerwartetes Argument.")?;
        drop(db);
        return if action == "mcp" {
            mcp::serve(path).await
        } else {
            intake::receive(&path)
        };
    }
    if action == "serve" {
        drop(db);
        web::serve(path).await
    } else {
        cli::run(&mut db, &args)
    }
}
