// SPDX-License-Identifier: AGPL-3.0-or-later
//! Sämtliche Schreibaufrufe laufen in einer IMMEDIATE-Transaktion.
use crate::{Error, Result, check, cli, connect, store};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use std::path::Path;
use uuid::Uuid;

pub const SCHEMA: &str = "BEGIN IMMEDIATE;
CREATE TABLE IF NOT EXISTS drafts(
 batch TEXT PRIMARY KEY REFERENCES batches(id),
 version INTEGER NOT NULL,
 body TEXT NOT NULL CHECK(json_valid(body)),
 preview TEXT,
 result TEXT CHECK(json_valid(result))
) STRICT;
PRAGMA user_version=4;
COMMIT;";

pub fn read(db: &Connection, id: &str) -> Result<Value> {
    let series = store::one_batch(db, store::key(id)?)?;
    let row = db
        .query_row(
            "SELECT version,body,preview,result FROM drafts WHERE batch=?",
            [id],
            |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, Option<String>>(2)?,
                    r.get::<_, Option<String>>(3)?,
                ))
            },
        )
        .optional()?;
    let mut out = json!({"serie":series,"version":0,"ergebnis":{"serie":id,"muenzen":[],"ausgaben":{}},"notiz":""});
    if let Some((version, body, preview, result)) = row {
        let mut data: Value = serde_json::from_str(&body)?;
        out["version"] = version.into();
        out["ergebnis"] = data["ergebnis"].take();
        out["notiz"] = data["notiz"].take();
        out["vorschau"] = json!(preview);
        if let Some(result) = result {
            out["beleg"] = serde_json::from_str(&result)?;
        }
    }
    if series["bestand"] != 0 {
        out["vorhanden"] = json!(store::occupied(db, id)?);
    }
    Ok(out)
}

pub fn backup(db: &Connection) -> Result<String> {
    // Die IMMEDIATE-Transaktion hält andere Schreiber fern. Über eine zweite
    // Verbindung wird nur der zuletzt bestätigte Stand aus dem WAL gesichert.
    let path = Path::new(
        db.path()
            .ok_or_else(|| Error::bad("Datenbankpfad fehlt."))?,
    );
    let name = format!("sicherung-{}.sqlite3", Uuid::new_v4().simple());
    cli::backup(&connect(path)?, &path.with_file_name(&name))?;
    Ok(name)
}

fn conflict() -> Error {
    Error::new(
        409,
        "Stand geändert. Aktuellen Entwurf laden und Unterschiede prüfen.",
    )
}

/// Behält die gebuchten Exemplare samt Bildbezügen und beginnt einen reinen Nachtrag.
pub fn reopen(db: &Connection, id: &str, version: &Value, count: &Value) -> Result<Value> {
    let current = read(db, id)?;
    if current["serie"]["status"] != "erfasst" || current["version"] != *version {
        return Err(conflict());
    }
    let expected = store::expected_count(count)?;
    check(
        expected.is_none_or(|n| n >= current["serie"]["bestand"].as_i64().unwrap_or_default()),
        "Die Gesamtzahl unterschreitet den vorhandenen Bestand.",
    )?;
    let backup_name = backup(db)?;
    let next = current["version"].as_i64().ok_or_else(conflict)? + 1;
    let body = json!({"notiz":current["notiz"],"ergebnis":{"serie":id,"ausgaben":{},"muenzen":[]}});
    db.execute(
        "UPDATE batches SET finished=NULL,receipt=NULL,expected=? WHERE id=?",
        params![expected, id],
    )?;
    db.execute("INSERT INTO drafts(batch,version,body) VALUES(?,?,?)
        ON CONFLICT(batch) DO UPDATE SET version=excluded.version,body=excluded.body,preview=NULL,result=NULL",
        params![id,next,body.to_string()])?;
    Ok(json!({"serie":id,"version":next,"sicherung":backup_name,"vorhanden":current["vorhanden"]}))
}

