// SPDX-License-Identifier: AGPL-3.0-or-later
//! SQLite-Katalog. Die Aufrufer umschließen jeden Vorgang mit einer Transaktion.
//! Dadurch nutzen Vorschau und Übernahme denselben Prüf- und Schreibpfad.

use crate::photo::Picture;
use crate::{Error, Result, check, orte};
use jiff::civil::Date;
use regex::Regex;
use rusqlite::{Connection, OptionalExtension, Params, params};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::sync::LazyLock;
use uuid::Uuid;

pub(crate) const EDITABLE: &[&str] = &[
    "typSicher",
    "paarung",
    "land",
    "jahr",
    "jahrStatus",
    "erhaltung",
    "beobachtung",
    "pruefen",
    "praegequalitaet",
    "einschaetzung",
    "praegestaette",
    "frage",
    "ausgewaehlt",
    "wertMin",
    "wertMax",
    "wertQuelle",
    "wertStand",
    "oenbMin",
    "oenbMax",
    "sammlerMin",
    "sammlerMax",
    "materialMin",
    "materialMax",
    "vergleichQuelle",
    "vergleichStand",
    "vergleichSerie",
];
const FIXED: &[&str] = &["reihe", "fach", "lage", "typ", "vorn", "hinten"];
const LEGACY: &[&str] = &["id", "album", "blatt", "fotoVorn", "fotoHinten"];

pub(crate) fn key(s: &str) -> Result<&str> {
    check(
        s.len() <= 40
            && s.as_bytes().first().is_some_and(u8::is_ascii_alphanumeric)
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
            && !matches!(s, "constructor" | "prototype"),
        "Ungültige Kennung.",
    )?;
    Ok(s)
}

pub(crate) fn integer(v: &Value, max: i64) -> Result<i64> {
    v.as_i64()
        .filter(|n| (1..=max).contains(n))
        .ok_or_else(|| Error::bad(format!("Ganze Zahl von 1 bis {max} erwartet.")))
}

const MAX_COINS: usize = 1000;

pub(crate) fn expected_count(value: &Value) -> Result<Option<i64>> {
    match value {
        Value::Null => Ok(None),
        n => integer(n, MAX_COINS as i64).map(Some),
    }
}

fn number(v: &Value) -> Option<f64> {
    v.as_f64().filter(|n| n.abs() < 1e12)
}

pub(crate) fn text<'a>(
    obj: &'a Value,
    field: &str,
    fallback: &'a str,
    limit: usize,
    required: bool,
) -> Result<&'a str> {
    obj.get(field)
        .map_or(Some(fallback), Value::as_str)
        .filter(|s| s.chars().count() <= limit && !s.contains('\0'))
        .map(str::trim)
        .filter(|s| !required || !s.is_empty())
        .ok_or_else(|| Error::bad(format!("Ungültiges Feld „{field}“.")))
}

pub fn save_pic(
    db: &Connection,
    box_id: Option<&str>,
    batch: Option<&str>,
    side: &str,
    pic: &Picture,
) -> Result<()> {
    if db
        .prepare_cached("SELECT 1 FROM pictures WHERE digest=?")?
        .exists([&pic.digest])?
    {
        return Err(Error::new(409, "Dieses Foto ist bereits archiviert."));
    }
    db.execute(
        "INSERT INTO pictures(id,box,batch,side,width,height,digest,extension,provenance)
         VALUES(?,?,?,?,?,?,?,?,?)",
        params![
            pic.id,
            box_id,
            batch,
            side,
            pic.width,
            pic.height,
            pic.digest,
            pic.extension,
            pic.provenance
        ],
    )?;
    db.execute(
        "INSERT INTO files(id,avif) VALUES(?,?)",
        params![pic.id, pic.avif],
    )?;
    db.execute(
        "INSERT INTO previews(id,avif) VALUES(?,?)",
        params![pic.id, pic.preview],
    )?;
    if side == "einband" {
        db.execute(
            "UPDATE containers SET cover=? WHERE id=?",
            params![pic.id, box_id],
        )?;
    }
    Ok(())
}

pub fn new_batch(db: &Connection, info: &Value, pictures: &[(String, Picture)]) -> Result<String> {
    let box_id = info["album"].as_str().map(key).transpose()?;
    let mode = info["modus"].as_str().unwrap_or_default();
    check(
        matches!(mode, "umblättern" | "wenden" | "einseitig"),
        "Wendeart fehlt.",
    )?;
    let sheet = if info["blatt"].is_null() {
        None
    } else {
        Some(integer(&info["blatt"], 99_999)?)
    };
    check(
        box_id.is_some()
            || (info["album"].is_null()
                && sheet.is_none()
                && info["name"].is_null()
                && info["art"].is_null()),
        "Für einen Bereich bitte einen Behälter angeben.",
    )?;
    let expected = expected_count(&info["anzahl"])?;
    let note = text(info, "notiz", "", 2000, false)?;
    let count = |side: &str| pictures.iter().filter(|(s, _)| s == side).count();
    check(
        pictures
            .iter()
            .all(|(s, _)| matches!(s.as_str(), "vorn" | "hinten" | "detail")),
        "Unbekannte Bildseite.",
    )?;
    check(
        count("detail") <= 4 && count("vorn") <= 1 && count("hinten") <= 1,
        "Zu viele Bilder.",
    )?;
    check(
        (pictures.is_empty() && info.get("wiederaufnahme").is_some())
            || (count("vorn") == 1 && (count("hinten") == 1) == (mode != "einseitig")),
        "Bildseiten und Wendeart passen nicht zusammen.",
    )?;
    if let Some(album) = box_id {
        let name = text(info, "name", "", 120, true)?;
        let kind = info["art"].as_str().unwrap_or_default();
        if let Some((id, old_name, old_kind)) = db
            .query_row(
                "SELECT id,name,kind FROM containers WHERE id=?",
                [album],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                    ))
                },
            )
            .optional()?
        {
            if id != album || old_name != name || old_kind != kind {
                return Err(Error::new(
                    409,
                    "Diese Kennung gehört zu einem anderen Behälter. Vorhandenen Behälter wählen.",
                ));
            }
        } else {
            orte::save_box(db, None, &json!({"id":album,"name":name,"art":kind}))?;
        }
    }
    if let Some(target) = info.get("wiederaufnahme") {
        let uid = key(target.as_str().unwrap_or_default())?;
        let current = one_batch(db, uid)?;
        check(
            current["album"] == json!(box_id) && current["blatt"] == json!(sheet),
            "Serie gehört zu einem anderen Blatt.",
        )?;
        if pictures.is_empty() {
            check(
                current["modus"] == mode,
                "Wendeart ohne neue Fotos beibehalten.",
            )?;
        } else if let Some(area) = current["bereich"].as_str() {
            let now = orte::area(db, area)?;
            if now["album"] != current["album"] || now["blatt"] != current["blatt"] {
                return Err(Error::new(
                    409,
                    "Der Bereich wurde verschoben. Neue Fotos am heutigen Ort als neue Serie aufnehmen und bekannte Stücke zuordnen.",
                ));
            }
        }
        crate::draft::reopen_batch(
            db,
            uid,
            &info["version"],
            &info["anzahl"],
            (!pictures.is_empty()).then(|| {
                let side = |key| pictures.iter().find(|(s, _)| s == key).map(|(_, p)| &p.id);
                json!({"vorn":side("vorn"),"hinten":side("hinten"),"modus":mode})
            }),
        )?;
        if !pictures.is_empty() {
            // Die bereits katalogisierten Stücke verweisen weiter auf ihre Originalansichten.
            db.execute(
                "UPDATE pictures SET side='detail' WHERE batch=? AND side IN ('vorn','hinten')",
                [uid],
            )?;
            for (side, pic) in pictures {
                save_pic(db, box_id, Some(uid), side, pic)?;
            }
            if let Some(total) = expected {
                check(
                    occupied(db, uid)?.len() <= total as usize,
                    "Die Gesamtzahl unterschreitet die verbliebene Belegung.",
                )?;
            }
        }
        db.execute(
            "UPDATE batches SET mode=?,notes=? WHERE id=?",
            params![
                mode,
                if info.get("notiz").is_some() {
                    note
                } else {
                    current["notiz"].as_str().unwrap_or_default()
                },
                uid
            ],
        )?;
        return Ok(uid.to_owned());
    }
    let area = box_id
        .zip(sheet)
        .map(|(album, blatt)| orte::ensure_area(db, album, blatt))
        .transpose()?;
    let uid = Uuid::new_v4().simple().to_string();
    db.execute(
        "INSERT INTO batches(id,box,sheet,mode,notes,expected,area) VALUES(?,?,?,?,?,?,?)",
        params![uid, box_id, sheet, mode, note, expected, area],
    )?;
    for (side, pic) in pictures {
        save_pic(db, box_id, Some(&uid), side, pic)?;
    }
    Ok(uid)
}

