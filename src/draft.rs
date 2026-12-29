// SPDX-License-Identifier: AGPL-3.0-or-later
//! Sämtliche Schreibaufrufe laufen in einer IMMEDIATE-Transaktion.
use crate::{Error, Result, check, cli, connect, orte, store};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::path::Path;
use uuid::Uuid;

pub const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS drafts(
 batch TEXT PRIMARY KEY REFERENCES batches(id),
 version INTEGER NOT NULL,
 body TEXT NOT NULL CHECK(json_valid(body)),
 preview TEXT,
 result TEXT CHECK(json_valid(result))
) STRICT;";

pub fn read(db: &Connection, id: &str) -> Result<Value> {
    let series = store::one_batch(db, store::key(id)?)?;
    let row = db
        .query_row(
            "SELECT version,body,preview FROM drafts WHERE batch=?",
            [id],
            |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, Option<String>>(2)?,
                ))
            },
        )
        .optional()?;
    let mut out = json!({"serie":series,"version":0,"ergebnis":{"serie":id,"fotosatz":series["fotosatz"],"muenzen":[],"ausgaben":{}},"notiz":""});
    if let Some((version, body, preview)) = row {
        let mut data: Value = serde_json::from_str(&body)?;
        out["version"] = version.into();
        out["ergebnis"] = data["ergebnis"].take();
        out["notiz"] = data["notiz"].take();
        out["vorschau"] = json!(preview);
    }
    if series["status"] == "erfasst"
        && let Some(last) = series["belege"].as_array().and_then(|a| a.last())
    {
        out["beleg"] = last.clone();
    }
    if series["nachtrag"] == true {
        out["vorhanden"] = json!(store::occupied(db, id)?);
        out["bildbelegung"] = json!(store::photo_occupants(db, id)?);
        out["abgleich"] = json!(store::matching_coins(db, id)?);
    }
    Ok(out)
}

pub fn backup(db: &Connection) -> Result<String> {
    backup_file(db, false)
}

pub fn migration_backup(db: &Connection) -> Result<String> {
    backup_file(db, true)
}

fn backup_file(db: &Connection, migration: bool) -> Result<String> {
    // Die IMMEDIATE-Transaktion hält andere Schreiber fern. Über eine zweite
    // Verbindung wird nur der zuletzt bestätigte Stand aus dem WAL gesichert.
    let path = Path::new(
        db.path()
            .ok_or_else(|| Error::bad("Datenbankpfad fehlt."))?,
    );
    let prefix = if migration {
        "sicherung-migration"
    } else {
        "sicherung"
    };
    let name = format!("{prefix}-{}.sqlite3", Uuid::new_v4().simple());
    cli::backup(&connect(path)?, &path.with_file_name(&name))?;
    if !migration {
        crate::retention::register(path, &name)?;
    }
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
    reopen_batch(db, id, version, count, None)
}

pub fn reopen_batch(
    db: &Connection,
    id: &str,
    version: &Value,
    count: &Value,
    new_photos: Option<Value>,
) -> Result<Value> {
    let current = read(db, id)?;
    if current["serie"]["status"] != "erfasst" || current["version"] != *version {
        return Err(conflict());
    }
    let expected = store::expected_count(count)?;
    check(
        new_photos.is_some()
            || expected
                .is_none_or(|n| n >= current["serie"]["bestand"].as_i64().unwrap_or_default()),
        "Die Gesamtzahl unterschreitet den vorhandenen Bestand.",
    )?;
    let backup_name = backup(db)?;
    let next = current["version"].as_i64().ok_or_else(conflict)? + 1;
    let photos = new_photos.as_ref().unwrap_or(&current["serie"]["fotosatz"]);
    let body = json!({"notiz":current["notiz"],"ergebnis":{"serie":id,"fotosatz":photos,"ausgaben":{},"muenzen":[]}});
    db.execute(
        "UPDATE batches SET finished=NULL,receipt=NULL,expected=? WHERE id=?",
        params![expected, id],
    )?;
    db.execute("INSERT INTO drafts(batch,version,body) VALUES(?,?,?)
        ON CONFLICT(batch) DO UPDATE SET version=excluded.version,body=excluded.body,preview=NULL,result=NULL",
        params![id,next,body.to_string()])?;
    Ok(
        json!({"serie":id,"version":next,"sicherung":backup_name,"vorhanden":current["vorhanden"],"fotosatz":photos}),
    )
}

pub fn save_receipt(
    db: &Connection,
    batch: &str,
    version: Option<i64>,
    preview: Option<&str>,
    result: &Value,
) -> Result<Value> {
    let id = format!("R{}", Uuid::new_v4().simple());
    db.execute(
        "INSERT INTO receipts(id,batch,version,preview,result) VALUES(?,?,?,?,?)",
        params![id, batch, version, preview, result.to_string()],
    )?;
    orte::receipt(db, &id)
}

