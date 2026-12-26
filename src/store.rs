// SPDX-License-Identifier: AGPL-3.0-or-later
//! SQLite-Katalog. Die Aufrufer umschließen jeden Vorgang mit einer Transaktion.
//! Dadurch nutzen Vorschau und Übernahme denselben Prüf- und Schreibpfad.

use crate::photo::Picture;
use crate::{Error, Result, check};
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

fn integer(v: &Value, max: i64) -> Result<i64> {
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

fn text<'a>(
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
    box_id: &str,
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
    Ok(())
}

pub fn new_batch(db: &Connection, info: &Value, pictures: &[(String, Picture)]) -> Result<String> {
    let box_id = key(info["album"].as_str().unwrap_or_default())?;
    let name = text(info, "name", "", 120, true)?;
    let kind = info["art"].as_str().unwrap_or_default();
    let mode = info["modus"].as_str().unwrap_or_default();
    check(
        matches!(
            kind,
            "Album" | "Schachtel" | "Tablett" | "Etui" | "Sonstiges"
        ) && matches!(mode, "umblättern" | "wenden" | "einseitig"),
        "Behälter oder Wendeart fehlt.",
    )?;
    let sheet = integer(&info["blatt"], 99_999)?;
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
    let existing = db
        .query_row(
            "SELECT id,name,kind FROM containers WHERE id=?",
            [box_id],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                ))
            },
        )
        .optional()?;
    if let Some((id, old_name, old_kind)) = existing {
        // Die Datenbank vergleicht Kennungen ohne Beachtung der Großschreibung.
        if id != box_id || old_name != name || old_kind != kind {
            return Err(Error::new(
                409,
                "Diese Kennung gehört zu einem anderen Behälter. Vorhandenen Behälter wählen.",
            ));
        }
    } else {
        db.execute(
            "INSERT INTO containers(id,name,kind) VALUES(?,?,?)",
            [box_id, name, kind],
        )?;
    }
    if let Some(target) = info.get("wiederaufnahme") {
        let uid = key(target.as_str().unwrap_or_default())?;
        let current = one_batch(db, uid)?;
        check(
            current["album"] == box_id && current["blatt"] == sheet,
            "Serie gehört zu einem anderen Blatt.",
        )?;
        if pictures.is_empty() {
            check(
                current["modus"] == mode,
                "Wendeart ohne neue Fotos beibehalten.",
            )?;
        }
        crate::draft::reopen(db, uid, &info["version"], &info["anzahl"])?;
        if !pictures.is_empty() {
            // Die bereits katalogisierten Stücke verweisen weiter auf ihre Originalansichten.
            db.execute(
                "UPDATE pictures SET side='detail' WHERE batch=? AND side IN ('vorn','hinten')",
                [uid],
            )?;
            for (side, pic) in pictures {
                save_pic(db, box_id, Some(uid), side, pic)?;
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
    if db
        .prepare("SELECT 1 FROM batches WHERE box=? AND sheet=?")?
        .exists(params![box_id, sheet])?
    {
        return Err(Error::new(
            409,
            "Dieses Blatt ist schon angelegt. Bitte die vorhandene Serie verwenden.",
        ));
    }
    let uid = Uuid::new_v4().simple().to_string();
    db.execute(
        "INSERT INTO batches(id,box,sheet,mode,notes,expected) VALUES(?,?,?,?,?,?)",
        params![uid, box_id, sheet, mode, note, expected],
    )?;
    for (side, pic) in pictures {
        save_pic(db, box_id, Some(&uid), side, pic)?;
    }
    Ok(uid)
}

// Die Abfragen legen die öffentlichen Felder explizit fest. Binärdaten und
// ursprüngliche Dateinamen gehören weder in den Index noch in die Serienliste.
fn json_rows(db: &Connection, sql: &str, args: impl Params) -> Result<Vec<Value>> {
    let mut statement = db.prepare(sql)?;
    let mut cursor = statement.query(args)?;
    let mut results = Vec::new();
    while let Some(row) = cursor.next()? {
        results.push(serde_json::from_str(&row.get::<_, String>(0)?)?);
    }
    Ok(results)
}

fn by_id(rows: Vec<Value>) -> Result<Value> {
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

fn photo_rows(db: &Connection, uid: Option<&str>, finished_only: bool) -> Result<Vec<Value>> {
    json_rows(
        db,
        "SELECT json_object(
            'id',p.id, 'album',p.box, 'blatt',b.sheet, 'serie',p.batch, 'seite',p.side,
            'breite',p.width, 'hoehe',p.height,
            'url','/api/fotos/' || p.id, 'vorschau','/api/vorschau/' || p.id)
         FROM pictures p LEFT JOIN batches b ON b.id=p.batch
         WHERE (?1 IS NULL OR p.batch=?1)
           AND (NOT ?2 OR p.batch IS NULL OR b.finished IS NOT NULL
                OR EXISTS(SELECT 1 FROM coins m WHERE m.batch=p.batch AND (m.front=p.id OR m.back=p.id)))
         ORDER BY p.side='detail',p.rowid",
        params![uid, finished_only],
    )
}

pub fn batches(db: &Connection, uid: Option<&str>) -> Result<Value> {
    let mut rows = json_rows(
        db,
        "SELECT json_object(
            'id',b.id, 'album',b.box, 'name',c.name, 'art',c.kind, 'blatt',b.sheet, 'modus',b.mode,
            'notiz',b.notes, 'anzahl',b.expected, 'erstellt',b.created,
            'bestand',(SELECT count(*) FROM coins WHERE batch=b.id),
            'status',CASE WHEN b.finished IS NULL THEN 'offen' ELSE 'erfasst' END)
         FROM batches b JOIN containers c ON b.box=c.id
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
    for row in &mut rows {
        let id = row["id"].as_str().unwrap_or_default();
        row["fotos"] = Value::Array(photos.remove(id).unwrap_or_default());
    }
    Ok(Value::Array(rows))
}

pub fn boxes(db: &Connection) -> Result<Value> {
    by_id(json_rows(db,
        "SELECT json_object(
            'id',c.id, 'name',c.name, 'art',c.kind, 'land',c.country, 'stand',c.updated, 'einband',p.id)
         FROM containers c LEFT JOIN pictures p ON c.id=p.box AND p.side='einband'
         ORDER BY c.id",
        [],
    )?)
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
    json_rows(
        db,
        "SELECT json_set(m.details, '$.id',printf('M%04d',m.num),
            '$.album',b.box, '$.blatt',b.sheet, '$.reihe',m.row_no, '$.fach',m.pocket,
            '$.lage',m.position, '$.typ',m.type_id, '$.fotoVorn',m.front,
            '$.fotoHinten',m.back, '$.version',m.version)
         FROM coins m JOIN batches b ON m.batch=b.id
         WHERE m.num BETWEEN ? AND ? ORDER BY m.num",
        [num.unwrap_or(1), num.unwrap_or(i64::MAX)],
    )
}