// Die Abfragen legen die öffentlichen Felder explizit fest. Binärdaten und
// ursprüngliche Dateinamen gehören weder in den Index noch in die Serienliste.
pub(crate) fn json_rows(db: &Connection, sql: &str, args: impl Params) -> Result<Vec<Value>> {
    let mut statement = db.prepare(sql)?;
    let mut cursor = statement.query(args)?;
    let mut results = Vec::new();
    while let Some(row) = cursor.next()? {
        results.push(serde_json::from_str(&row.get::<_, String>(0)?)?);
    }
    Ok(results)
}

pub(crate) fn by_id(rows: Vec<Value>) -> Result<Value> {
    let mut obj = json!({});
    for row in rows {
        let id = row["id"]
            .as_str()
            .ok_or_else(|| Error::bad("Kennung fehlt."))?
            .to_owned();
        obj[id] = row;
    }
    Ok(obj)
}

const PHOTO_SELECT: &str = "SELECT json_object(
            'id',p.id, 'album',p.box, 'blatt',b.sheet, 'serie',p.batch, 'seite',p.side,
            'breite',p.width, 'hoehe',p.height,
            'url','/api/v1/fotos/' || p.id, 'vorschau','/api/v1/vorschau/' || p.id)
         FROM pictures p LEFT JOIN batches b ON b.id=p.batch";

pub(crate) fn photo_rows(
    db: &Connection,
    uid: Option<&str>,
    finished_only: bool,
) -> Result<Vec<Value>> {
    json_rows(
        db,
        &format!("{PHOTO_SELECT}
         WHERE (?1 IS NULL OR p.batch=?1)
           AND (NOT ?2 OR p.batch IS NULL OR b.finished IS NOT NULL
                OR EXISTS(SELECT 1 FROM containers c WHERE c.id=p.box AND c.cover=p.id)
                OR EXISTS(SELECT 1 FROM captures m WHERE m.batch=p.batch AND (m.front=p.id OR m.back=p.id)))
         ORDER BY p.side='detail',p.rowid"),
        params![uid, finished_only],
    )
}

const SERIES_COINS: &str = "FROM captures c JOIN pictures p ON p.id=c.front
         JOIN coins m ON m.num=c.num JOIN batches b ON b.id=c.batch";
const COUNTED: &str = "(p.side='vorn' OR m.area=b.area OR (b.area IS NULL AND m.box=b.box))";

pub fn batches(db: &Connection, uid: Option<&str>) -> Result<Value> {
    let mut rows = json_rows(
        db,
        "SELECT json_object(
            'id',b.id, 'album',b.box, 'name',c.name, 'art',c.kind, 'blatt',b.sheet, 'modus',b.mode,
            'notiz',b.notes, 'anzahl',b.expected, 'erstellt',b.created,
            'bereich',b.area,
            'status',CASE WHEN b.finished IS NULL THEN 'offen' ELSE 'erfasst' END)
         FROM batches b LEFT JOIN containers c ON b.box=c.id
         WHERE ?1 IS NULL OR b.id=?1
         ORDER BY (b.finished IS NULL) DESC, b.rowid DESC",
        [uid],
    )?;
    let mut photos = HashMap::<String, Vec<Value>>::new();
    for photo in photo_rows(db, uid, false)? {
        if let Some(id) = photo["serie"].as_str() {
            photos.entry(id.to_owned()).or_default().push(photo);
        }
    }
    let mut receipts = HashMap::<String, Vec<Value>>::new();
    for receipt in orte::receipt_rows(db, uid, None)? {
        receipts
            .entry(receipt["serie"].as_str().unwrap_or_default().to_owned())
            .or_default()
            .push(receipt);
    }
    // Eine gebündelte Zählung für den ganzen Eingang. Beim Einzelabruf
    // direkt über den Serienindex nur deren Aufnahmezeilen lesen.
    let filter = if uid.is_some() { "WHERE c.batch=?" } else { "" };
    let mut counts = db
        .prepare(&format!(
            "SELECT c.batch, count(DISTINCT m.num) FILTER (WHERE {COUNTED})
        {SERIES_COINS} {filter} GROUP BY c.batch"
        ))?
        .query_map(rusqlite::params_from_iter(uid), |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))
        })?
        .collect::<rusqlite::Result<HashMap<_, _>>>()?;
    for row in &mut rows {
        let id = row["id"].as_str().unwrap_or_default();
        let count = counts.remove(id);
        let belege = receipts.remove(id).unwrap_or_default();
        row["fotos"] = Value::Array(photos.remove(id).unwrap_or_default());
        let side = |name| {
            row["fotos"]
                .as_array()
                .and_then(|list| list.iter().find(|p| p["seite"] == name).map(|p| &p["id"]))
        };
        row["fotosatz"] = json!({"vorn":side("vorn"),"hinten":side("hinten"),"modus":row["modus"]});
        row["nachtrag"] = json!(count.is_some() || !belege.is_empty());
        row["bestand"] = json!(count.unwrap_or_default());
        row["belege"] = Value::Array(belege);
    }
    Ok(Value::Array(rows))
}

pub fn boxes(db: &Connection) -> Result<Value> {
    by_id(box_rows(db, None)?)
}

pub(crate) fn box_rows(db: &Connection, id: Option<&str>) -> Result<Vec<Value>> {
    json_rows(db,
        "SELECT json_object(
            'id',c.id, 'name',c.name, 'art',c.kind, 'land',c.country, 'stand',c.updated, 'einband',c.cover,'version',c.version)
         FROM containers c
         WHERE ?1 IS NULL OR c.id COLLATE BINARY=?1 ORDER BY c.id",
        [id],
    )
}

pub fn one_batch(db: &Connection, uid: &str) -> Result<Value> {
    batches(db, Some(uid))?
        .as_array_mut()
        .and_then(Vec::pop)
        .ok_or_else(|| Error::new(404, "Serie nicht gefunden."))
}

