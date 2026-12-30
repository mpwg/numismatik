// SPDX-License-Identifier: AGPL-3.0-or-later
//! Einzelfotos, Aufnahmepaare und ihre Prüfaufträge. Alle Änderungen laufen
//! innerhalb der IMMEDIATE-Transaktion des Aufrufers.
use crate::{Error, Result, check, draft, intake::Approval, orte, photo::Picture, store};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::HashSet;

pub const TOPICS: [&str; 5] = [
    "Jahrgang",
    "Prägestätte",
    "Erhaltung",
    "Besonderheiten",
    "Vollständige Neubestimmung",
];

fn validate_topics(topics: &[String]) -> Result<()> {
    let mut seen = HashSet::new();
    check(
        topics
            .iter()
            .all(|t| TOPICS.contains(&t.as_str()) && seen.insert(t)),
        "Unbekannter oder doppelter Prüfauftrag.",
    )
}

fn conflict() -> Error {
    Error::new(
        409,
        "Stück oder Fotoauftrag geändert. Neu laden und Angaben abgleichen.",
    )
}

fn current(db: &Connection, id: &str, version: i64) -> Result<Value> {
    let coin = orte::coin(db, id)?;
    if coin["version"] != version {
        return Err(conflict());
    }
    Ok(coin)
}

// Die Kennung eines Eintrags ist die seines ersten Bilds. Die Reihenfolge
// eines Paars ist unabhängig von der Reihenfolge im Upload stets vorn, hinten.
const PHOTO: &str = "json_object('id',s.id,'art',s.kind,'erstellt',s.created,
    'bilder',json(CASE WHEN s.back IS NULL THEN json_array(s.id) ELSE json_array(s.id,s.back) END),
    'offen',json(CASE WHEN s.pending THEN 'true' ELSE 'false' END),'auftraege',json(s.topics))";

// Ein gemeinsamer Lesestand für den Export. Auch erledigte Aufträge gehören dazu.
pub(crate) fn histories(db: &Connection) -> Result<Value> {
    Ok(Value::Array(store::json_rows(
        db,
        &format!(
            "SELECT json_object('id',printf('M%04d',s.num),'version',m.version,
                'fotos',json_group_array({PHOTO} ORDER BY s.rowid DESC))
             FROM supplements s JOIN coins m ON m.num=s.num GROUP BY s.num"
        ),
        [],
    )?))
}

pub fn history(db: &Connection, id: &str) -> Result<Value> {
    let num = store::coin_number(id)?;
    let version: i64 = db
        .query_row("SELECT version FROM coins WHERE num=?", [num], |r| r.get(0))
        .optional()?
        .ok_or_else(|| Error::new(404, "Münze fehlt."))?;
    let photos = store::json_rows(
        db,
        &format!("SELECT {PHOTO} FROM supplements s WHERE num=? ORDER BY s.rowid DESC"),
        [num],
    )?;
    Ok(json!({"id":id,"version":version,"fotos":photos}))
}

fn log(db: &Connection, num: i64, version: i64, previous: Value) -> Result<()> {
    db.execute(
        "INSERT INTO changes(num,version,previous) VALUES(?,?,?)",
        params![num, version, previous.to_string()],
    )?;
    db.execute("UPDATE coins SET version=version+1 WHERE num=?", [num])?;
    Ok(())
}