pub fn collection(db: &Connection) -> Result<Value> {
    let mut out = json!({});
    out["alben"] = boxes(db)?;
    out["muenzen"] = Value::Array(coins(db, None)?);
    out["ausgaben"] = issues(db)?;
    out["fotos"] = by_id(photo_rows(db, None, true)?)?;
    Ok(out)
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
    Ok(n)
}

pub fn change(db: &Connection, ident: &str, patch: &Value) -> Result<Value> {
    let n = coin_number(ident)?;
    let fields = patch
        .as_object()
        .filter(|m| {
            m.len() > 1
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
    for (field, value) in fields {
        if field != "version" && field != "typ" {
            details[field] = value.clone();
        }
    }
    validate_details(&mut details)?;
    // Bestehende Datensätze können mit einer anderen JSON-Sortierung gespeichert sein.
    if details != previous || new_type != original_type {
        previous["typ"] = json!(original_type);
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
             SELECT b.box FROM batches b JOIN coins c ON c.batch=b.id WHERE c.num=?)",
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
    check(raw.is_object(), "Ungültige Ausgabe.")?;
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

pub fn occupied(db: &Connection, uid: &str) -> Result<Vec<Value>> {
    json_rows(
        db,
        "SELECT json_object('id',printf('M%04d',num),'reihe',row_no,'fach',pocket,'lage',position)
        FROM coins WHERE batch=? ORDER BY row_no,pocket,num",
        [uid],
    )
}

pub fn add_coins(db: &Connection, uid: &str, items: &Value, initial: bool) -> Result<Value> {
    let batch = one_batch(db, uid)?;
    if batch["status"] != "offen" {
        return Err(Error::new(409, "Diese Serie wurde bereits erfasst."));
    }
    let existing = occupied(db, uid)?;
    let total_before = existing.len();
    let entries = items
        .as_array()
        .filter(|v| (1..=MAX_COINS).contains(&(total_before + v.len())))
        .ok_or_else(|| Error::bad("Eine Serie benötigt 1 bis 1.000 Münzen."))?;
    check(
        batch["anzahl"].is_null() || batch["anzahl"] == total_before + entries.len(),
        "Anzahl und Kontrollzählung stimmen nicht überein.",
    )?;
    let photos = batch["fotos"]
        .as_array()
        .ok_or_else(|| Error::bad("Serienfotos fehlen."))?;
    let front = photos
        .iter()
        .find(|p| p["seite"] == "vorn")
        .ok_or_else(|| Error::bad("Vorderseite fehlt."))?;
    let back = photos.iter().find(|p| p["seite"] == "hinten");
    let mut seen = HashSet::new();
    for coin in &existing {
        seen.insert((
            coin["reihe"].as_i64().unwrap(),
            coin["fach"].as_i64().unwrap(),
            coin["lage"].as_str().unwrap().to_lowercase().to_uppercase(),
        ));
    }
    let mut known_type = db.prepare("SELECT 1 FROM types WHERE id=?")?;
    let mut insert = db.prepare(
        "INSERT INTO coins(num,batch,row_no,pocket,position,type_id,front,back,details)
         VALUES(?,?,?,?,?,?,?,?,?)",
    )?;
    for item in entries {
        let obj = item
            .as_object()
            .ok_or_else(|| Error::bad("Eintrag fehlt."))?;
        check(
            obj.keys().all(|k| {
                let name = k.as_str();
                EDITABLE.contains(&name) || FIXED.contains(&name) || LEGACY.contains(&name)
            }),
            "Unbekanntes Münzfeld.",
        )?;
        check(
            initial || !LEGACY.iter().any(|k| obj.contains_key(*k)),
            "Nummern und Standort werden aus der Serie abgeleitet.",
        )?;
        let code = key(item["typ"].as_str().unwrap_or_default())?;
        check(known_type.exists([code])?, "Unbekannter Münztyp.")?;
        let row = integer(&item["reihe"], 99_999)?;
        let pocket = integer(&item["fach"], 99_999)?;
        let pos = text(item, "lage", "einzeln", 120, true)?;
        check(
            seen.insert((row, pocket, pos.to_lowercase().to_uppercase())),
            "Mehrere Münzen auf demselben Platz. Lage im Fach angeben.",
        )?;
        let details = coin_details(item, front, back)?;
        let num = initial.then(|| legacy_id(&item["id"])).transpose()?;
        insert.execute(params![
            num,
            uid,
            row,
            pocket,
            pos,
            code,
            front["id"].as_str(),
            back.and_then(|p| p["id"].as_str()),
            serde_json::to_string(&details)?,
        ])?;
    }
    check(
        !db.prepare(
            "SELECT 1 FROM coins WHERE batch=? GROUP BY row_no,pocket
             HAVING count(*)>1 AND sum(lower(position)='einzeln')>0",
        )?
        .exists([uid])?,
        "Mehrfachfach mit Einzelplatz. Bitte Lage je Münze angeben.",
    )?;
    let receipt = hex::encode(Sha256::digest(serde_json::to_vec(&(uid, items))?));
    db.execute(
        "UPDATE batches SET finished=CURRENT_TIMESTAMP,receipt=? WHERE id=?",
        params![receipt, uid],
    )?;
    db.execute(
        "UPDATE containers SET updated=date('now') WHERE id=?",
        [batch["album"].as_str()],
    )?;
    let places = json_rows(
        db,
        "SELECT json_object('reihe',row_no,'fach',pocket,'anzahl',count(*))
         FROM coins WHERE batch=? GROUP BY row_no,pocket ORDER BY row_no,pocket",
        [uid],
    )?;
    let mut stats = json!({"anzahl": total_before + entries.len(), "plaetze": places});
    if total_before > 0 {
        stats["vorhanden"] = json!(existing);
        stats["neu"] = json!(entries.len());
    }
    Ok(stats)
}

pub fn apply_batch(db: &Connection, uid: &str, data: &Value) -> Result<Value> {
    key(uid)?;
    check(
        data["serie"] == uid
            && data.as_object().is_some_and(|obj| {
                obj.keys()
                    .all(|k| matches!(k.as_str(), "serie" | "ausgaben" | "muenzen"))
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
        save_pic(&db, "TEST", None, "einband", &photo("cover"))?;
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
        assert_eq!(
            counts,
            json!({"anzahl":1,"plaetze":[{"anzahl":1,"fach":4,"reihe":2}]})
        );
        let state = collection(&db)?;
        assert_eq!(state["fotos"]["front"]["vorschau"], "/api/vorschau/front");
        assert_eq!(state["fotos"]["detail"]["serie"], uid);
        assert!(state["fotos"]["front"].get("provenance").is_none());
        assert_eq!(state["ausgaben"]["T"]["vergleich"]["2012"], "0,30");
        // Vergleichswert des bisherigen SQLite-Katalogs für dieselbe synthetische Serie.
        assert_eq!(
            state["muenzen"],
            json!([{
                "album":"TEST","ausgewaehlt":false,"beobachtung":"","blatt":3,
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
        ] {
            assert_eq!(
                change(&db, &format!("M{:04}", 1), &invalid)
                    .unwrap_err()
                    .status,
                400
            );
        }
        let edit = json!({"version":1,"frage":" Test? ","wertMin":0.25,"wertMax":2,
                          "wertQuelle":" Test ","wertStand":"2024-02-29"});
        let coin = change(&db, &format!("M{:04}", 1), &edit)?;
        assert_eq!(coin["version"], 2);
        assert_eq!(coin["wertQuelle"], "Test");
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