pub fn change_count(db: &Connection, uid: &str, patch: &Value) -> Result<Value> {
    check(
        patch.as_object().is_some_and(|fields| {
            fields.len() == 2 && fields.contains_key("anzahl") && fields.contains_key("bisher")
        }),
        "Nur die Felder „anzahl“ und „bisher“ werden erwartet.",
    )?;
    let expected = expected_count(&patch["anzahl"])?;
    let previous = expected_count(&patch["bisher"])?;
    // IS vergleicht auch zwei nicht gesetzte Kontrollzahlen als gleich.
    let changed = db.execute(
        "UPDATE batches SET expected=? WHERE id=? AND finished IS NULL AND expected IS ?",
        params![expected, uid, previous],
    )?;
    let series = one_batch(db, uid)?;
    if changed == 0 {
        return Err(Error::new(
            409,
            if series["status"] == "offen" {
                "Die Kontrollzahl wurde inzwischen geändert. Bitte neu laden."
            } else {
                "Diese Serie wurde bereits erfasst."
            },
        ));
    }
    if expected != previous {
        db.execute(
            "UPDATE drafts SET version=version+1, preview=NULL WHERE batch=?",
            [uid],
        )?;
    }
    Ok(series)
}

pub(crate) fn coins(db: &Connection, num: Option<i64>) -> Result<Vec<Value>> {
    coin_rows(db, num, true)
}

// Nur die Detailansicht, der Export und die Blattansicht benötigen die
// komplette Bildhistorie. Die optionale SQL-Klausel ist statisch.
pub(crate) fn coin_rows(db: &Connection, num: Option<i64>, history: bool) -> Result<Vec<Value>> {
    selected_coins(
        db,
        "m.num BETWEEN ? AND ?",
        [num.unwrap_or(1), num.unwrap_or(i64::MAX)],
        history,
    )
}

fn selected_coins(
    db: &Connection,
    condition: &'static str,
    args: impl Params,
    history: bool,
) -> Result<Vec<Value>> {
    let captures = if history {
        "'$.aufnahmen',json((SELECT json_group_array(json_object(
                'serie',c.batch,'album',b.box,'blatt',b.sheet,'reihe',c.row_no,'fach',c.pocket,'lage',c.position,
                'fotoVorn',c.front,'fotoHinten',c.back,'vorn',json(c.front_region),'hinten',json(c.back_region)
                ) ORDER BY c.rowid) FROM captures c JOIN batches b ON c.batch=b.id WHERE c.num=m.num)),"
    } else {
        ""
    };
    json_rows(
        db,
        &format!("SELECT json_patch(json_set(json_insert(m.details, '$.oenbMin',null,'$.oenbMax',null,'$.sammlerMin',null,'$.sammlerMax',null,'$.materialMin',null,'$.materialMax',null,'$.vergleichQuelle','','$.vergleichStand','','$.vergleichSerie',''), '$.erstSerie',(SELECT batch FROM captures WHERE num=m.num ORDER BY rowid LIMIT 1), '$.id',printf('M%04d',m.num),
            '$.album',coalesce(m.box,a.box), '$.blatt',a.sheet, '$.bereich',m.area, '$.reihe',m.row_no, '$.fach',m.pocket,
            {captures}
            '$.lage',m.position, '$.typ',m.type_id, '$.fotoVorn',m.front,
            '$.fotoHinten',m.back, '$.version',m.version),
            json_object('neueFotos',nullif((SELECT count(*) FROM supplements s
                WHERE s.num=m.num AND s.pending=1),0),
              'fotoAuftraege',json(nullif((SELECT json_group_array(DISTINCT j.value)
                FROM supplements s, json_each(s.topics) j
                WHERE s.num=m.num AND s.pending=1),'[]'))))
         FROM coins m LEFT JOIN areas a ON m.area=a.id
         WHERE {condition} ORDER BY m.num"),
        args,
    )
}

pub fn page_coins(db: &Connection, numbers: &[i64]) -> Result<Vec<Value>> {
    selected_coins(
        db,
        "m.num IN (SELECT value FROM json_each(?))",
        [serde_json::to_string(numbers)?],
        true,
    )
}

pub fn report_data(db: &Connection, history: bool) -> Result<Value> {
    let mut out = json!({});
    out["alben"] = boxes(db)?;
    out["bereiche"] = orte::areas(db)?;
    out["muenzen"] = Value::Array(coin_rows(db, None, history)?);
    out["ausgaben"] = issues(db)?;
    Ok(out)
}

pub fn collection(db: &Connection) -> Result<Value> {
    let mut out = report_data(db, true)?;
    out["zusatzfotos"] = crate::zusatzfotos::histories(db)?;
    out["fotos"] = by_id(photo_rows(db, None, true)?)?;
    Ok(out)
}

pub fn catalog_index(db: &Connection) -> Result<Value> {
    let mut out = report_data(db, false)?;
    if let Some(coins) = out["muenzen"].as_array_mut() {
        crate::thumbnails::annotate(db, coins)?;
    }
    out["fotos"] = by_id(photo_rows(db, None, true)?)?;
    Ok(out)
}

pub enum Scope {
    Photo,
    Box,
    Area,
}

pub fn scoped_view(db: &Connection, id: &str, scope: Scope) -> Result<Value> {
    let mut out = json!({"alben":{}, "bereiche":{}, "fotos":{}, "ausgaben":{}});
    let coins = match scope {
        Scope::Photo => {
            let photos = json_rows(db, &format!("{PHOTO_SELECT} WHERE p.id=?"), [id])?;
            if photos.is_empty() {
                return Err(Error::new(404, "Dieses Foto gibt es nicht."));
            }
            out["fotos"] = by_id(photos)?;
            selected_coins(
                db,
                "m.num IN (SELECT num FROM captures WHERE front=?1 OR back=?1
                    UNION SELECT num FROM supplements WHERE id=?1 OR back=?1)",
                [id],
                true,
            )?
        }
        Scope::Box | Scope::Area => {
            out["alben"] = boxes(db)?;
            out["bereiche"] = orte::areas(db)?;
            if matches!(scope, Scope::Box) {
                let album = orte::box_info(db, id)?;
                out["fotos"] = by_id(json_rows(
                    db,
                    &format!(
                        "{PHOTO_SELECT}
                    WHERE p.box=? AND p.side IN ('einband','detail')
                      AND (b.finished IS NOT NULL OR p.batch IS NULL OR p.id=?)
                    ORDER BY p.side='detail',p.rowid"
                    ),
                    params![id, album["einband"].as_str()],
                )?)?;
                selected_coins(db, "coalesce(m.box,a.box)=?", [id], false)?
            } else {
                orte::area(db, id)?;
                selected_coins(db, "m.area=?", [id], false)?
            }
        }
    };
    for coin in &coins {
        let kind = coin["typ"]
            .as_str()
            .ok_or_else(|| Error::bad("Typ fehlt."))?;
        if out["ausgaben"].get(kind).is_none() {
            out["ausgaben"][kind] = issue(db, kind)?;
        }
    }
    out["muenzen"] = Value::Array(coins);
    Ok(out)
}