pub fn add(
    db: &Connection,
    id: &str,
    version: i64,
    topics: &[String],
    images: &[(String, Picture)],
) -> Result<Value> {
    validate_topics(topics)?;
    let num = store::coin_number(id)?;
    current(db, id, version)?;
    let (kind, first, back) = match images {
        [(kind, p)] if matches!(kind.as_str(), "vorn" | "hinten" | "rand" | "detail") => {
            (kind.as_str(), p, None)
        }
        [(a, p), (b, q)] if a == "vorn" && b == "hinten" => ("paar", p, Some(q)),
        [(a, p), (b, q)] if a == "hinten" && b == "vorn" => ("paar", q, Some(p)),
        _ => {
            return Err(Error::bad(
                "Ein Foto oder ein Paar aus Vorder- und Rückseite wählen.",
            ));
        }
    };
    if back.is_some_and(|p| p.digest == first.digest)
        || db
            .prepare("SELECT 1 FROM pictures WHERE digest IN (?,?)")?
            .exists(params![first.digest, back.map(|p| &p.digest)])?
    {
        return Err(Error::new(409, "Dasselbe Bild ist bereits vorhanden."));
    }
    draft::backup(db)?;
    let side = match kind {
        "paar" => "vorn",
        "rand" => "detail",
        _ => kind,
    };
    store::save_pic(db, None, None, side, first)?;
    if let Some(p) = back {
        store::save_pic(db, None, None, "hinten", p)?;
    }
    db.execute(
        "INSERT INTO supplements(id,num,kind,back,topics) VALUES(?,?,?,?,?)",
        params![
            first.id,
            num,
            kind,
            back.map(|p| &p.id),
            serde_json::to_string(topics)?
        ],
    )?;
    log(db, num, version, json!({"zusatzfotoNeu":first.id}))?;
    history(db, id)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Mark {
    version: i64,
    offen: bool,
    auftraege: Vec<String>,
}

fn update(db: &Connection, num: i64, photo: &str, pending: bool, topics: &[String]) -> Result<()> {
    check(
        db.execute(
            "UPDATE supplements SET pending=?,topics=? WHERE id=? AND num=?",
            params![pending, serde_json::to_string(topics)?, photo, num],
        )? == 1,
        "Foto gehört nicht zu diesem Stück.",
    )
}

pub fn mark(db: &Connection, id: &str, photo: &str, change: Mark) -> Result<Value> {
    validate_topics(&change.auftraege)?;
    let num = store::coin_number(id)?;
    let old = history(db, id)?;
    if old["version"] != change.version {
        return Err(conflict());
    }
    let entry = old["fotos"]
        .as_array()
        .unwrap()
        .iter()
        .find(|f| f["id"] == photo)
        .ok_or_else(|| Error::new(404, "Zusatzfoto fehlt."))?;
    if entry["offen"] == change.offen && entry["auftraege"] == json!(change.auftraege) {
        return Ok(old);
    }
    draft::backup(db)?;
    update(db, num, photo, change.offen, &change.auftraege)?;
    log(db, num, change.version, json!({"zusatzfotos":[entry]}))?;
    history(db, id)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct MainPair {
    version: i64,
    foto_vorn: String,
    foto_hinten: String,
}

pub fn main_pair(db: &Connection, id: &str, pair: MainPair) -> Result<Value> {
    let num = store::coin_number(id)?;
    let coin = current(db, id, pair.version)?;
    let front = store::key(&pair.foto_vorn)?;
    let back = store::key(&pair.foto_hinten)?;
    // Bei einer Blattaufnahme die beiden ursprünglichen Ausschnitte übernehmen.
    // Neue Nahaufnahmen zeigen ein einzelnes Stück in der Bildmitte.
    let regions = store::json_rows(
        db,
        "SELECT json_array(json(front_region),json(back_region)) FROM captures
            WHERE num=?1 AND front=?2 AND back=?3 AND back_region IS NOT NULL
         UNION ALL SELECT json_array(
             json_array(f.width/2.0,f.height/2.0,min(f.width,f.height),0),
             json_array(b.width/2.0,b.height/2.0,min(b.width,b.height),0))
            FROM supplements s JOIN pictures f ON f.id=s.id JOIN pictures b ON b.id=s.back
            WHERE s.num=?1 AND s.kind='paar' AND s.id=?2 AND s.back=?3",
        params![num, front, back],
    )?;
    let [region] = regions.as_slice() else {
        return Err(Error::bad(
            "Vollständiges Bildpaar derselben Aufnahme dieses Stücks wählen.",
        ));
    };
    for (side, image) in [front, back].into_iter().enumerate() {
        let (w, h): (i64, i64) = db.query_one(
            "SELECT width,height FROM pictures WHERE id=?",
            [image],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        store::validate_region(&region[side], &json!({"breite":w,"hoehe":h}))?;
    }
    if coin["fotoVorn"] != front || coin["fotoHinten"] != back {
        draft::backup(db)?;
        log(
            db,
            num,
            pair.version,
            json!({"fotoVorn":coin["fotoVorn"],"fotoHinten":coin["fotoHinten"],
            "vorn":coin["vorn"],"hinten":coin["hinten"],"paarung":coin["paarung"]}),
        )?;
        // Ein eigener Vermerk zur Paarung bleibt erhalten. Nur die automatisch
        // gesetzte Meldung einer fehlenden Gegenseite ist jetzt überholt.
        let note = match coin["paarung"].as_str() {
            Some("Gegenansicht fehlt") | None => "Gemeinsam als Hauptbilder ausgewählt",
            Some(note) => note,
        };
        db.execute(
            "UPDATE coins SET front=?,back=?,details=json_set(details,
                '$.vorn',json(?),'$.hinten',json(?),'$.paarung',?) WHERE num=?",
            params![
                front,
                back,
                region[0].to_string(),
                region[1].to_string(),
                note,
                num
            ],
        )?;
    }
    history(db, id)
}

pub fn pending(db: &Connection, args: &Value) -> Result<Value> {
    let num = args
        .get("id")
        .map(|v| store::coin_number(v.as_str().unwrap_or("")))
        .transpose()?;
    let limit = args
        .get("limit")
        .map_or(Some(32), Value::as_i64)
        .filter(|n| (1..=100).contains(n))
        .ok_or_else(|| Error::bad("Ungültiges Limit."))?;
    let offset = args
        .get("offset")
        .map_or(Some(0), Value::as_i64)
        .filter(|n| *n >= 0)
        .ok_or_else(|| Error::bad("Ungültiger Start."))?;
    let total: i64 = db.query_one(
        "SELECT count(*) FROM supplements WHERE pending=1 AND (?1 IS NULL OR num=?1)",
        [num],
        |r| r.get(0),
    )?;
    let list = store::json_rows(
        db,
        &format!(
            "SELECT json_object('id',printf('M%04d',m.num),'version',m.version,'aufnahme',{PHOTO})
             FROM supplements s JOIN coins m ON m.num=s.num
             WHERE s.pending=1 AND (?1 IS NULL OR s.num=?1)
             ORDER BY s.num,s.rowid LIMIT ?2 OFFSET ?3"
        ),
        params![num, limit, offset],
    )?;
    Ok(json!({"gesamt":total,"eintraege":list}))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Evidence {
    id: String,
    bilder: Vec<String>,
    #[serde(default)]
    erledigt: Vec<String>,
    #[serde(default)]
    abschliessen: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Review {
    id: String,
    version: i64,
    aufnahmen: Vec<Evidence>,
    felder: serde_json::Map<String, Value>,
}

// Der Browser darf das Bild unabhängig von der Bestimmung ablegen. Der
// spätere Chat-Auftrag bindet nur die tatsächlich ausgewerteten Fotos und
// ausdrücklich freigegebenen Änderungen. Er darf keine Auswahl, Wertspanne
// oder Begutachtungsfrage überschreiben.
pub const FIELDS: [&str; 11] = [
    "typ",
    "typSicher",
    "land",
    "jahr",
    "jahrStatus",
    "praegestaette",
    "erhaltung",
    "praegequalitaet",
    "beobachtung",
    "einschaetzung",
    "pruefen",
];

fn apply_review(db: &Connection, review: &Review, before: &Value) -> Result<Value> {
    let num = store::coin_number(&review.id)?;
    check(
        (1..=100).contains(&review.aufnahmen.len()),
        "Eine bis 100 Aufnahmen angeben.",
    )?;
    check(
        review.felder.keys().all(|k| FIELDS.contains(&k.as_str())),
        "Unzulässiges Korrekturfeld.",
    )?;
    let mut seen = HashSet::new();
    let mut applied = Vec::new();
    let mut previous = Vec::new();
    let mut evidence = Vec::new();
    for photo in &review.aufnahmen {
        check(seen.insert(&photo.id), "Doppelter Fotoauftrag.")?;
        validate_topics(&photo.erledigt)?;
        let pictures = json!(photo.bilder);
        let item = before["fotos"]
            .as_array()
            .unwrap()
            .iter()
            .find(|f| f["id"] == photo.id && f["offen"] == true && f["bilder"] == pictures)
            .ok_or_else(conflict)?;
        evidence.push(item);
        let mut left: Vec<String> = serde_json::from_value(item["auftraege"].clone())?;
        for done in &photo.erledigt {
            let i = left.iter().position(|t| t == done).ok_or_else(conflict)?;
            left.remove(i);
        }
        check(
            !photo.abschliessen || left.is_empty(),
            "Weitere Prüfaufträge sind offen.",
        )?;
        if !photo.erledigt.is_empty() || photo.abschliessen {
            let pending = !photo.abschliessen;
            update(db, num, &photo.id, pending, &left)?;
            previous.push(item);
            applied.push(json!({"id":photo.id,"offen":pending,"auftraege":left}));
        }
    }
    let old = orte::coin(db, &review.id)?;
    let mut patch = Value::Object(review.felder.clone());
    patch["version"] = json!(review.version);
    let logged = json!(previous);
    let new = store::apply_change(
        db,
        &review.id,
        &patch,
        (!previous.is_empty()).then_some(&logged),
    )?;
    check(new["version"] != review.version, "Es gibt keine Änderung.")?;
    let mut diff = json!({});
    for key in FIELDS {
        if old[key] != new[key] {
            diff[key] = json!({"bisher":old[key],"neu":new[key]});
        }
    }
    Ok(
        json!({"id":review.id,"version":review.version,"neueVersion":new["version"],
        "aufnahmen":evidence,"aenderungen":diff,"vormerkungen":applied}),
    )
}

pub fn review(db: &Connection, mut args: Value) -> Result<Value> {
    let preview = args.as_object_mut().and_then(|o| o.remove("vorschau"));
    let approval = preview
        .as_ref()
        .map(|p| Approval::new(p.as_str().ok_or_else(conflict)?, &("fotopruefung", &args)))
        .transpose()?;
    if let Some(receipt) = approval
        .as_ref()
        .map(|a| a.receipt(db))
        .transpose()?
        .flatten()
    {
        return Ok(receipt);
    }
    let review: Review = serde_json::from_value(args.clone())?;
    let before = history(db, &review.id)?;
    if before["version"] != review.version {
        return Err(conflict());
    }
    let mut result = crate::db::simulate(db, |db| apply_review(db, &review, &before))?;
    let token = hex::encode(Sha256::digest(serde_json::to_vec(&(
        "fotopruefung",
        &args,
        &result,
    ))?));
    if let Some(confirmation) = preview
        && confirmation != token
    {
        return Err(conflict());
    }
    result["vorschau"] = json!(token);
    if let Some(approval) = approval {
        result["sicherung"] = json!(draft::backup(db)?);
        apply_review(db, &review, &before)?;
        approval.save(db, &result)?;
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{cli, init, photo};
    use rusqlite::TransactionBehavior;
    use std::io::Cursor;
    use tempfile::TempDir;

    const COIN: &str = "M0001";

    fn picture(name: &str) -> Picture {
        let color = name.bytes().fold(0_u8, u8::wrapping_add);
        let img = image::RgbImage::from_pixel(100, 80, image::Rgb([color, 40, 120]));
        let mut bytes = Cursor::new(Vec::new());
        img.write_to(&mut bytes, image::ImageFormat::Png).unwrap();
        let mut pic = photo::picture(bytes.into_inner(), "").unwrap();
        pic.id = name.into();
        pic
    }

    fn fixture() -> Result<(TempDir, Connection)> {
        let dir = tempfile::tempdir()?;
        let db = init(&dir.path().join("test.sqlite3"))?;
        let batch = store::new_batch(
            &db,
            &json!({"modus":"einseitig"}),
            &[("vorn".into(), picture("old"))],
        )?;
        store::apply_batch(
            &db,
            &batch,
            &json!({"serie":batch,"ausgaben":{"T":{"name":"Muster"}},
            "muenzen":[{"typ":"T","vorn":[22,30,18,4],"pruefen":"Rand prüfen","erhaltung":"ss","typSicher":true},
                {"typ":"T","vorn":[50,30,18,0]}]}),
        )?;
        Ok((dir, db))
    }

    fn write(db: &mut Connection, f: impl FnOnce(&Connection) -> Result<Value>) -> Result<Value> {
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let result = f(&tx)?;
        tx.commit()?;
        Ok(result)
    }

    fn single(db: &mut Connection) -> Result<Value> {
        write(db, |tx| {
            add(
                tx,
                COIN,
                1,
                &["Jahrgang".into(), "Erhaltung".into()],
                &[("hinten".into(), picture("back"))],
            )
        })
    }

    fn change_pair(
        db: &mut Connection,
        id: &str,
        v: i64,
        front: &str,
        back: &str,
    ) -> Result<Value> {
        write(db, |tx| {
            main_pair(
                tx,
                id,
                MainPair {
                    version: v,
                    foto_vorn: front.into(),
                    foto_hinten: back.into(),
                },
            )
        })
    }

    #[test]
    fn loose_single_photo_preserves_location_history_and_identity() -> Result<()> {
        let (_dir, mut db) = fixture()?;
        let original = orte::coin(&db, COIN)?;
        let result = single(&mut db)?;
        assert_eq!(result["version"], 2);
        let saved = &result["fotos"][0];
        assert_eq!(saved["art"], "hinten");
        assert_eq!(saved["bilder"], json!(["back"]));
        assert_eq!(saved["offen"], true);
        let mut expected = original.clone();
        expected["version"] = json!(2);
        expected["neueFotos"] = json!(1);
        expected["fotoAuftraege"] = json!(["Jahrgang", "Erhaltung"]);
        assert!(expected["album"].is_null());
        assert_eq!(orte::coin(&db, COIN)?, expected);
        assert_eq!(
            store::scoped_view(&db, "back", store::Scope::Photo)?["muenzen"],
            json!([expected])
        );
        assert_eq!(
            store::coin_view(&db, COIN)?["fotos"]["back"]["seite"],
            "hinten"
        );
        assert_eq!(store::catalog_index(&db)?["muenzen"][0]["neueFotos"], 1);
        assert_eq!(cli::status(&db)?["muenzen"], 2);
        assert_eq!(
            pending(&db, &json!({}))?["eintraege"][0]["aufnahme"],
            *saved
        );
        assert_eq!(pending(&db, &json!({"id":"M0002"}))?["gesamt"], 0);
        assert_eq!(pending(&db, &json!({"offset":1}))?["eintraege"], json!([]));
        assert_eq!(
            change_pair(&mut db, COIN, 2, "old", "back")
                .unwrap_err()
                .status,
            400
        );
        assert_eq!(single(&mut db).unwrap_err().status, 409);
        assert_eq!(
            write(&mut db, |tx| add(
                tx,
                COIN,
                2,
                &[],
                &[("detail".into(), picture("back"))]
            ))
            .unwrap_err()
            .status,
            409
        );
        for (a, b) in [("rand", "detail"), ("vorn", "vorn"), ("hinten", "hinten")] {
            assert!(
                write(&mut db, |tx| add(
                    tx,
                    COIN,
                    2,
                    &[],
                    &[(a.into(), picture("first")), (b.into(), picture("second"))]
                ))
                .is_err()
            );
        }
        let mark_as = |version| Mark {
            version,
            offen: false,
            auftraege: vec![],
        };
        assert_eq!(
            write(&mut db, |tx| mark(tx, "M0002", "back", mark_as(1)))
                .unwrap_err()
                .status,
            404
        );
        assert_eq!(
            write(&mut db, |tx| mark(tx, COIN, "back", mark_as(1)))
                .unwrap_err()
                .status,
            409
        );
        write(&mut db, |tx| mark(tx, COIN, "back", mark_as(2)))?;
        assert_eq!(pending(&db, &json!({}))?["gesamt"], 0);
        assert!(orte::coin(&db, COIN)?.get("neueFotos").is_none());
        assert_eq!(cli::status(&db)?["bilder"], 2);
        assert_eq!(history(&db, COIN)?["fotos"][0]["offen"], false);
        db.execute("DELETE FROM supplements WHERE id='back'", [])?;
        assert_ne!(cli::status(&db)?["integritaet"], "ok");
        assert!(draft::backup(&db).is_err());
        Ok(())
    }

    #[test]
    fn only_a_complete_pair_from_the_same_coin_can_be_selected_and_restored() -> Result<()> {
        let (dir, mut db) = fixture()?;
        let original = store::new_batch(
            &db,
            &json!({"modus":"wenden"}),
            &[
                ("vorn".into(), picture("original-a")),
                ("hinten".into(), picture("original-b")),
            ],
        )?;
        store::apply_batch(
            &db,
            &original,
            &json!({"serie":original,
            "muenzen":[{"bestand":COIN,"version":1,"vorn":[33,21,24,10],"hinten":[60,50,32,5]}]}),
        )?;
        store::change(
            &db,
            COIN,
            &json!({"version":2,"paarung":"An Randmerkmalen geprüft"}),
        )?;
        let old = orte::coin(&db, COIN)?;
        let saved = write(&mut db, |tx| {
            add(
                tx,
                COIN,
                3,
                &[],
                &[
                    ("hinten".into(), picture("b")),
                    ("vorn".into(), picture("a")),
                ],
            )
        })?;
        assert_eq!(saved["fotos"][0]["bilder"], json!(["a", "b"]));
        assert!(change_pair(&mut db, "M0002", 1, "a", "b").is_err());
        assert!(change_pair(&mut db, COIN, 4, "a", "original-b").is_err());
        assert!(change_pair(&mut db, COIN, 4, "b", "a").is_err());
        change_pair(&mut db, COIN, 4, "a", "b")?;
        let coin = orte::coin(&db, COIN)?;
        assert_eq!(coin["aufnahmen"], old["aufnahmen"]);
        assert_eq!(coin["paarung"], old["paarung"]);
        assert_eq!(coin["fotoVorn"], "a");
        assert_eq!(coin["fotoHinten"], "b");
        assert_eq!(coin["vorn"], json!([50.0, 40.0, 80, 0]));
        assert_eq!(cli::status(&db)?["integritaet"], "ok");
        let copy = dir.path().join(draft::backup(&db)?);
        let restored = crate::open_existing(&copy)?;
        assert_eq!(history(&restored, COIN)?, history(&db, COIN)?);
        assert_eq!(orte::coin(&restored, COIN)?, coin);
        change_pair(&mut db, COIN, 5, "original-a", "original-b")?;
        assert_eq!(orte::coin(&db, COIN)?["hinten"], json!([60, 50, 32, 5]));
        db.execute("UPDATE coins SET back='b' WHERE num=1", [])?;
        assert_ne!(cli::status(&db)?["integritaet"], "ok");
        assert!(draft::backup(&db).is_err());
        Ok(())
    }

    fn request() -> Value {
        json!({"id":COIN,"version":2,
            "aufnahmen":[{"id":"back","bilder":["back"],"erledigt":["Jahrgang"]}],
            "felder":{"jahr":1966,"jahrStatus":"abgelesen"}})
    }

    #[test]
    fn photo_review_commits_only_approved_fields_once_and_leaves_other_questions_open() -> Result<()>
    {
        let (dir, mut db) = fixture()?;
        single(&mut db)?;
        let old = orte::coin(&db, COIN)?;
        let mut req = request();
        let preview = write(&mut db, |tx| review(tx, req.clone()))?;
        assert_eq!(
            preview["aenderungen"]["jahr"],
            json!({"bisher":null,"neu":1966})
        );
        assert_eq!(
            preview["vormerkungen"][0]["auftraege"],
            json!(["Erhaltung"])
        );
        assert_eq!(orte::coin(&db, COIN)?, old);
        assert_eq!(
            history(&db, COIN)?["fotos"][0]["auftraege"],
            json!(["Jahrgang", "Erhaltung"])
        );
        req["vorschau"] = preview["vorschau"].clone();
        for bad in [
            {
                let mut r = req.clone();
                r["felder"]["jahr"] = json!(1967);
                r
            },
            {
                let mut r = req.clone();
                r["aufnahmen"][0]["bilder"] = json!(["old"]);
                r
            },
            {
                let mut r = req.clone();
                r["aufnahmen"][0]["abschliessen"] = json!(true);
                r
            },
            {
                let mut r = req.clone();
                r["felder"]["ausgewaehlt"] = json!(true);
                r
            },
            {
                let mut r = req.clone();
                r["vorschau"] = json!(null);
                r
            },
        ] {
            assert!(write(&mut db, |tx| review(tx, bad)).is_err());
            assert_eq!(orte::coin(&db, COIN)?, old);
        }
        let saved = write(&mut db, |tx| review(tx, req.clone()))?;
        let before = crate::open_existing(&dir.path().join(saved["sicherung"].as_str().unwrap()))?;
        assert_eq!(orte::coin(&before, COIN)?, old);
        assert_eq!(saved, write(&mut db, |tx| review(tx, req))?);
        let mut expected = old;
        expected["version"] = json!(3);
        expected["fotoAuftraege"] = json!(["Erhaltung"]);
        expected["jahr"] = json!(1966);
        expected["jahrStatus"] = json!("abgelesen");
        assert_eq!(orte::coin(&db, COIN)?, expected);
        assert_eq!(
            history(&db, COIN)?["fotos"][0]["auftraege"],
            json!(["Erhaltung"])
        );
        let mut close = json!({"id":COIN,"version":3,"felder":{},
            "aufnahmen":[{"id":"back","bilder":["back"],"erledigt":["Erhaltung"],"abschliessen":true}]});
        close["vorschau"] = write(&mut db, |tx| review(tx, close.clone()))?["vorschau"].clone();
        write(&mut db, |tx| review(tx, close))?;
        assert_eq!(pending(&db, &json!({}))?["gesamt"], 0);
        assert_eq!(orte::coin(&db, COIN)?["pruefen"], "Rand prüfen");
        Ok(())
    }

    #[test]
    fn preview_shows_changed_certainty_and_keeps_unrelated_coins_untouched() -> Result<()> {
        let (_dir, mut db) = fixture()?;
        single(&mut db)?;
        store::add_types(&db, &json!({"B":{"name":"Anderer Typ"}}))?;
        let other = orte::coin(&db, "M0002")?;
        let mut req = request();
        req["felder"] = json!({"typ":"B"});
        req["aufnahmen"][0]["erledigt"] = json!([]);
        let preview = write(&mut db, |tx| review(tx, req.clone()))?;
        assert_eq!(
            preview["aenderungen"],
            json!({"typ":{"bisher":"T","neu":"B"},"typSicher":{"bisher":true,"neu":false}})
        );
        assert_eq!(preview["vormerkungen"], json!([]));
        req["vorschau"] = preview["vorschau"].clone();
        write(&mut db, |tx| review(tx, req))?;
        assert_eq!(orte::coin(&db, "M0002")?, other);
        assert_eq!(pending(&db, &json!({}))?["gesamt"], 1);
        Ok(())
    }

    #[test]
    fn review_rejects_stale_version_and_bad_backup_atomically() -> Result<()> {
        let (_dir, mut db) = fixture()?;
        single(&mut db)?;
        let mut req = request();
        req["vorschau"] = write(&mut db, |tx| review(tx, req.clone()))?["vorschau"].clone();
        db.execute("UPDATE previews SET avif=X'' WHERE id='back'", [])?;
        assert!(write(&mut db, |tx| review(tx, req.clone())).is_err());
        assert_eq!(orte::coin(&db, COIN)?["version"], 2);
        assert_eq!(
            history(&db, COIN)?["fotos"][0]["auftraege"],
            json!(["Jahrgang", "Erhaltung"])
        );
        db.execute("UPDATE previews SET avif=X'01' WHERE id='back'", [])?;
        store::change(&db, COIN, &json!({"version":2,"beobachtung":"Korrektur"}))?;
        assert_eq!(
            write(&mut db, |tx| review(tx, req)).unwrap_err().status,
            409
        );
        assert_eq!(orte::coin(&db, COIN)?["beobachtung"], "Korrektur");
        Ok(())
    }

    #[test]
    fn migrates_version_eight_preserving_images_and_receipts() -> Result<()> {
        let (dir, db) = fixture()?;
        let previous = store::collection(&db)?;
        db.execute_batch(
            "DROP TABLE supplements; PRAGMA user_version=8;
            INSERT INTO operation_receipts VALUES('sample','digest','{}');",
        )?;
        drop(db);
        let db = init(&dir.path().join("test.sqlite3"))?;
        assert_eq!(store::collection(&db)?, previous);
        assert!(
            db.prepare("SELECT 1 FROM operation_receipts WHERE preview='sample'")?
                .exists([])?
        );
        assert_eq!(history(&db, COIN)?["fotos"], json!([]));
        let copy = std::fs::read_dir(dir.path())?
            .filter_map(std::result::Result::ok)
            .find(|f| {
                f.file_name()
                    .to_string_lossy()
                    .starts_with("sicherung-migration-")
            })
            .unwrap();
        assert_eq!(crate::schema_version(&crate::connect(&copy.path())?)?, 8);
        Ok(())
    }
}
