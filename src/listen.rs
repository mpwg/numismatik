// SPDX-License-Identifier: AGPL-3.0-or-later
//! Gemeinsame Checklisten. Alle Änderungen laufen in einer IMMEDIATE-Transaktion.
use crate::{Error, Result, check, store};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use uuid::Uuid;

pub const SCHEMA: &str = "
CREATE TABLE checklists (
 id TEXT PRIMARY KEY,
 name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 100),
 version INTEGER NOT NULL DEFAULT 1 CHECK(version>0)
) STRICT;
CREATE TABLE checklist_entries (
 id TEXT PRIMARY KEY,
 list_id TEXT NOT NULL REFERENCES checklists(id) ON DELETE CASCADE,
 num INTEGER NOT NULL REFERENCES coins(num),
 found INTEGER NOT NULL DEFAULT 0 CHECK(found IN (0,1)),
 version INTEGER NOT NULL DEFAULT 1 CHECK(version>0),
 UNIQUE(list_id,num)
) STRICT;";

fn read(db: &Connection, id: Option<&str>) -> Result<Vec<Value>> {
    let condition = if id.is_some() { "WHERE l.id=?" } else { "" };
    store::json_rows(
        db,
        &format!(
            "SELECT json_object(
        'id', l.id, 'name', l.name, 'version', l.version,
        'eintraege', json_group_array(json_object(
            'id', e.id, 'muenze', printf('M%04d', e.num),
            'gefunden', json(CASE WHEN e.found THEN 'true' ELSE 'false' END),
            'version', e.version) ORDER BY e.rowid) FILTER (WHERE e.id IS NOT NULL))
        FROM checklists l LEFT JOIN checklist_entries e ON e.list_id=l.id
        {condition} GROUP BY l.rowid ORDER BY l.rowid"
        ),
        rusqlite::params_from_iter(id),
    )
}

pub fn all(db: &Connection) -> Result<Value> {
    Ok(json!({"listen":read(db,None)?}))
}

pub fn one(db: &Connection, id: &str) -> Result<Value> {
    read(db, Some(id))?
        .pop()
        .ok_or_else(|| Error::new(404, "Checkliste fehlt."))
}

fn fields(data: &Value, expected: &[&str]) -> Result<()> {
    check(
        data.as_object().is_some_and(|obj| {
            obj.len() == expected.len() && expected.iter().all(|key| obj.contains_key(*key))
        }),
        "Ungültige Felder für die Liste.",
    )
}

fn name(data: &Value) -> Result<&str> {
    data["name"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.chars().count() <= 100 && !s.contains(char::is_control))
        .ok_or_else(|| Error::bad("Listenname mit 1 bis 100 Zeichen erwartet."))
}

fn current_version(data: &Value, actual: i64) -> Result<()> {
    let version = data["version"]
        .as_i64()
        .filter(|v| *v > 0)
        .ok_or_else(|| Error::bad("Ungültige Version."))?;
    if actual != version {
        return Err(Error::new(
            409,
            "Zwischenzeitlich geändert. Bitte Listen neu laden.",
        ));
    }
    Ok(())
}

fn add(db: &Connection, id: &str, data: &Value) -> Result<bool> {
    let coins = data["muenzen"]
        .as_array()
        .ok_or_else(|| Error::bad("Münznummern erwartet."))?;
    let mut exists = db.prepare("SELECT 1 FROM coins WHERE num=?")?;
    let mut insert = db.prepare(
        "INSERT INTO checklist_entries(id,list_id,num) VALUES(?,?,?)
         ON CONFLICT(list_id,num) DO NOTHING",
    )?;
    let mut changed = false;
    for coin in coins {
        let ident = coin.as_str().unwrap_or_default();
        let num = store::coin_number(ident).map_err(|_| Error::bad("Ungültige Münznummer."))?;
        check(
            num > 0 && ident == format!("M{num:04}"),
            "Ungültige Münznummer.",
        )?;
        if !exists.exists([num])? {
            return Err(Error::new(404, "Münze fehlt."));
        }
        changed |= insert.execute(params![Uuid::new_v4().simple().to_string(), id, num])? > 0;
    }
    Ok(changed)
}

pub fn create(db: &Connection, data: &Value) -> Result<Value> {
    fields(data, &["name", "muenzen"])?;
    let id = Uuid::new_v4().simple().to_string();
    db.execute(
        "INSERT INTO checklists(id,name) VALUES(?,?)",
        params![id, name(data)?],
    )?;
    add(db, &id, data)?;
    Ok(json!({"id":id}))
}

fn list_version(db: &Connection, id: &str) -> Result<i64> {
    db.query_one(
        "SELECT version FROM checklists WHERE id=?",
        [store::key(id)?],
        |row| row.get(0),
    )
    .optional()?
    .ok_or_else(|| Error::new(404, "Liste fehlt."))
}

fn bump(db: &Connection, id: &str) -> Result<()> {
    db.execute("UPDATE checklists SET version=version+1 WHERE id=?", [id])?;
    Ok(())
}

pub fn change(db: &Connection, id: &str, data: &Value) -> Result<Value> {
    let version = list_version(db, id)?;
    if data.get("muenzen").is_some() {
        fields(data, &["muenzen"])?;
        if add(db, id, data)? {
            bump(db, id)?;
        }
    } else {
        fields(data, &["name", "version"])?;
        current_version(data, version)?;
        db.execute(
            "UPDATE checklists SET name=?1,version=version+1 WHERE id=?2 AND name<>?1",
            params![name(data)?, id],
        )?;
    }
    Ok(json!({"id":id}))
}

pub fn remove(db: &Connection, id: &str, data: &Value) -> Result<Value> {
    fields(data, &["version"])?;
    current_version(data, list_version(db, id)?)?;
    db.execute("DELETE FROM checklists WHERE id=?", [id])?;
    Ok(json!({"id":id}))
}

pub fn entry(db: &Connection, id: &str, item: &str, data: &Value, delete: bool) -> Result<Value> {
    // Änderungen anderer Einträge dürfen einen Haken nicht blockieren.
    let version = db
        .query_one(
            "SELECT version FROM checklist_entries WHERE list_id=? AND id=?",
            [store::key(id)?, store::key(item)?],
            |row| row.get(0),
        )
        .optional()?
        .ok_or_else(|| Error::new(404, "Listeneintrag fehlt."))?;
    current_version(data, version)?;
    let changed = if delete {
        fields(data, &["version"])?;
        db.execute("DELETE FROM checklist_entries WHERE id=?", [item])?
    } else {
        fields(data, &["gefunden", "version"])?;
        let found = data["gefunden"]
            .as_bool()
            .ok_or_else(|| Error::bad("Ungültiger Fundstatus."))?;
        db.execute(
            "UPDATE checklist_entries SET found=?1,version=version+1 WHERE id=?2 AND found<>?1",
            params![found, item],
        )?
    };
    if changed > 0 {
        bump(db, id)?;
    }
    Ok(json!({"id":id}))
}