pub fn coin_view(db: &Connection, id: &str) -> Result<Value> {
    let num = coin_number(id)?;
    let coin = orte::coin(db, id)?;
    if coin["id"] != id {
        return Err(Error::new(404, "Münze fehlt."));
    }
    let mut out = json!({"alben":{}, "bereiche":{}, "ausgaben":{}});
    if let Some(album) = coin["album"].as_str() {
        out["alben"][album] = orte::box_info(db, album)?;
    }
    if let Some(area) = coin["bereich"].as_str() {
        out["bereiche"][area] = orte::area(db, area)?;
    }
    let kind = coin["typ"]
        .as_str()
        .ok_or_else(|| Error::bad("Typ fehlt."))?;
    out["ausgaben"][kind] = issue(db, kind)?;
    out["fotos"] = by_id(json_rows(db, &format!("{PHOTO_SELECT}
        WHERE p.id IN (SELECT front FROM captures WHERE num=?1 UNION SELECT back FROM captures WHERE num=?1
        UNION SELECT front FROM coins WHERE num=?1 UNION SELECT back FROM coins WHERE num=?1
        UNION SELECT id FROM supplements WHERE num=?1 UNION SELECT back FROM supplements WHERE num=?1)"), [num])?)?;
    out["muenzen"] = Value::Array(vec![coin]);
    Ok(out)
}

pub(crate) fn issue(db: &Connection, id: &str) -> Result<Value> {
    let details: String = db
        .prepare_cached("SELECT details FROM types WHERE id=?")?
        .query_one([id], |r| r.get(0))?;
    Ok(serde_json::from_str(&details)?)
}

pub fn issues(db: &Connection) -> Result<Value> {
    let mut types = db.prepare("SELECT id,details FROM types")?;
    let mut rows = types.query([])?;
    let mut out = json!({});
    while let Some(row) = rows.next()? {
        let id: String = row.get(0)?;
        out[id] = serde_json::from_str(&row.get::<_, String>(1)?)?;
    }
    Ok(out)
}

pub(crate) fn validate_details(d: &mut Value) -> Result<()> {
    check(
        matches!(
            d["einschaetzung"].as_str(),
            Some("Keine Besonderheit" | "Interessant" | "Potenziell wertvoll" | "Offen")
        ),
        "Unbekannte Einschätzung.",
    )?;
    match d["jahrStatus"].as_str() {
        Some("offen") => check(d["jahr"].is_null(), "Ein offenes Jahr muss leer bleiben.")?,
        Some("vermutet" | "abgelesen") => {
            integer(&d["jahr"], 3000)?;
        }
        _ => return Err(Error::bad("Ungültiger Jahrstatus.")),
    }
    for field in [
        "erhaltung",
        "beobachtung",
        "pruefen",
        "praegequalitaet",
        "praegestaette",
        "frage",
        "wertQuelle",
        "wertStand",
        "land",
        "paarung",
    ] {
        let required = matches!(field, "erhaltung" | "praegequalitaet" | "paarung");
        d[field] = Value::from(text(d, field, "", 2000, required)?);
    }
    check(
        d["ausgewaehlt"].is_boolean() && d["typSicher"].is_boolean(),
        "Ungültige Auswahl.",
    )?;
    let mut vorhanden = false;
    for (von, bis) in [
        ("oenbMin", "oenbMax"),
        ("sammlerMin", "sammlerMax"),
        ("materialMin", "materialMax"),
    ] {
        if !d[von].is_null() || !d[bis].is_null() {
            check(
                matches!((number(&d[von]),number(&d[bis])),(Some(a),Some(b)) if a>=0.0 && b>=a),
                "Beide Vergleichswerte in aufsteigender Reihenfolge angeben.",
            )?;
            vorhanden = true;
        }
    }
    for k in ["vergleichQuelle", "vergleichStand", "vergleichSerie"] {
        d[k] = Value::from(text(d, k, "", 2000, vorhanden && k != "vergleichSerie")?);
    }
    if let Some(date) = d["vergleichStand"].as_str().filter(|s| !s.is_empty()) {
        check(
            date.len() == 10
                && !date.starts_with("0000")
                && date.parse::<Date>().is_ok_and(|v| v.to_string() == date),
            "Ungültiger Vergleichsstand.",
        )?;
    }
    let (lo, hi) = (&d["wertMin"], &d["wertMax"]);
    if !lo.is_null() || !hi.is_null() {
        check(
            matches!((number(lo), number(hi)), (Some(a), Some(b)) if 0.0 <= a && a <= b),
            "Bitte beide Grenzen der Preisspanne in aufsteigender Reihenfolge angeben.",
        )?;
        check(
            d["wertQuelle"] != "" && d["wertStand"] != "",
            "Quelle und Stand des Werts fehlen.",
        )?;
    }
    if let Some(date) = d["wertStand"].as_str().filter(|s| !s.is_empty()) {
        check(
            date.len() == 10
                && !date.starts_with("0000")
                && date
                    .parse::<Date>()
                    .is_ok_and(|parsed| parsed.to_string() == date),
            "Ungültiges Datum.",
        )?;
    }
    Ok(())
}

pub fn coin_number(ident: &str) -> Result<i64> {
    let n: i64 = ident
        .strip_prefix('M')
        .filter(|s| (4..=12).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_digit()))
        .and_then(|s| s.parse().ok())
        .ok_or_else(|| Error::new(404, "Nummer ungültig."))?;
    if n <= 0 || ident != format!("M{n:04}") {
        return Err(Error::new(404, "Nummer ungültig."));
    }
    Ok(n)
}

pub fn change(db: &Connection, ident: &str, patch: &Value) -> Result<Value> {
    apply_change(db, ident, patch, None)
}

/// Eine Fotoprüfung kann zusätzlich offene Fragen erledigen. Sie erhält
/// mit den freigegebenen Korrekturen zusammen genau eine Stückversion.
pub(crate) fn apply_change(
    db: &Connection,
    ident: &str,
    patch: &Value,
    previous_photos: Option<&Value>,
) -> Result<Value> {
    let n = coin_number(ident)?;
    let fields = patch
        .as_object()
        .filter(|m| {
            (m.len() > 1 || previous_photos.is_some())
                && m.contains_key("version")
                && m.keys()
                    .all(|k| k == "version" || k == "typ" || EDITABLE.contains(&k.as_str()))
        })
        .ok_or_else(|| Error::bad("Ungültige Änderung."))?;
    let (old, version, original_type): (String, i64, String) = db
        .query_row(
            "SELECT details, version, type_id FROM coins WHERE num=?",
            [n],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?
        .ok_or_else(|| Error::new(404, "Münze fehlt."))?;
    if patch["version"].as_i64() != Some(version) {
        return Err(Error::new(
            409,
            "Zwischenzeitlich geändert. Bitte neu laden.",
        ));
    }
    let mut previous: Value = serde_json::from_str(&old)?;
    let new_type = if let Some(value) = fields.get("typ") {
        let code = key(value.as_str().unwrap_or_default())?;
        check(
            db.prepare("SELECT 1 FROM types WHERE id=?")?
                .exists([code])?,
            "Unbekannter Münztyp.",
        )?;
        code
    } else {
        &original_type
    };
    let mut details = previous.clone();
    // Die Bestimmung bezieht sich auf den bisherigen Typ. Eine neue
    // Bestätigung muss sich ausdrücklich auf den gewählten Typ beziehen.
    if new_type != original_type && !fields.contains_key("typSicher") {
        details["typSicher"] = false.into();
    }
    for (field, value) in fields {
        if field != "version" && field != "typ" {
            details[field] = value.clone();
        }
    }
    validate_details(&mut details)?;
    // Bestehende Datensätze können mit einer anderen JSON-Sortierung gespeichert sein.
    if details != previous || new_type != original_type || previous_photos.is_some() {
        previous["typ"] = json!(original_type);
        if let Some(photos) = previous_photos {
            previous["zusatzfotos"] = photos.clone();
        }
        db.execute(
            "INSERT INTO changes(num,version,previous) VALUES(?,?,?)",
            params![n, version, serde_json::to_string(&previous)?],
        )?;
        db.execute(
            "UPDATE coins SET details=?,type_id=?,version=version+1 WHERE num=?",
            params![serde_json::to_string(&details)?, new_type, n],
        )?;
        db.execute(
            "UPDATE containers SET updated=date('now') WHERE id=(
             SELECT coalesce(c.box,a.box) FROM coins c LEFT JOIN areas a ON c.area=a.id WHERE c.num=?)",
            [n],
        )?;
    }
    coins(db, Some(n))?
        .pop()
        .ok_or_else(|| Error::new(404, "Münze fehlt."))
}

pub(crate) fn validate_region(region: &Value, photo: &Value) -> Result<()> {
    let invalid = || Error::bad("Je Bild werden [x, y, Durchmesser, Drehwinkel] benötigt.");
    let Some([x, y, d, a]) = region.as_array().map(Vec::as_slice) else {
        return Err(invalid());
    };
    let [Some(x), Some(y), Some(d), Some(a)] = [x, y, d, a].map(number) else {
        return Err(invalid());
    };
    let width = photo["breite"].as_f64().unwrap_or_default();
    let height = photo["hoehe"].as_f64().unwrap_or_default();
    check(
        (0.0..width).contains(&x)
            && (0.0..height).contains(&y)
            && (1.0..=2.0 * width.max(height)).contains(&d)
            && a.abs() <= 360.0,
        "Ausschnitt außerhalb des Bildes.",
    )
}

fn type_details(raw: &Value) -> Result<Value> {
    static COST: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^\d{1,10}([,.]\d{1,2})?$").expect("Richtwertmuster"));
    static YEAR: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^\d+$").expect("Jahrmuster"));
    let fields = raw
        .as_object()
        .ok_or_else(|| Error::bad("Ungültige Ausgabe."))?;
    let mut details = json!({});
    for k in [
        "name",
        "motiv",
        "material",
        "masse",
        "durchmesser",
        "rand",
        "grund",
    ] {
        details[k] = Value::from(text(raw, k, "", 2000, k == "name")?);
    }
    let series = text(raw, "praegeserie", "", 200, false)?;
    if !series.is_empty() {
        details["praegeserie"] = series.into();
    }
    if !raw["katalog"].is_null() {
        integer(&raw["katalog"], 10_000_000_000)?;
    }
    check(
        raw["wert"].is_null() || number(&raw["wert"]).is_some(),
        "Nennwert ungültig.",
    )?;
    details["katalog"] = raw["katalog"].clone();
    details["wert"] = raw["wert"].clone();
    let prices = raw.get("vergleich").cloned().unwrap_or_else(|| json!({}));
    check(
        prices.as_object().is_some_and(|m| {
            m.iter().all(|(year, price)| {
                YEAR.is_match(year) && price.as_str().is_some_and(|s| COST.is_match(s))
            })
        }),
        "Ungültiger Richtwert.",
    )?;
    details["vergleich"] = prices;
    check(
        fields
            .keys()
            .all(|k| k == "praegeserie" || details.get(k).is_some()),
        "Unbekanntes Feld der Ausgabe.",
    )?;
    Ok(details)
}

pub fn add_types(db: &Connection, definitions: &Value) -> Result<()> {
    let defs = definitions
        .as_object()
        .ok_or_else(|| Error::bad("Ausgaben fehlen."))?;
    let mut lookup = db.prepare("SELECT details FROM types WHERE id=?")?;
    let mut insert = db.prepare("INSERT INTO types(id,details) VALUES(?,?)")?;
    for (code, raw) in defs {
        key(code)?;
        let details = type_details(raw)?;
        let existing: Option<String> = lookup.query_row([code], |r| r.get(0)).optional()?;
        if let Some(old) = existing {
            if serde_json::from_str::<Value>(&old)? != details {
                return Err(Error::new(
                    409,
                    "Bereits vergebene Typkennung mit abweichenden Angaben.",
                ));
            }
        } else {
            insert.execute(params![code, serde_json::to_string(&details)?])?;
        }
    }
    Ok(())
}

fn coin_details(item: &Value, front: &Value, back: Option<&Value>) -> Result<Value> {
    validate_region(&item["vorn"], front)?;
    if let Some(photo) = back {
        validate_region(&item["hinten"], photo)?;
    } else {
        check(item["hinten"].is_null(), "Kein Rückseitenfoto verfügbar.")?;
    }
    let mut details = json!({
        "jahr": null, "jahrStatus": "offen", "typSicher": false, "land": "",
        "praegestaette": "", "praegequalitaet": "offen", "erhaltung": "Nicht beurteilbar",
        "beobachtung": "", "pruefen": "", "einschaetzung": "Offen", "ausgewaehlt": false,
        "frage": "", "wertMin": null, "wertMax": null, "wertQuelle": "", "wertStand": "",
        "paarung": if back.is_some() { "nach Lage vermutet" } else { "Gegenansicht fehlt" },
        "vorn": item["vorn"], "hinten": item["hinten"],
    });
    for &field in EDITABLE {
        if let Some(value) = item.get(field) {
            details[field] = value.clone();
        }
    }
    validate_details(&mut details)?;
    Ok(details)
}

fn legacy_id(id: &Value) -> Result<i64> {
    id.as_str()
        .and_then(|s| s.strip_prefix('M'))
        .filter(|s| s.bytes().all(|b| b.is_ascii_digit()))
        .and_then(|s| s.parse().ok())
        .filter(|n| (1..=10_000_000_000_i64).contains(n))
        .ok_or_else(|| Error::bad("Ungültige Bestandsnummer."))
}

/// Die Kontrollzahl umfasst die Stücke des aktiven Bildes sowie frühere
/// Stücke, die noch am Aufnahmeort liegen. Die Plätze sind die heutigen.
pub fn occupied(db: &Connection, uid: &str) -> Result<Vec<Value>> {
    json_rows(
        db,
        &format!("SELECT json_object('id',printf('M%04d',m.num),'reihe',m.row_no,'fach',m.pocket,'lage',m.position)
         {SERIES_COINS} WHERE c.batch=? AND {COUNTED}
         GROUP BY m.num ORDER BY m.row_no,m.pocket,m.num"),
        [uid],
    )
}

/// Nur Markierungen auf dem aktuellen Vorderseitenfoto belegen Bildplätze.
pub fn photo_occupants(db: &Connection, uid: &str) -> Result<Vec<Value>> {
    json_rows(
        db,
        "SELECT json_object('id',printf('M%04d',c.num),'reihe',c.row_no,'fach',c.pocket,'lage',c.position)
         FROM captures c JOIN pictures p ON p.id=c.front
         WHERE c.batch=? AND p.side='vorn' ORDER BY c.row_no,c.pocket,c.num",
        [uid],
    )
}

/// Auch lose und inzwischen umgelagerte Stücke zur Identifikation anbieten.
/// Dieser Abgleich allein erhöht die Kontrollzahl nicht.
pub fn matching_coins(db: &Connection, uid: &str) -> Result<Vec<Value>> {
    json_rows(
        db,
        "SELECT json_object('id',printf('M%04d',m.num),'version',m.version,
             'album',coalesce(m.box,a.box),'blatt',a.sheet,'bereich',m.area,
             'reihe',m.row_no,'fach',m.pocket,'lage',m.position)
         FROM coins m LEFT JOIN areas a ON a.id=m.area
         WHERE m.num IN (SELECT num FROM captures WHERE batch=?) ORDER BY m.num",
        [uid],
    )
}

fn image_slot(item: &Value) -> Result<(Option<i64>, Option<i64>, Option<&str>)> {
    if item["reihe"].is_null() && item["fach"].is_null() && item["lage"].is_null() {
        return Ok((None, None, None));
    }
    Ok((
        Some(integer(&item["reihe"], 99999)?),
        Some(integer(&item["fach"], 99999)?),
        Some(text(item, "lage", "einzeln", 120, true)?),
    ))
}

fn default_target(batch: &Value, item: &Value) -> Result<Value> {
    let mut target = orte::place(batch);
    if !target.is_null() {
        let (row, pocket, pos) = image_slot(item)?;
        if row.is_some() {
            target["reihe"] = json!(row);
            target["fach"] = json!(pocket);
            target["lage"] = json!(pos);
        }
    }
    Ok(target)
}

/// Auch verschiedene Fachnummern rechtfertigen keine identischen Bildmittelpunkte.
/// Auch bereits gebuchte Ausschnitte bei Nachträgen berücksichtigen.
fn check_centers(db: &Connection, front: &str, entries: &[Value]) -> Result<()> {
    let existing = json_rows(
        db,
        "SELECT json_object('vorn',json(front_region),'hinten',json(back_region))
        FROM captures WHERE front=?",
        [front],
    )?;
    for side in ["vorn", "hinten"] {
        let mut seen = HashSet::new();
        for (i, item) in existing.iter().chain(entries).enumerate() {
            let region = &item[side];
            let (Some(x), Some(y)) = (region[0].as_f64(), region[1].as_f64()) else {
                continue;
            };
            let center = ((x + 0.).to_bits(), (y + 0.).to_bits());
            check(
                seen.insert(center) || i < existing.len(),
                "Dieser Bildmittelpunkt ist bereits zugeordnet.",
            )?;
        }
    }
    Ok(())
}

pub fn add_coins(db: &Connection, uid: &str, items: &Value, initial: bool) -> Result<Value> {
    let batch = one_batch(db, uid)?;
    if batch["status"] != "offen" {
        return Err(Error::new(409, "Diese Serie wurde bereits erfasst."));
    }
    let entries = items
        .as_array()
        .filter(|v| v.len() <= MAX_COINS)
        .ok_or_else(|| Error::bad("Höchstens 1.000 Münzen je Serie."))?;
    let photos = batch["fotos"]
        .as_array()
        .ok_or_else(|| Error::bad("Serienfotos fehlen."))?;
    let front = photos
        .iter()
        .find(|p| p["seite"] == "vorn")
        .ok_or_else(|| Error::bad("Vorderseite fehlt."))?;
    let back = photos.iter().find(|p| p["seite"] == "hinten");
    let front_id = front["id"].as_str().unwrap();
    let back_id = back.and_then(|p| p["id"].as_str());
    if !initial {
        check_centers(db, front_id, entries)?;
    }
    let mut known = HashSet::new();
    for item in entries {
        if let Some(id) = item.get("bestand") {
            let id = id.as_str().ok_or_else(|| {
                Error::bad("Ungeklärte Zuordnung. Bestand oder neues Stück wählen.")
            })?;
            check(
                !initial && known.insert(id),
                "Mehrfache Zuordnung derselben Münze.",
            )?;
        }
    }
    let mut existing = occupied(db, uid)?;
    existing.retain(|coin| !known.contains(coin["id"].as_str().unwrap_or_default()));
    let total = existing.len() + entries.len();
    check(
        (1..=MAX_COINS).contains(&total),
        "Eine Serie benötigt 1 bis 1.000 Münzen.",
    )?;
    check(
        batch["anzahl"].is_null() || batch["anzahl"] == total,
        "Anzahl und Kontrollzählung stimmen nicht überein.",
    )?;

    let mut places = std::collections::BTreeMap::<(i64, i64), HashSet<String>>::new();
    let marked = photo_occupants(db, uid)?;
    for item in marked.iter().chain(entries) {
        if let (Some(row), Some(pocket), Some(pos)) = image_slot(item)? {
            let seats = places.entry((row, pocket)).or_default();
            let pos = pos.to_lowercase().to_uppercase();
            check(
                (seats.is_empty() || (pos != "EINZELN" && !seats.contains("EINZELN")))
                    && seats.insert(pos),
                "Mehrere Münzen auf demselben Bildplatz. Lage im Fach angeben.",
            )?;
        }
    }
    let mut assigned = Vec::new();
    let mut numbers = Vec::new();
    let mut targets = Vec::new();
    let mut destinations = HashMap::new();
    for item in entries {
        let obj = item
            .as_object()
            .ok_or_else(|| Error::bad("Eintrag fehlt."))?;
        let (row, pocket, pos) = image_slot(item)?;
        let details = coin_details(item, front, back)?;
        let (num, target) = if let Some(id) = item["bestand"].as_str() {
            check(
                obj.keys().all(|k| {
                    matches!(
                        k.as_str(),
                        "bestand"
                            | "version"
                            | "reihe"
                            | "fach"
                            | "lage"
                            | "vorn"
                            | "hinten"
                            | "ort"
                    )
                }),
                "Bei bekannten Stücken nur Bildlage, Version und Ziel angeben.",
            )?;
            let old = orte::coin(db, id)?;
            if old["version"] != item["version"] {
                return Err(Error::new(
                    409,
                    "Bestandsstück zwischenzeitlich geändert. Neu abgleichen.",
                ));
            }
            let n = coin_number(id)?;
            let previous = orte::place(&old);
            let target = item
                .get("ort")
                .map(|v| orte::target(db, v))
                .transpose()?
                .unwrap_or_else(|| previous.clone());
            db.execute("INSERT INTO changes(num,version,previous) VALUES(?,?,?)",
                params![n,old["version"].as_i64(),json!({"ort":previous,"fotoVorn":old["fotoVorn"],"fotoHinten":old["fotoHinten"]}).to_string()])?;
            db.execute("UPDATE coins SET version=version+1,box=NULL,area=NULL,row_no=NULL,pocket=NULL,position=NULL WHERE num=?",[n])?;
            (n, target)
        } else {
            check(
                obj.keys().all(|k| {
                    let name = k.as_str();
                    EDITABLE.contains(&name)
                        || FIXED.contains(&name)
                        || (initial && LEGACY.contains(&name))
                        || (!initial && name == "ort")
                }),
                "Unbekanntes Münzfeld oder vorgegebene Inventarnummer.",
            )?;
            let code = key(item["typ"].as_str().unwrap_or_default())?;
            check(
                db.prepare_cached("SELECT 1 FROM types WHERE id=?")?
                    .exists([code])?,
                "Unbekannter Münztyp.",
            )?;
            let num = initial.then(|| legacy_id(&item["id"])).transpose()?;
            let target = match item.get("ort") {
                Some(raw) => orte::target(db, raw)?,
                None => default_target(&batch, item)?,
            };
            let n = db.query_one(
                "INSERT INTO coins(num,batch,type_id,front,back,details)
                VALUES(?,?,?,?,?,?) RETURNING num",
                params![num, uid, code, front_id, back_id, details.to_string()],
                |r| r.get::<_, i64>(0),
            )?;
            numbers.push(format!("M{n:04}"));
            (n, target)
        };
        db.execute("INSERT INTO captures(num,batch,front,back,front_region,back_region,row_no,pocket,position)
            VALUES(?,?,?,?,?,?,?,?,?)",params![num,uid,front_id,back_id,item["vorn"].to_string(),item["hinten"].to_string(),row,pocket,pos])?;
        let mut assignment =
            json!({"id":format!("M{num:04}"),"neu":item.get("bestand").is_none(),"ort":target});
        if let Some(id) = target["bereich"].as_str() {
            if !destinations.contains_key(id) {
                let area = orte::area(db, id)?;
                destinations.insert(
                    id.to_owned(),
                    json!({"album":area["album"],"blatt":area["blatt"]}),
                );
            }
            assignment["aufnahmeziel"] = destinations[id].clone();
        }
        assigned.push(assignment);
        targets.push((num, target));
    }
    // Erst alle bisherigen Ziele freigeben, damit auch ein Platztausch
    // innerhalb desselben Auftrags atomar möglich ist.
    for (n, target) in targets {
        orte::assign(db, n, &target)?;
    }
    let receipt = hex::encode(Sha256::digest(serde_json::to_vec(&(uid, items))?));
    db.execute(
        "UPDATE batches SET finished=CURRENT_TIMESTAMP,receipt=? WHERE id=?",
        params![receipt, uid],
    )?;
    let places = places
        .into_iter()
        .map(|((r, f), seats)| json!({"reihe":r,"fach":f,"anzahl":seats.len()}))
        .collect::<Vec<_>>();
    let mut stats = json!({"anzahl":total,"plaetze":places,"neu":numbers.len(),"bekannt":known.len(),"nummern":numbers,"zuordnungen":assigned,"fotosatz":batch["fotosatz"]});
    if !existing.is_empty() {
        stats["vorhanden"] = json!(existing);
    }
    if initial {
        crate::draft::save_receipt(db, uid, None, None, &stats)?;
    }
    Ok(stats)
}

pub fn apply_batch(db: &Connection, uid: &str, data: &Value) -> Result<Value> {
    key(uid)?;
    check(
        data["serie"] == uid
            && data.as_object().is_some_and(|obj| {
                obj.keys()
                    .all(|k| matches!(k.as_str(), "serie" | "fotosatz" | "ausgaben" | "muenzen"))
            }),
        "Ergebnis passt nicht zur Serie.",
    )?;
    if let Some(types) = data.get("ausgaben") {
        add_types(db, types)?;
    }
    add_coins(db, uid, &data["muenzen"], false)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn photo(id: &str) -> Picture {
        Picture {
            id: id.into(),
            width: 256,
            height: 128,
            digest: id.into(),
            extension: "avif".into(),
            avif: vec![],
            preview: vec![],
            provenance: "test.png".into(),
        }
    }

    fn fixture() -> Result<(Connection, String, Value)> {
        let db = Connection::open_in_memory()?;
        db.execute_batch("PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF;")?;
        db.execute_batch(include_str!("schema.sql"))?;
        let info =
            json!({"album":"TEST","name":"Test","art":"Tablett","blatt":3,"modus":"einseitig"});
        let uid = new_batch(
            &db,
            &info,
            &[
                ("vorn".into(), photo("front")),
                ("detail".into(), photo("detail")),
            ],
        )?;
        save_pic(&db, Some("TEST"), None, "einband", &photo("cover"))?;
        let data = json!({
            "serie":uid, "ausgaben":{"T":{"name":"Probe","vergleich":{"2012":"0,30"}}},
            "muenzen":[{"typ":"T","reihe":2,"fach":4,"vorn":[24,80.5,31,-20]}]
        });
        Ok((db, uid, data))
    }

    #[test]
    fn optional_series_preserves_old_type_definitions() -> Result<()> {
        let (db, _, data) = fixture()?;
        add_types(&db, &data["ausgaben"])?;
        let mut types = data["ausgaben"].clone();
        types["T"]["praegeserie"] = json!(" ");
        add_types(&db, &types)?;
        assert!(issues(&db)?["T"].get("praegeserie").is_none());
        for invalid in [json!(123), json!("a".repeat(201))] {
            types["T"]["praegeserie"] = invalid;
            assert!(type_details(&types["T"]).is_err());
        }
        Ok(())
    }

    #[test]
    fn one_sided_import_matches_previous_catalogue_format() -> Result<()> {
        let (db, uid, data) = fixture()?;
        let before = collection(&db)?;
        assert_eq!(before["alben"]["TEST"]["einband"], "cover");
        assert_eq!(before["fotos"].as_object().unwrap().len(), 1);
        assert_eq!(batches(&db, None)?[0]["fotos"].as_array().unwrap().len(), 2);
        let counts = apply_batch(&db, &uid, &data)?;
        assert_eq!(counts["anzahl"], 1);
        assert_eq!(counts["plaetze"], json!([{"anzahl":1,"fach":4,"reihe":2}]));
        let area = one_batch(&db, &uid)?["bereich"].clone();
        let state = collection(&db)?;
        assert_eq!(
            state["fotos"]["front"]["vorschau"],
            "/api/v1/vorschau/front"
        );
        assert_eq!(state["fotos"]["detail"]["serie"], uid);
        assert!(state["fotos"]["front"].get("provenance").is_none());
        assert_eq!(state["ausgaben"]["T"]["vergleich"]["2012"], "0,30");
        let mut legacy = state["muenzen"].clone();
        for (k,v) in json!({"erstSerie":uid,"oenbMin":null,"oenbMax":null,"sammlerMin":null,"sammlerMax":null,
                "materialMin":null,"materialMax":null,"vergleichQuelle":"","vergleichStand":"","vergleichSerie":""}).as_object().unwrap(){
            assert_eq!(legacy[0].as_object_mut().unwrap().remove(k).as_ref(),Some(v));
        }
        // Vergleichswert des bisherigen SQLite-Katalogs für dieselbe synthetische Serie.
        assert_eq!(
            legacy,
            json!([{
                "album":"TEST","ausgewaehlt":false,"beobachtung":"","blatt":3,
                "bereich":area,"aufnahmen":[{"album":"TEST","blatt":3,"serie":uid,
                "reihe":2,"fach":4,"lage":"einzeln","fotoVorn":"front","fotoHinten":null,
                "vorn":[24,80.5,31,-20],"hinten":null}],
                "einschaetzung":"Offen","erhaltung":"Nicht beurteilbar","fach":4,
                "fotoHinten":null,"fotoVorn":"front","frage":"","hinten":null,"id":format!("M{:04}", 1),
                "jahr":null,"jahrStatus":"offen","lage":"einzeln","land":"",
                "paarung":"Gegenansicht fehlt","praegequalitaet":"offen","praegestaette":"",
                "pruefen":"","reihe":2,"typ":"T","typSicher":false,"version":1,
                "vorn":[24,80.5,31,-20],"wertMax":null,"wertMin":null,"wertQuelle":"","wertStand":""
            }])
        );
        assert_eq!(apply_batch(&db, &uid, &data).unwrap_err().status, 409);
        Ok(())
    }

    #[test]
    fn legacy_ids_survive_and_new_records_follow_highest_id() -> Result<()> {
        let (db, next_uid, data) = fixture()?;
        let info = json!({
            "album":"TEST", "name":"Test", "art":"Tablett", "blatt":1, "anzahl":2,
            "modus":"umblättern"
        });
        let old_uid = new_batch(
            &db,
            &info,
            &[
                ("vorn".into(), photo("first")),
                ("hinten".into(), photo("second")),
            ],
        )?;
        add_types(&db, &data["ausgaben"])?;
        let coins = json!([
            {"id":"M9072","typ":"T","reihe":1,"fach":1,"lage":"oben",
             "vorn":[40,20,8,90],"hinten":[216,20,8,0]},
            {"id":"M9003","typ":"T","reihe":1,"fach":1,"lage":"unten",
             "vorn":[40,80,8,-90],"hinten":[216,80,8,180]}
        ]);
        let stats = add_coins(&db, &old_uid, &coins, true)?;
        assert_eq!(stats["plaetze"], json!([{"reihe":1,"fach":1,"anzahl":2}]));
        apply_batch(&db, &next_uid, &data)?;
        let state = collection(&db)?;
        let saved = &state["muenzen"];
        assert_eq!(saved[0]["id"], "M9003");
        assert_eq!(saved[0]["hinten"], coins[1]["hinten"]);
        assert_eq!(saved[0]["fotoHinten"], "second");
        assert_eq!(saved[1]["id"], "M9072");
        assert_eq!(saved[2]["id"], "M9073");
        assert_eq!(
            add_types(&db, &json!({"T":{"name":"Neu"}}))
                .unwrap_err()
                .status,
            409
        );
        Ok(())
    }

    #[test]
    fn invalid_imports_leave_no_partial_records() -> Result<()> {
        let (mut db, uid, data) = fixture()?;
        let before = collection(&db)?;
        let first = &data["muenzen"][0];
        let mut upper = first.clone();
        upper["lage"] = json!("Oben");
        let mut duplicate = first.clone();
        duplicate["lage"] = json!(" oben ");
        for entries in [
            json!([upper, duplicate]),
            json!([first, upper]),
            json!([first, {"typ":"T","reihe":2,"fach":5,"vorn":[24,80.5,31,-20]}]),
            json!([{"id":"M9023","typ":"T","reihe":1,"fach":1,"vorn":[40,20,8,90]}]),
            json!([{"typ":"T","reihe":2,"fach":1,"vorn":[5,128,2,0]}]),
            json!([{"typ":"T","reihe":2,"fach":1,"vorn":[1,1,1,0],"hinten":[1,1,1,0]}]),
        ] {
            let tx = db.transaction()?;
            let payload = json!({"serie":uid,"ausgaben":data["ausgaben"],"muenzen":entries});
            assert_eq!(apply_batch(&tx, &uid, &payload).unwrap_err().status, 400);
            tx.rollback()?;
            assert_eq!(collection(&db)?, before);
        }
        Ok(())
    }

    #[test]
    fn changing_type_requires_fresh_certainty_but_keeps_valuation() -> Result<()> {
        let (db, uid, data) = fixture()?;
        apply_batch(&db, &uid, &data)?;
        add_types(&db, &json!({"X":{"name":"Korrektur"}}))?;
        let before = change(
            &db,
            "M0001",
            &json!({"version":1,"typSicher":true,"wertMin":1,"wertMax":3,
                    "wertQuelle":"Muster","wertStand":"2026-01-02"}),
        )?;
        let same = change(&db, "M0001", &json!({"version":2,"typ":"T"}))?;
        assert_eq!(before, same);
        let after = change(&db, "M0001", &json!({"version":2,"typ":"X"}))?;
        assert_eq!(after["typSicher"], false);
        for field in ["wertMin", "wertMax", "wertQuelle", "wertStand"] {
            assert_eq!(after[field], before[field]);
        }
        Ok(())
    }

    #[test]
    fn unknown_issue_fields_are_not_silently_discarded() -> Result<()> {
        let typo = json!({"name":"Muster","motif":"Stern"});
        assert_eq!(type_details(&typo).unwrap_err().status, 400);
        let valid = json!({"name":"Muster","motiv":"Stern","praegeserie":""});
        assert_eq!(type_details(&valid)?["motiv"], "Stern");
        Ok(())
    }

    #[test]
    fn correction_preserves_identity_and_records_previous_type() -> Result<()> {
        let (db, uid, data) = fixture()?;
        apply_batch(&db, &uid, &data)?;
        let before = collection(&db)?["muenzen"][0].clone();
        let id = before["id"].as_str().unwrap();
        assert_eq!(
            change(&db, id, &json!({"version":1,"typ":"X"}))
                .unwrap_err()
                .status,
            400
        );
        add_types(&db, &json!({"X":{"name":"Korrektur"}}))?;
        let updated = change(
            &db,
            id,
            &json!({"version":1,"typ":"X","typSicher":true,"paarung":"Geprüft"}),
        )?;
        assert_eq!(updated["typ"], "X");
        assert_eq!(updated["typSicher"], true);
        assert_eq!(updated["paarung"], "Geprüft");
        for field in ["id", "album", "blatt", "reihe", "fach", "fotoVorn", "vorn"] {
            assert_eq!(updated[field], before[field]);
        }
        let previous: String = db.query_one(
            "SELECT json_extract(previous,'$.typ') FROM changes",
            [],
            |r| r.get(0),
        )?;
        assert_eq!(previous, "T");
        Ok(())
    }

    #[test]
    fn only_effective_edits_increment_version_and_keep_history() -> Result<()> {
        let (db, uid, data) = fixture()?;
        apply_batch(&db, &uid, &data)?;
        for invalid in [
            json!({"version":1,"jahr":2001}),
            json!({"version":1,"jahrStatus":"abgelesen"}),
            json!({"version":1,"wertMin":1,"wertMax":2}),
            json!({"version":1,"wertStand":"2023-02-29"}),
            json!({"version":1,"fach":2}),
            json!({"version":1,"frage":true}),
            json!({"version":1,"oenbMin":0,"oenbMax":0}),
            json!({"version":1,"sammlerMin":1,"vergleichQuelle":"A","vergleichStand":"2026-01-02"}),
            json!({"version":1,"materialMin":2,"materialMax":1,"vergleichQuelle":"A","vergleichStand":"2026-01-02"}),
        ] {
            assert_eq!(
                change(&db, &format!("M{:04}", 1), &invalid)
                    .unwrap_err()
                    .status,
                400
            );
        }
        let edit = json!({"version":1,"frage":" Test? ","wertMin":0.25,"wertMax":2,
                          "oenbMin":0.001,"oenbMax":0.001,"sammlerMin":1,"sammlerMax":3,
                          "materialMin":0,"materialMax":0.01,"vergleichStand":"2024-02-29","vergleichQuelle":"B",
                          "wertQuelle":" Test ","wertStand":"2024-02-29"});
        let coin = change(&db, &format!("M{:04}", 1), &edit)?;
        assert_eq!(coin["version"], 2);
        assert_eq!(coin["wertQuelle"], "Test");
        assert_eq!(coin["oenbMin"], 0.001);
        assert_eq!(coin["sammlerMax"], 3);
        assert_eq!(coin["materialMin"], 0);
        assert_eq!(
            change(&db, &format!("M{:04}", 1), &edit)
                .unwrap_err()
                .status,
            409
        );
        assert_eq!(
            change(
                &db,
                &format!("M{:04}", 1),
                &json!({"version":2,"frage":"Test?"})
            )?,
            coin
        );
        let old: String = db.query_one("SELECT previous FROM changes", [], |r| r.get(0))?;
        assert_eq!(serde_json::from_str::<Value>(&old)?["frage"], "");
        Ok(())
    }
}
