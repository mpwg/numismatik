// SPDX-License-Identifier: AGPL-3.0-or-later
//! Aufbewahrung, historische Bildzuordnung und dauerhafte Übernahmebelege.
//! Schreibvorgänge erfolgen innerhalb der IMMEDIATE-Transaktion des Aufrufers.
use crate::{Error, Result, check, store};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use uuid::Uuid;

pub fn migrate(db: &Connection) -> Result<()> {
    db.execute_batch(
        "
        DROP INDEX IF EXISTS coins_type;
        ALTER TABLE coins RENAME TO old_coins;
        ALTER TABLE pictures RENAME TO old_pictures;
        ALTER TABLE batches RENAME TO old_batches;
        ALTER TABLE containers RENAME TO old_containers;",
    )?;
    db.execute_batch(include_str!("schema.sql"))?;
    db.execute_batch("
        INSERT INTO containers(id,name,kind,country,updated) SELECT * FROM old_containers;
        INSERT INTO areas(id,box,sheet,name)
          SELECT 'B'||rowid,box,sheet,'Blatt '||sheet FROM old_batches;
        INSERT INTO batches(id,box,sheet,mode,notes,expected,created,finished,receipt,area)
          SELECT *, 'B'||rowid FROM old_batches;
        INSERT INTO pictures SELECT * FROM old_pictures;
        INSERT INTO coins(num,batch,row_no,pocket,position,type_id,front,back,details,version,area)
          SELECT m.*, b.area FROM old_coins m JOIN batches b ON b.id=m.batch;
        UPDATE sqlite_sequence SET seq=max(seq,coalesce((SELECT seq FROM sqlite_sequence WHERE name='old_coins'),0))
          WHERE name='coins';

        -- Frühere Nahaufnahmen und Fachwechsel sind in den Änderungsständen
        -- enthalten. Je Bildpaar zählt die früheste dokumentierte Bildlage.
        INSERT INTO captures(num,batch,front,back,front_region,back_region,row_no,pocket,position)
          SELECT c.num,m.batch,c.previous->>'fotoVorn',c.previous->>'fotoHinten',
            coalesce(c.previous->'vorn','null'),c.previous->'hinten',
            c.previous->>'reihe',c.previous->>'fach',m.position
          FROM changes c JOIN coins m ON m.num=c.num
          WHERE c.previous->>'fotoVorn' IS NOT NULL ORDER BY c.version
          ON CONFLICT(num,front) DO NOTHING;
        INSERT INTO captures(num,batch,front,back,front_region,back_region,row_no,pocket,position)
          SELECT num,batch,front,back,coalesce(details->'vorn','null'),details->'hinten',
            row_no,pocket,position FROM coins WHERE true
          ON CONFLICT(num,front) DO NOTHING;

        INSERT INTO receipts(id,batch,created,version,preview,result)
          SELECT 'R'||b.rowid,b.id,b.finished,d.version,d.preview,
            json_set(coalesce(d.result,'{}'),'$.unvollstaendig',json('true'))
          FROM batches b LEFT JOIN drafts d ON d.batch=b.id WHERE b.finished IS NOT NULL;
        UPDATE drafts SET preview=NULL WHERE result IS NULL;
        DROP TABLE old_coins;
        DROP TABLE old_pictures;
        DROP TABLE old_batches;
        DROP TABLE old_containers;")?;
    Ok(())
}

pub fn areas(db: &Connection) -> Result<Value> {
    store::by_id(store::json_rows(
        db,
        "SELECT json_object('id',id,'album',box,'blatt',sheet,'name',name,'version',version)
         FROM areas ORDER BY box,sheet",
        [],
    )?)
}

pub fn box_info(db: &Connection, id: &str) -> Result<Value> {
    store::box_rows(db, Some(store::key(id)?))?
        .pop()
        .ok_or_else(|| Error::new(404, "Behälter fehlt."))
}

pub fn area(db: &Connection, id: &str) -> Result<Value> {
    store::json_rows(
        db,
        "SELECT json_object('id',id,'album',box,'blatt',sheet,'name',name,'version',version)
         FROM areas WHERE id=?",
        [store::key(id)?],
    )?
    .pop()
    .ok_or_else(|| Error::new(404, "Bereich fehlt."))
}

fn fields(data: &Value, allowed: &[&str]) -> Result<()> {
    check(
        data.as_object()
            .is_some_and(|o| !o.is_empty() && o.keys().all(|k| allowed.contains(&k.as_str()))),
        "Unbekannte oder fehlende Felder.",
    )
}

fn check_version(input: &Value, current: &Value) -> Result<()> {
    let v = input["version"]
        .as_i64()
        .filter(|n| *n > 0)
        .ok_or_else(|| Error::bad("Version fehlt."))?;
    if current["version"] != v {
        return Err(Error::new(
            409,
            "Zwischenzeitlich geändert. Bitte neu laden.",
        ));
    }
    Ok(())
}

pub fn save_box(db: &Connection, id: Option<&str>, data: &Value) -> Result<Value> {
    let id = if let Some(id) = id {
        fields(data, &["name", "einband", "version"])?;
        check(
            data.get("name").is_some() || data.get("einband").is_some(),
            "Änderung fehlt.",
        )?;
        let current = box_info(db, id)?;
        check_version(data, &current)?;
        let name = store::text(
            data,
            "name",
            current["name"].as_str().unwrap_or_default(),
            120,
            true,
        )?;
        let cover = data.get("einband").unwrap_or(&current["einband"]);
        if !cover.is_null() && cover != &current["einband"] {
            let photo = store::key(cover.as_str().unwrap_or_default())?;
            check(
                db.prepare(
                    "SELECT 1 FROM pictures p LEFT JOIN batches b ON b.id=p.batch
                     WHERE p.id=? AND p.box=? AND (p.side='einband'
                       OR (p.side='detail' AND b.finished IS NOT NULL))",
                )?
                .exists(params![photo, id])?,
                "Einband oder Detailfoto einer erfassten Serie dieses Behälters wählen.",
            )?;
        }
        if current["name"] != name || current["einband"] != *cover {
            db.execute("UPDATE containers SET name=?,cover=?,version=version+1,updated=date('now') WHERE id=?",
                params![name,cover.as_str(),id])?;
        }
        id
    } else {
        fields(data, &["id", "name", "art"])?;
        let name = store::text(data, "name", "", 120, true)?;
        let id = store::key(data["id"].as_str().unwrap_or_default())?;
        let kind = data["art"].as_str().unwrap_or_default();
        check(
            matches!(
                kind,
                "Album" | "Dose" | "Kiste" | "Schachtel" | "Tablett" | "Etui" | "Sonstiges"
            ),
            "Unbekannte Behälterart.",
        )?;
        db.execute(
            "INSERT INTO containers(id,name,kind) VALUES(?,?,?)",
            [id, name, kind],
        )?;
        id
    };
    box_info(db, id)
}

pub fn save_area(db: &Connection, id: Option<&str>, data: &Value) -> Result<Value> {
    let mut values = if let Some(id) = id {
        fields(data, &["album", "blatt", "name", "version"])?;
        let current = area(db, id)?;
        check_version(data, &current)?;
        current
    } else {
        fields(data, &["album", "blatt", "name"])?;
        json!({})
    };
    let before = values.clone();
    for field in ["album", "blatt", "name"] {
        if let Some(value) = data.get(field) {
            values[field] = value.clone();
        }
    }
    let album = values["album"].as_str().unwrap_or_default();
    box_info(db, album)?;
    let sheet = store::integer(&values["blatt"], 99_999)?;
    let fallback = format!("Blatt {sheet}");
    let name = store::text(&values, "name", &fallback, 120, true)?;
    let id = if let Some(id) = id {
        if before["album"] != album || before["blatt"] != sheet || before["name"] != name {
            db.execute(
                "UPDATE areas SET box=?,sheet=?,name=?,version=version+1 WHERE id=?",
                params![album, sheet, name, id],
            )?;
            db.execute("UPDATE coins SET version=version+1 WHERE area=?", [id])?;
        }
        id.to_string()
    } else {
        let id = format!("B{}", Uuid::new_v4().simple());
        db.execute(
            "INSERT INTO areas(id,box,sheet,name) VALUES(?,?,?,?)",
            params![id, album, sheet, name],
        )?;
        id
    };
    db.execute(
        "UPDATE containers SET updated=date('now') WHERE id IN (?,?)",
        params![album, before["album"].as_str()],
    )?;
    area(db, &id)
}

pub fn ensure_area(db: &Connection, album: &str, sheet: i64) -> Result<String> {
    if let Some(id) = db
        .query_row(
            "SELECT id FROM areas WHERE box=? AND sheet=?",
            params![album, sheet],
            |r| r.get(0),
        )
        .optional()?
    {
        return Ok(id);
    }
    let created = save_area(db, None, &json!({"album":album,"blatt":sheet}))?;
    Ok(created["id"].as_str().unwrap().to_string())
}

pub fn place(coin: &Value) -> Value {
    let mut out = if coin["bereich"].is_string() {
        json!({"bereich":coin["bereich"]})
    } else if coin["album"].is_string() {
        json!({"album":coin["album"]})
    } else {
        return Value::Null;
    };
    if coin["fach"].is_number() {
        for k in ["reihe", "fach", "lage"] {
            out[k] = coin[k].clone();
        }
    }
    out
}

/// Nur ein direktes Behälterziel oder eine stabile Bereichskennung. Der
/// Behälter eines Bereichs ergibt sich immer aus seiner aktuellen Zuordnung.
pub fn target(db: &Connection, raw: &Value) -> Result<Value> {
    if raw.is_null() {
        return Ok(Value::Null);
    }
    fields(raw, &["album", "bereich", "reihe", "fach", "lage"])?;
    match (raw.get("album"), raw.get("bereich")) {
        (Some(Value::String(id)), None) => {
            box_info(db, id)?;
        }
        (None, Some(Value::String(id))) => {
            area(db, id)?;
        }
        _ => return Err(Error::bad("Behälter oder Bereich als Ziel angeben.")),
    }
    let mut result = raw.clone();
    if raw.get("reihe").is_some() || raw.get("fach").is_some() || raw.get("lage").is_some() {
        store::integer(&raw["reihe"], 99999)?;
        store::integer(&raw["fach"], 99999)?;
        result["lage"] = store::text(raw, "lage", "einzeln", 120, true)?.into();
    }
    Ok(result)
}

pub fn assign(db: &Connection, num: i64, ort: &Value) -> Result<()> {
    let (album, area, row, pocket, pos) = (
        ort["album"].as_str(),
        ort["bereich"].as_str(),
        ort["reihe"].as_i64(),
        ort["fach"].as_i64(),
        ort["lage"].as_str(),
    );
    if let Some(pos) = pos {
        let mut stmt=db.prepare_cached("SELECT position FROM coins WHERE num<>? AND box IS ? AND area IS ? AND row_no=? AND pocket=?")?;
        let mut rows = stmt.query(params![num, album, area, row, pocket])?;
        let pos = pos.to_lowercase().to_uppercase();
        while let Some(row) = rows.next()? {
            let other = row.get::<_, String>(0)?.to_lowercase().to_uppercase();
            if pos == "EINZELN" || other == "EINZELN" || pos == other {
                return Err(Error::new(409, "Der Zielplatz ist bereits belegt."));
            }
        }
    }
    db.execute(
        "UPDATE coins SET box=?,area=?,row_no=?,pocket=?,position=? WHERE num=?",
        params![album, area, row, pocket, pos, num],
    )?;
    db.execute("UPDATE containers SET updated=date('now') WHERE id=coalesce(?,(SELECT box FROM areas WHERE id=?))",params![album,area])?;
    Ok(())
}

pub fn coin(db: &Connection, id: &str) -> Result<Value> {
    let num = store::coin_number(id)?;
    store::coins(db, Some(num))?
        .pop()
        .ok_or_else(|| Error::new(404, "Münze fehlt."))
}

pub fn move_coin(db: &Connection, id: &str, data: &Value) -> Result<Value> {
    fields(data, &["ort", "version"])?;
    let current = coin(db, id)?;
    check_version(data, &current)?;
    let ort = target(
        db,
        data.get("ort").ok_or_else(|| Error::bad("Ziel fehlt."))?,
    )?;
    if place(&current) == ort {
        return Ok(current);
    }
    let n = store::coin_number(id)?;
    assign(db, n, &ort)?;
    db.execute(
        "INSERT INTO changes(num,version,previous) VALUES(?,?,?)",
        params![
            n,
            current["version"].as_i64(),
            json!({"ort":place(&current)}).to_string()
        ],
    )?;
    db.execute("UPDATE coins SET version=version+1 WHERE num=?", [n])?;
    db.execute(
        "UPDATE containers SET updated=date('now') WHERE id=?",
        [current["album"].as_str()],
    )?;
    coin(db, id)
}

pub fn receipt_rows(db: &Connection, batch: Option<&str>, id: Option<&str>) -> Result<Vec<Value>> {
    store::json_rows(
        db,
        "SELECT json_set(result,'$.id',id,'$.serie',batch,'$.erstellt',created)
        FROM receipts WHERE (?1 IS NULL OR batch=?1) AND (?2 IS NULL OR id=?2) ORDER BY rowid",
        params![batch, id],
    )
}

pub fn receipts(db: &Connection) -> Result<Value> {
    Ok(Value::Array(receipt_rows(db, None, None)?))
}

pub fn receipt(db: &Connection, id: &str) -> Result<Value> {
    receipt_rows(db, None, Some(store::key(id)?))?
        .pop()
        .ok_or_else(|| Error::new(404, "Beleg fehlt."))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{draft, photo};
    fn batch(db: &Connection, id: &str, mut info: Value) -> Result<String> {
        info["modus"] = "einseitig".into();
        store::new_batch(
            db,
            &info,
            &[(
                "vorn".to_string(),
                photo::Picture {
                    id: id.into(),
                    width: 300,
                    height: 200,
                    digest: id.into(),
                    extension: "png".into(),
                    avif: vec![1],
                    preview: vec![2],
                    provenance: String::new(),
                },
            )],
        )
    }
    fn action(db: &mut Connection, uid: &str, op: &str, mut request: Value) -> Result<Value> {
        request["serie"] = uid.into();
        let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let result = draft::run(&tx, uid, op, &request)?;
        tx.commit()?;
        Ok(result)
    }
    fn fixture(db: &Connection) -> Result<Value> {
        let id = batch(
            db,
            "first",
            json!({"album":"A","art":"Album","name":"Album A","blatt":2}),
        )?;
        store::apply_batch(
            db,
            &id,
            &json!({"serie":id,"ausgaben":{"T":{"name":"Test"}},
            "muenzen":[{"typ":"T","reihe":1,"fach":1,"vorn":[10,20,10,0]},
                {"typ":"T","reihe":1,"fach":2,"vorn":[30,20,10,0]},
                {"typ":"T","reihe":1,"fach":3,"vorn":[50,20,10,0]}]}),
        )?;
        save_box(db, None, &json!({"id":"D","art":"Dose","name":"Dose"}))?;
        save_box(db, None, &json!({"id":"B","art":"Album","name":"Album B"}))?;
        store::one_batch(db, &id)
    }

    #[test]
    fn current_places_are_independent_of_photos_and_move_with_the_area() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let db = crate::init(&dir.path().join("test.sqlite3"))?;
        let series = fixture(&db)?;
        let first = coin(&db, "M0001")?;
        let id = first["bereich"].as_str().unwrap();
        let seat = place(&first);
        let tin = move_coin(&db, "M0001", &json!({"version":1,"ort":{"album":"D"}}))?;
        assert_eq!(tin["album"], "D");
        assert!(tin["fach"].is_null() && tin["bereich"].is_null() && tin["blatt"].is_null());
        assert_eq!(tin["aufnahmen"], first["aufnahmen"]);
        assert_eq!(
            move_coin(&db, "M0001", &json!({"version":1,"ort":null}))
                .unwrap_err()
                .status,
            409
        );
        let loose = move_coin(&db, "M0001", &json!({"version":2,"ort":null}))?;
        assert!(loose["album"].is_null());
        assert_eq!(loose["id"], first["id"]);
        assert_eq!(loose["aufnahmen"], first["aufnahmen"]);
        let next = batch(
            &db,
            "next",
            json!({"album":"A","name":"Album A","art":"Album","blatt":2}),
        )?;
        store::apply_batch(
            &db,
            &next,
            &json!({"serie":next,"muenzen":[{"typ":"T","reihe":1,"fach":1,"vorn":[70,20,10,0]}]}),
        )?;
        assert_eq!(place(&coin(&db, "M0004")?), seat);
        let old = store::collection(&db)?;
        let error = move_coin(&db, "M0001", &json!({"version":3,"ort":seat})).unwrap_err();
        assert_eq!(error.status, 409);
        assert_eq!(store::collection(&db)?, old);
        save_box(&db, Some("B"), &json!({"version":1,"name":"Neues Album"}))?;
        assert_eq!(box_info(&db, "B")?["name"], "Neues Album");
        let taken = save_area(&db, None, &json!({"album":"B","blatt":3,"name":"Belegt"}))?;
        assert_eq!(
            save_area(&db, Some(id), &json!({"version":1,"album":"B","blatt":3}))
                .unwrap_err()
                .status,
            409
        );
        let moved = save_area(
            &db,
            Some(id),
            &json!({"version":1,"album":"B","blatt":4,"name":"Einlage"}),
        )?;
        assert_eq!(moved["id"], id);
        assert_ne!(taken["id"], id);
        assert_eq!(moved["version"], 2);
        for n in 2..=4 {
            let item = coin(&db, &format!("M{n:04}"))?;
            assert_eq!(item["bereich"], id);
            assert_eq!(item["album"], "B");
            assert_eq!(item["blatt"], 4);
            assert_eq!(item["aufnahmen"][0]["album"], "A");
            assert_eq!(item["aufnahmen"][0]["blatt"], 2);
            assert_eq!(item["version"], 2);
        }
        let candidate = json!({"bereich":id,"reihe":1,"plaetze":[{"id":"M0002","version":2,"fach":1},{"id":"M0004","version":2,"fach":2}]});
        assert!(
            crate::intake::reorder(&db, &candidate, &[])?
                .get("vorschau")
                .is_some()
        );
        assert_eq!(coin(&db, "M0001")?, loose);
        assert_eq!(
            store::one_batch(&db, series["id"].as_str().unwrap())?["blatt"],
            2
        );
        Ok(())
    }

    #[test]
    fn mixed_capture_adds_two_numbers_and_persists_each_receipt() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("test.sqlite3");
        let mut db = crate::init(&path)?;
        fixture(&db)?;
        let id = batch(&db, "tray", json!({"anzahl":5}))?;
        let mut data = json!({"serie":id,"muenzen":[
            {"bestand":"M0001","version":1,"vorn":[10,20,10,0]},
            {"bestand":"M0002","version":1,"vorn":[30,20,10,0],"ort":null},
            {"bestand":"M0003","version":1,"vorn":[50,20,10,0],"ort":{"album":"D"}},
            {"typ":"T","vorn":[70,20,10,0]},
            {"bestand":null,"vorn":[90,20,10,0]}
        ]});
        let before = store::collection(&db)?;
        action(
            &mut db,
            &id,
            "speichern",
            json!({"version":0,"ergebnis":data}),
        )?;
        assert!(action(&mut db, &id, "pruefen", json!({"version":1})).is_err());
        data["muenzen"][4] = json!({"bestand":"M0001","version":1,"vorn":[90,20,10,0]});
        action(
            &mut db,
            &id,
            "speichern",
            json!({"version":1,"ergebnis":data}),
        )?;
        assert!(action(&mut db, &id, "pruefen", json!({"version":2})).is_err());
        data["muenzen"][4] =
            json!({"typ":"T","vorn":[90,20,10,0],"ort":{"album":"D","reihe":1,"fach":1}});
        action(
            &mut db,
            &id,
            "speichern",
            json!({"version":2,"ergebnis":data}),
        )?;
        let preview = action(&mut db, &id, "pruefen", json!({"version":3}))?;
        assert_eq!(preview["anzahl"], 5);
        assert_eq!(preview["bekannt"], 3);
        assert_eq!(preview["neu"], 2);
        assert!(preview["zuordnungen"][3]["id"].is_null());
        assert_eq!(store::collection(&db)?, before);
        let accept = json!({"version":3,"vorschau":preview["vorschau"]});
        let first = action(&mut db, &id, "uebernehmen", accept.clone())?;
        assert_eq!(first["nummern"], json!(["M0004", "M0005"]));
        assert_eq!(action(&mut db, &id, "uebernehmen", accept.clone())?, first);
        for n in 1..=3 {
            let c = coin(&db, &format!("M{n:04}"))?;
            assert_eq!(c["version"], 2);
            assert_eq!(c["fotoVorn"], "first");
            assert_eq!(c["aufnahmen"][1]["fotoVorn"], "tray");
        }
        assert_eq!(coin(&db, "M0001")?["album"], "A");
        assert!(coin(&db, "M0002")?["album"].is_null());
        assert_eq!(coin(&db, "M0003")?["album"], "D");
        assert!(coin(&db, "M0004")?["album"].is_null());
        assert_eq!(coin(&db, "M0005")?["fach"], 1);
        let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        draft::reopen(&tx, &id, &json!(3), &json!(6))?;
        tx.commit()?;
        assert_eq!(action(&mut db, &id, "uebernehmen", accept.clone())?, first);
        let photos = draft::read(&db, &id)?["serie"]["fotosatz"].clone();
        action(
            &mut db,
            &id,
            "speichern",
            json!({"version":4,"ergebnis":{"serie":id,"fotosatz":photos,"muenzen":[{"typ":"T","vorn":[110,20,10,0]}]}}),
        )?;
        let preview = action(&mut db, &id, "pruefen", json!({"version":5}))?;
        let second = action(
            &mut db,
            &id,
            "uebernehmen",
            json!({"version":5,"vorschau":preview["vorschau"]}),
        )?;
        assert_ne!(first["id"], second["id"]);
        assert_eq!(second["nummern"], json!(["M0006"]));
        let mut reopened = crate::init(&path)?;
        assert_eq!(action(&mut reopened, &id, "uebernehmen", accept)?, first);
        assert_eq!(draft::read(&reopened, &id)?["beleg"], second);
        assert_eq!(
            store::one_batch(&reopened, &id)?["belege"],
            json!([first, second])
        );
        assert_eq!(receipt(&db, first["id"].as_str().unwrap())?, first);
        assert_eq!(receipt(&db, second["id"].as_str().unwrap())?, second);
        assert_eq!(crate::cli::status(&db)?["muenzen"], 6);
        Ok(())
    }

    #[test]
    fn new_photos_count_only_remaining_residents_and_allow_explicit_rematching() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let mut db = crate::init(&dir.path().join("test.sqlite3"))?;
        let series = fixture(&db)?;
        let id = series["id"].as_str().unwrap();
        move_coin(&db, "M0001", &json!({"version":1,"ort":null}))?;
        let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        assert!(draft::reopen(&tx, id, &json!(0), &json!(2)).is_err());
        let next = batch(
            &tx,
            "again",
            json!({"album":"A","art":"Album","name":"Album A","blatt":2,
            "anzahl":2,"version":0,"wiederaufnahme":id}),
        )?;
        assert_eq!(next, id);
        tx.commit()?;
        let current = draft::read(&db, id)?;
        assert_eq!(current["serie"]["bestand"], 2);
        assert_eq!(current["vorhanden"][0]["id"], "M0002");
        let data = json!({"serie":id,"fotosatz":current["serie"]["fotosatz"],"muenzen":[
            {"bestand":"M0002","version":1,"vorn":[40,20,10,0]},
            {"bestand":"M0003","version":1,"vorn":[70,20,10,0]}]});
        action(
            &mut db,
            id,
            "speichern",
            json!({"version":1,"ergebnis":data}),
        )?;
        let preview = action(&mut db, id, "pruefen", json!({"version":2}))?;
        assert_eq!(preview["anzahl"], 2);
        assert_eq!(preview["neu"], 0);
        let receipt = action(
            &mut db,
            id,
            "uebernehmen",
            json!({"version":2,"vorschau":preview["vorschau"]}),
        )?;
        assert_eq!(receipt["nummern"], json!([]));
        assert_eq!(
            coin(&db, "M0002")?["aufnahmen"].as_array().unwrap().len(),
            2
        );
        assert_eq!(
            coin(&db, "M0001")?["aufnahmen"].as_array().unwrap().len(),
            1
        );
        assert_eq!(crate::cli::status(&db)?["muenzen"], 3);
        Ok(())
    }

    #[test]
    fn new_loose_photos_bind_results_and_preserve_matching_numbers_and_notes() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let mut db = crate::init(&dir.path().join("test.sqlite3"))?;
        let id = batch(&db, "old", json!({"anzahl":1}))?;
        let first = json!({"serie":id,"ausgaben":{"T":{"name":"Probe"}},
           "muenzen":[{"typ":"T","vorn":[10,20,10,0]}]});
        action(
            &mut db,
            &id,
            "speichern",
            json!({"version":0,"ergebnis":first,"notiz":"Nachsehen"}),
        )?;
        let bound = draft::read(&db, &id)?["ergebnis"].clone();
        assert_eq!(bound["fotosatz"]["vorn"], "old");
        let preview = action(&mut db, &id, "pruefen", json!({"version":1}))?;
        let approve = json!({"version":1,"vorschau":preview["vorschau"]});
        let receipt = action(&mut db, &id, "uebernehmen", approve.clone())?;
        assert_eq!(receipt["fotosatz"], bound["fotosatz"]);
        let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        batch(
            &tx,
            "new",
            json!({"anzahl":1,"wiederaufnahme":id,"version":1}),
        )?;
        tx.commit()?;
        let now = draft::read(&db, &id)?;
        assert_eq!(now["serie"]["fotosatz"]["vorn"], "new");
        assert_eq!(now["ergebnis"]["fotosatz"], now["serie"]["fotosatz"]);
        assert_eq!(now["abgleich"][0]["id"], "M0001");
        assert!(now["abgleich"][0]["album"].is_null());
        assert_eq!(now["vorhanden"], json!([]));
        assert_eq!(now["bildbelegung"], json!([]));
        for stale in [first, bound] {
            assert_eq!(
                action(
                    &mut db,
                    &id,
                    "speichern",
                    json!({"version":2,"ergebnis":stale})
                )
                .unwrap_err()
                .status,
                409
            );
        }
        assert_eq!(action(&mut db, &id, "uebernehmen", approve)?, receipt);
        let mut fresh = now["ergebnis"].clone();
        fresh["muenzen"] = json!([{"bestand":"M0001","version":1,"vorn":[10,20,10,0]}]);
        action(
            &mut db,
            &id,
            "speichern",
            json!({"version":2,"ergebnis":fresh}),
        )?;
        assert_eq!(draft::read(&db, &id)?["notiz"], "Nachsehen");
        action(
            &mut db,
            &id,
            "speichern",
            json!({"version":3,"ergebnis":fresh,"notiz":""}),
        )?;
        assert_eq!(draft::read(&db, &id)?["notiz"], "");
        let check = action(&mut db, &id, "pruefen", json!({"version":4}))?;
        assert_eq!(check["fotosatz"], fresh["fotosatz"]);
        let result = action(
            &mut db,
            &id,
            "uebernehmen",
            json!({"version":4,"vorschau":check["vorschau"]}),
        )?;
        assert_eq!(result["nummern"], json!([]));
        assert_eq!(result["fotosatz"], fresh["fotosatz"]);
        assert_eq!(crate::cli::status(&db)?["muenzen"], 1);
        Ok(())
    }

    #[test]
    fn photo_marks_and_current_seats_remain_separate_on_reopen() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let mut db = crate::init(&dir.path().join("test.sqlite3"))?;
        let initial = fixture(&db)?;
        let id = initial["id"].as_str().unwrap();
        let area = initial["bereich"].as_str().unwrap();
        move_coin(
            &db,
            "M0001",
            &json!({"version":1,"ort":{"bereich":area,"reihe":1,"fach":4}}),
        )?;
        let current = draft::read(&db, id)?;
        assert_eq!(current["bildbelegung"][0]["fach"], 1);
        assert_eq!(current["vorhanden"][2]["fach"], 4);
        assert_eq!(current["abgleich"][0]["fach"], 4);
        save_area(&db, Some(area), &json!({"version":1,"album":"B","blatt":3}))?;
        let moved = batch(
            &db,
            "different",
            json!({"album":"A","art":"Album","name":"Album A","blatt":2,
            "anzahl":3,"version":0,"wiederaufnahme":id}),
        )
        .unwrap_err();
        assert_eq!(moved.status, 409);
        let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        draft::reopen(&tx, id, &json!(0), &json!(3))?;
        tx.commit()?;
        let preview = action(&mut db, id, "pruefen", json!({"version":1}))?;
        assert_eq!(preview["plaetze"][0]["fach"], 1);
        assert_eq!(preview["vorhanden"][2]["fach"], 4);
        Ok(())
    }

    #[test]
    fn an_unlabelled_crop_cannot_be_booked_twice() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let mut db = crate::init(&dir.path().join("test.sqlite3"))?;
        let id = batch(&db, "single", json!({}))?;
        let mut data = json!({"serie":id,"ausgaben":{"T":{"name":"Probe"}},
            "muenzen":[{"typ":"T","vorn":[10,20,10,0]},{"typ":"T","vorn":[10.0,20,12,180]}]});
        action(
            &mut db,
            &id,
            "speichern",
            json!({"version":0,"ergebnis":data}),
        )?;
        assert!(action(&mut db, &id, "pruefen", json!({"version":1})).is_err());
        data["muenzen"].as_array_mut().unwrap().pop();
        action(
            &mut db,
            &id,
            "speichern",
            json!({"version":1,"ergebnis":data}),
        )?;
        let preview = action(&mut db, &id, "pruefen", json!({"version":2}))?;
        action(
            &mut db,
            &id,
            "uebernehmen",
            json!({"version":2,"vorschau":preview["vorschau"]}),
        )?;
        let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        draft::reopen(&tx, &id, &json!(2), &Value::Null)?;
        tx.commit()?;
        data["fotosatz"] = draft::read(&db, &id)?["serie"]["fotosatz"].clone();
        action(
            &mut db,
            &id,
            "speichern",
            json!({"version":3,"ergebnis":data}),
        )?;
        assert!(action(&mut db, &id, "pruefen", json!({"version":4})).is_err());
        assert_eq!(crate::cli::status(&db)?["muenzen"], 1);
        Ok(())
    }

    #[test]
    fn preview_loses_approval_after_concurrent_placement() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("test.sqlite3");
        let mut db = crate::init(&path)?;
        fixture(&db)?;
        let id = batch(&db, "loose", json!({}))?;
        let target = json!({"album":"D","reihe":5,"fach":8,"lage":"oben"});
        let data = json!({"serie":id,"muenzen":[{"typ":"T","ort":target,"vorn":[1,1,1,0]}]});
        action(
            &mut db,
            &id,
            "speichern",
            json!({"version":0,"ergebnis":data}),
        )?;
        let preview = action(&mut db, &id, "pruefen", json!({"version":1}))?;
        let mut other = crate::connect(&path)?;
        let tx = other.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        move_coin(
            &tx,
            "M0001",
            &json!({"version":1,"ort":{"album":"D","reihe":5,"fach":8,"lage":"unten"}}),
        )?;
        tx.commit()?;
        let before = store::collection(&db)?;
        let stale = action(
            &mut db,
            &id,
            "uebernehmen",
            json!({"version":1,"vorschau":preview["vorschau"]}),
        )
        .unwrap_err();
        assert_eq!(stale.status, 409);
        assert_eq!(store::collection(&db)?, before);
        assert_eq!(store::one_batch(&db, &id)?["status"], "offen");
        let preview = action(&mut db, &id, "pruefen", json!({"version":1}))?;
        move_coin(&other, "M0001", &json!({"version":2,"ort":target}))?;
        assert_eq!(
            action(
                &mut db,
                &id,
                "uebernehmen",
                json!({"version":1,"vorschau":preview["vorschau"]})
            )
            .unwrap_err()
            .status,
            409
        );
        assert_eq!(
            action(&mut db, &id, "pruefen", json!({"version":1}))
                .unwrap_err()
                .status,
            409
        );
        assert_eq!(crate::cli::status(&db)?["muenzen"], 3);
        Ok(())
    }
}
