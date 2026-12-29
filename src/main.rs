// SPDX-License-Identifier: AGPL-3.0-or-later
mod cli;
mod db;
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
mod zusatzfotos;

#[cfg(test)]
use db::connect;
use db::{SCHEMA_VERSION, init, open_existing, read_current, schema_version, upgrade};
use std::{
    env, fmt, fs, io,
    path::{Path, PathBuf},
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
    db::check_archive(&db::inspect(path)?)?;
    Ok(false)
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
        let mut db = db::inspect(&path)?;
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