pub fn run(db: &Connection, id: &str, action: &str, args: &Value) -> Result<Value> {
    let allowed: &[&str] = match action {
        "speichern" => &["serie", "version", "ergebnis", "notiz"],
        "pruefen" => &["serie", "version"],
        "uebernehmen" => &["serie", "version", "vorschau"],
        _ => return Err(Error::bad("Unbekannte Aktion.")),
    };
    check(
        args["serie"] == id
            && args
                .as_object()
                .is_some_and(|o| o.keys().all(|k| allowed.contains(&k.as_str()))),
        "Ungültige Anfrage oder abweichende Serie.",
    )?;
    let current = read(db, id)?;
    let version = args["version"]
        .as_i64()
        .ok_or_else(|| Error::bad("Entwurfsversion fehlt."))?;
    if current["version"] != version {
        return Err(conflict());
    }
    if action == "uebernehmen"
        && (!args["vorschau"].is_string() || args["vorschau"] != current["vorschau"])
    {
        return Err(conflict());
    }
    if current["serie"]["status"] != "offen" {
        return if action == "uebernehmen" && current["beleg"].is_object() {
            Ok(current["beleg"].clone())
        } else {
            Err(conflict())
        };
    }
    if action == "speichern" {
        let data = &args["ergebnis"];
        let note = args
            .get("notiz")
            .map_or(Some(""), Value::as_str)
            .filter(|s| s.chars().count() <= 8000)
            .ok_or_else(|| Error::bad("Ungültige Entwurfsnotiz."))?;
        check(
            data["serie"] == id
                && data.as_object().is_some_and(|o| {
                    o.keys()
                        .all(|k| matches!(k.as_str(), "serie" | "muenzen" | "ausgaben"))
                })
                && data["muenzen"]
                    .as_array()
                    .is_some_and(|a| a.len() <= 1000 && a.iter().all(Value::is_object))
                && data.get("ausgaben").is_none_or(Value::is_object),
            "Ergebnis passt nicht zur Serie.",
        )?;
        let body = json!({"ergebnis":data,"notiz":note}).to_string();
        check(body.len() <= 4_000_000, "Entwurf zu groß.")?;
        db.execute("INSERT INTO drafts(batch,version,body) VALUES(?,?,?)
          ON CONFLICT(batch) DO UPDATE SET version=excluded.version,body=excluded.body,preview=NULL",params![id,version+1,body])?;
        return Ok(json!({"serie":id,"version":version+1}));
    }
    check(version > 0, "Zuerst den Entwurf speichern.")?;
    if action == "pruefen" {
        db.execute_batch("SAVEPOINT simulation")?;
        let mut result = store::apply_batch(db, id, &current["ergebnis"])?;
        db.execute_batch("ROLLBACK TO simulation; RELEASE simulation")?;
        let token = Uuid::new_v4().simple().to_string();
        db.execute(
            "UPDATE drafts SET preview=? WHERE batch=?",
            params![token, id],
        )?;
        result["vorschau"] = token.into();
        result["version"] = version.into();
        result["serie"] = id.into();
        return Ok(result);
    }
    let prior: i64 = db.query_one(
        "SELECT coalesce(max(num),0) FROM coins WHERE batch=?",
        [id],
        |row| row.get(0),
    )?;
    let backup_name = backup(db)?;
    let mut result = store::apply_batch(db, id, &current["ergebnis"])?;
    let ids = db
        .prepare("SELECT printf('M%04d',num) FROM coins WHERE batch=? AND num>? ORDER BY num")?
        .query_map(params![id, prior], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    result["nummern"] = json!(ids);
    result["serie"] = id.into();
    result["sicherung"] = backup_name.into();
    db.execute(
        "UPDATE drafts SET result=? WHERE batch=?",
        params![result.to_string(), id],
    )?;
    Ok(result)
}