/// Bindet die Freigabe an die konkrete Belegung und die aktuellen
/// Bereichszuordnungen. Änderungen an anderen Blättern stören sie nicht.
fn snapshot(db: &Connection, current: &Value) -> Result<String> {
    let mut hash = Sha256::new();
    for data in [
        &current["serie"]["fotosatz"],
        &current["bildbelegung"],
        &current["abgleich"],
        &current["vorhanden"],
    ] {
        hash.update(serde_json::to_vec(data)?);
    }
    let mut targets = std::collections::BTreeSet::new();
    for item in current["ergebnis"]["muenzen"]
        .as_array()
        .ok_or_else(|| Error::bad("Münzen fehlen."))?
    {
        if let Some(id) = item["bestand"].as_str() {
            let version: i64 = db.query_one(
                "SELECT version FROM coins WHERE num=?",
                [store::coin_number(id)?],
                |row| row.get(0),
            )?;
            if item["version"] != version {
                return Err(conflict());
            }
        }
        let target = item.get("ort").unwrap_or(&current["serie"]);
        if let Some(id) = target["bereich"].as_str() {
            targets.insert((None, Some(id)));
        } else if let Some(id) = target["album"].as_str() {
            targets.insert((Some(id), None));
        }
    }
    for (album, area) in targets {
        let version: i64 = if let Some(id) = area {
            db.query_one("SELECT version FROM areas WHERE id=?", [id], |r| r.get(0))?
        } else {
            db.query_one("SELECT version FROM containers WHERE id=?", [album], |r| {
                r.get(0)
            })?
        };
        let places = store::json_rows(
            db,
            "SELECT json_array(num,row_no,pocket,position)
            FROM coins WHERE box IS ? AND area IS ? ORDER BY num",
            params![album, area],
        )?;
        hash.update(serde_json::to_vec(&(album, area, version, places))?);
    }
    Ok(hex::encode(hash.finalize()))
}

// Ungebundene Altdateien sind nur vor der allerersten Buchung zulässig.
// Eine neue Versionsnummer allein belegt nicht, welche Fotos ausgewertet wurden.
fn check_photos(series: &Value, data: &Value) -> Result<()> {
    if !series["fotosatz"]["vorn"].is_string()
        || match data.get("fotosatz") {
            Some(photos) => *photos != series["fotosatz"],
            None => series["nachtrag"] == true,
        }
    {
        return Err(Error::new(
            409,
            "Fotosatz fehlt oder hat sich geändert. Aktuelle Fotos laden und die Zuordnungen neu prüfen.",
        ));
    }
    Ok(())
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
    if action == "uebernehmen"
        && let Some(preview) = args["vorschau"].as_str()
        && let Some(receipt) = db
            .query_row(
                "SELECT id FROM receipts WHERE batch=? AND version=? AND preview=?",
                params![id, version, preview],
                |r| r.get::<_, String>(0),
            )
            .optional()?
    {
        return orte::receipt(db, &receipt);
    }
    if current["version"] != version {
        return Err(conflict());
    }
    if action == "uebernehmen"
        && (!args["vorschau"].is_string() || args["vorschau"] != current["vorschau"])
    {
        return Err(conflict());
    }
    if current["serie"]["status"] != "offen" {
        return Err(conflict());
    }
    if action == "speichern" {
        let mut data = args["ergebnis"].clone();
        let note = args
            .get("notiz")
            .unwrap_or(&current["notiz"])
            .as_str()
            .filter(|s| s.chars().count() <= 8000)
            .ok_or_else(|| Error::bad("Ungültige Entwurfsnotiz."))?;
        check(
            data["serie"] == id
                && data.as_object().is_some_and(|o| {
                    o.keys().all(|k| {
                        matches!(k.as_str(), "serie" | "fotosatz" | "muenzen" | "ausgaben")
                    })
                })
                && data["muenzen"]
                    .as_array()
                    .is_some_and(|a| a.len() <= 1000 && a.iter().all(Value::is_object))
                && data.get("ausgaben").is_none_or(Value::is_object),
            "Ergebnis passt nicht zur Serie.",
        )?;
        check_photos(&current["serie"], &data)?;
        data["fotosatz"] = current["serie"]["fotosatz"].clone();
        let body = json!({"ergebnis":data,"notiz":note}).to_string();
        check(body.len() <= 4_000_000, "Entwurf zu groß.")?;
        db.execute("INSERT INTO drafts(batch,version,body) VALUES(?,?,?)
          ON CONFLICT(batch) DO UPDATE SET version=excluded.version,body=excluded.body,preview=NULL",params![id,version+1,body])?;
        return Ok(json!({"serie":id,"version":version+1}));
    }
    check(version > 0, "Zuerst den Entwurf speichern.")?;
    check_photos(&current["serie"], &current["ergebnis"])?;
    if action == "pruefen" {
        db.execute_batch("SAVEPOINT simulation")?;
        let simulation = store::apply_batch(db, id, &current["ergebnis"]);
        db.execute_batch("ROLLBACK TO simulation; RELEASE simulation")?;
        let mut result = simulation?;
        if let Some(items) = result["zuordnungen"].as_array_mut() {
            for item in items {
                if item["neu"] == true {
                    item["id"] = Value::Null;
                }
            }
        }
        result.as_object_mut().unwrap().remove("nummern");
        let token = format!("{}.{}", Uuid::new_v4().simple(), snapshot(db, &current)?);
        db.execute(
            "UPDATE drafts SET preview=? WHERE batch=?",
            params![token, id],
        )?;
        result["vorschau"] = token.into();
        result["version"] = version.into();
        result["serie"] = id.into();
        return Ok(result);
    }
    let preview = args["vorschau"].as_str().ok_or_else(conflict)?;
    if preview.split_once('.').map(|(_, stamp)| stamp) != Some(snapshot(db, &current)?.as_str()) {
        return Err(conflict());
    }
    let backup_name = backup(db)?;
    let mut result = store::apply_batch(db, id, &current["ergebnis"])?;
    result["sicherung"] = backup_name.into();
    save_receipt(db, id, Some(version), Some(preview), &result)
}
