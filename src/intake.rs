// SPDX-License-Identifier: AGPL-3.0-or-later
//! Ein Längenpräfix (u32, Netzwerkreihenfolge), JSON und die Bilddaten in Reihenfolge.
use crate::{Error, Result, check, db, orte, photo, store};
use rusqlite::{OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;
use std::io::{self, Read, Write};
use std::path::Path;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Manifest {
    serie: Value,
    bilder: Vec<(String, usize)>,
}

pub fn import(mut input: impl Read, path: &Path) -> Result<Value> {
    let mut length = [0; 4];
    input.read_exact(&mut length)?;
    let len = u32::from_be_bytes(length) as usize;
    check(len <= 16384, "Manifest zu groß.")?;
    let mut bytes = vec![0; len];
    input.read_exact(&mut bytes)?;
    let Manifest { serie, bilder } = serde_json::from_slice(&bytes)?;
    let order = serie.get("umsortieren");
    if order.is_some() {
        check(
            serie.as_object().is_some_and(|o| o.len() == 1)
                && (2..=24).contains(&bilder.len())
                && bilder.len().is_multiple_of(2),
            "Ein bis zwölf Bildpaare erwartet.",
        )?;
    } else {
        check(
            (1..=6).contains(&bilder.len()),
            "Eine bis sechs Aufnahmen erwartet.",
        )?;
    }
    let mut total = len + 4;
    let mut pictures = Vec::new();
    for (side, size) in bilder {
        check(
            matches!(side.as_str(), "vorn" | "hinten" | "detail")
                && (1..=photo::MAX_BYTES).contains(&size),
            "Bildseite oder Größe ungültig.",
        )?;
        total += size;
        check(total <= 120 * 1024 * 1024, "Bildserie zu groß.")?;
        let mut buf = vec![0; size];
        input.read_exact(&mut buf)?;
        pictures.push((side, photo::picture(buf, "")?));
    }
    if input.read(&mut [0])? != 0 {
        return Err(Error::bad("Zusätzliche Daten."));
    }
    db::write(path, |tx| match order {
        Some(plan) => reorder(tx, plan, &pictures),
        None => Ok(json!({"serie":store::new_batch(tx, &serie, &pictures)?})),
    })
}
pub fn receive(path: &Path) -> Result<()> {
    let result = import(io::stdin().lock(), path)?;
    writeln!(io::stdout().lock(), "{result}")?;
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Order {
    serie: Option<String>,
    bereich: Option<String>,
    album: Option<String>,
    reihe: i64,
    plaetze: Vec<Seat>,
    #[serde(default)]
    ausgaben: serde_json::Map<String, Value>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Seat {
    id: String,
    version: i64,
    fach: i64,
    #[serde(default)]
    felder: serde_json::Map<String, Value>,
    vorn: Option<Value>,
    hinten: Option<Value>,
}

struct Change {
    num: i64,
    previous: Value,
    details: Value,
    typ: String,
    front: String,
    back: Option<String>,
}

// Der Vorschauwert bindet auch den damaligen Bestand. Bei einer Wiederholung
// lässt sich nur der Auftrag selbst erneut berechnen, denn die Buchung hat den
// Bestand verändert. Diesen Abgleich deshalb vor der Versionsprüfung ausführen.
#[derive(Clone)]
pub(crate) struct Approval {
    preview: String,
    digest: String,
}

impl Approval {
    pub(crate) fn new(preview: &str, request: &impl serde::Serialize) -> Result<Self> {
        Ok(Self {
            preview: preview.to_owned(),
            digest: hex::encode(Sha256::digest(serde_json::to_vec(request)?)),
        })
    }

    pub(crate) fn receipt(&self, db: &rusqlite::Connection) -> Result<Option<Value>> {
        let Some((digest, result)) = db
            .query_row(
                "SELECT digest,result FROM operation_receipts WHERE preview=?",
                [&self.preview],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
            )
            .optional()?
        else {
            return Ok(None);
        };
        if digest != self.digest {
            return Err(Error::new(409, "Die Vorschau passt nicht zum Auftrag."));
        }
        Ok(Some(serde_json::from_str(&result)?))
    }

    pub(crate) fn save(&self, db: &rusqlite::Connection, result: &Value) -> Result<()> {
        db.execute(
            "INSERT INTO operation_receipts(preview,digest,result) VALUES(?,?,?)",
            params![self.preview, self.digest, serde_json::to_string(result)?],
        )?;
        Ok(())
    }
}

/// Aufruf innerhalb einer IMMEDIATE-Transaktion. Auch die Vorschau prüft die
/// echten Schreiboperationen, einschließlich Bildduplikaten und Typkonflikten.
pub(crate) fn reorder(
    db: &rusqlite::Connection,
    args: &Value,
    photos: &[(String, photo::Picture)],
) -> Result<Value> {
    let mut request = args.clone();
    let preview = request
        .as_object_mut()
        .ok_or_else(|| Error::bad("Auftrag fehlt."))?
        .remove("vorschau");
    let approval = if let Some(key) = preview {
        let token = key
            .as_str()
            .ok_or_else(|| Error::new(409, "Die Vorschau passt nicht zum Auftrag."))?;
        let digests: Vec<_> = photos
            .iter()
            .map(|(side, pic)| (side, &pic.digest))
            .collect();
        let approval = Approval::new(token, &("umsortieren", &request, digests))?;
        if let Some(result) = approval.receipt(db)? {
            return Ok(result);
        }
        Some(approval)
    } else {
        None
    };
    let plan: Order = serde_json::from_value(request.clone())
        .map_err(|_| Error::bad("Ungültige Fachzuordnung."))?;
    let mut batch = match (&plan.serie, &plan.bereich, &plan.album) {
        (Some(id), None, None) => {
            let batch = store::one_batch(db, store::key(id)?)?;
            check(
                batch["status"] == "erfasst",
                "Abgeschlossene Serie erforderlich.",
            )?;
            batch
        }
        (None, Some(id), None) => json!({"bereich":id}),
        (None, None, Some(id)) => {
            orte::box_info(db, id)?;
            json!({"album":id})
        }
        _ => {
            return Err(Error::bad(
                "Genau eine Serie, einen Bereich oder Behälter angeben.",
            ));
        }
    };
    if let Some(id) = batch["bereich"].as_str() {
        let area = orte::area(db, id)?;
        if area["album"] != batch["album"] || area["blatt"] != batch["blatt"] {
            batch["id"] = Value::Null;
        }
        batch["album"] = area["album"].clone();
        batch["blatt"] = area["blatt"].clone();
    }
    let album = batch["album"]
        .as_str()
        .ok_or_else(|| Error::bad("Behälter fehlt."))?;
    check((1..=99999).contains(&plan.reihe), "Ungültige Reihe.")?;
    let with_images = !photos.is_empty();
    let count = plan.plaetze.len();
    check(
        if with_images {
            (1..=12).contains(&count)
                && photos.len() == count * 2
                && photos
                    .as_chunks::<2>()
                    .0
                    .iter()
                    .all(|p| p[0].0 == "vorn" && p[1].0 == "hinten")
        } else {
            (2..=1000).contains(&count) && plan.ausgaben.is_empty()
        },
        "Anzahl oder Reihenfolge der Bilder und Plätze stimmt nicht.",
    )?;
    let mut sources = BTreeSet::new();
    let mut targets = BTreeSet::new();
    let mut moves = Vec::new();
    let mut writes = Vec::new();
    let mut used = BTreeSet::new();
    let mut lookup = db.prepare(
        "SELECT pocket,type_id,front,back,details,version FROM coins c
         WHERE num=? AND area IS ? AND box IS ? AND row_no=? AND position='einzeln'
         AND (SELECT count(*) FROM coins d WHERE d.area IS c.area AND d.box IS c.box
              AND d.row_no=c.row_no AND d.pocket=c.pocket)=1",
    )?;
    for (i, p) in plan.plaetze.iter().enumerate() {
        let num = store::coin_number(&p.id)?;
        let (old, typ, front, back, raw, version) = lookup
            .query_row(
                params![
                    num,
                    batch["bereich"].as_str(),
                    if batch["bereich"].is_null() {
                        batch["album"].as_str()
                    } else {
                        None
                    },
                    plan.reihe
                ],
                |r| {
                    Ok((
                        r.get::<_, i64>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, Option<String>>(3)?,
                        r.get::<_, String>(4)?,
                        r.get::<_, i64>(5)?,
                    ))
                },
            )
            .optional()?
            .ok_or_else(|| Error::bad("Kein Einzelstück in dieser Reihe."))?;
        if version != p.version {
            return Err(Error::new(
                409,
                "Stück zwischenzeitlich geändert. Neu lesen.",
            ));
        }
        check(
            p.id == format!("M{num:04}") && sources.insert(old) && targets.insert(p.fach),
            "Doppelte oder ungültige Zuordnung.",
        )?;
        let mut details: Value = serde_json::from_str(&raw)?;
        let mut previous = details.clone();
        previous["typ"] = json!(typ);
        previous["fach"] = json!(old);
        previous["reihe"] = json!(plan.reihe);
        previous["fotoVorn"] = json!(front);
        previous["fotoHinten"] = json!(back);
        let mut new_type = typ;
        let mut new_front = front;
        let mut new_back = back;
        let mut summary = json!({"id":p.id,"version":version,"von":old,"fach":p.fach});
        if with_images {
            for (field, val) in &p.felder {
                if field == "typ" {
                    new_type = store::key(val.as_str().unwrap_or_default())?.to_owned();
                } else {
                    check(
                        store::EDITABLE.contains(&field.as_str()),
                        "Unzulässiges Korrekturfeld.",
                    )?;
                    details[field] = val.clone();
                }
            }
            if new_type != previous["typ"] && !p.felder.contains_key("typSicher") {
                details["typSicher"] = Value::Bool(false);
            }
            store::validate_details(&mut details)?;
            let a = &photos[2 * i].1;
            let b = &photos[2 * i + 1].1;
            for (key, region, pic) in [("vorn", &p.vorn, a), ("hinten", &p.hinten, b)] {
                let area = region
                    .as_ref()
                    .ok_or_else(|| Error::bad("Bildausschnitt fehlt."))?;
                store::validate_region(area, &json!({"breite":pic.width,"hoehe":pic.height}))?;
                details[key] = area.clone();
                summary[key] = json!({"sha256":pic.digest,"bereich":area,"breite":pic.width,"hoehe":pic.height});
            }
            new_front = a.id.clone();
            new_back = Some(b.id.clone());
            summary["typ"] = json!(new_type);
            summary["jahr"] = details["jahr"].clone();
            summary["jahrStatus"] = details["jahrStatus"].clone();
            summary["typSicher"] = details["typSicher"].clone();
            used.insert(new_type.clone());
        } else {
            check(
                p.felder.is_empty() && p.vorn.is_none() && p.hinten.is_none() && old != p.fach,
                "Nur geänderte Fächer ohne Bilddaten angeben.",
            )?;
        }
        moves.push(summary);
        writes.push(Change {
            num,
            previous,
            details,
            typ: new_type,
            front: new_front,
            back: new_back,
        });
    }
    check(
        sources == targets,
        "Die Zielfächer müssen genau den bisherigen Fächern entsprechen.",
    )?;
    check(
        plan.ausgaben.keys().all(|k| used.contains(k)),
        "Unbenutzter Münztyp.",
    )?;
    // Eine zwischenzeitlich abgeschlossene oder wieder geöffnete Serie darf
    // die Zielserie der bestätigten Nahaufnahmen nicht unbemerkt ändern.
    let mut series = batch["id"].as_str().map(str::to_owned);
    if with_images && series.is_none() {
        series=db.query_row("SELECT id FROM batches WHERE box=? AND sheet IS ? AND area IS ? AND finished IS NOT NULL ORDER BY rowid DESC LIMIT 1",
            params![album,batch["blatt"].as_i64(),batch["bereich"].as_str()],|r|r.get(0)).optional()?;
    }
    // Zufällige Bildkennungen entstehen bei jedem Einlesen neu. Die Freigabe
    // bindet stattdessen die Eingabedateien in der geprüften Reihenfolge.
    let token = hex::encode(Sha256::digest(serde_json::to_vec(&(
        &request, &moves, &series,
    ))?));
    let mut result = json!({"serie":series,"reihe":plan.reihe,"plaetze":moves,"vorschau":token});
    if let Some(ref key) = approval {
        if key.preview != token {
            return Err(Error::new(409, "Die Vorschau passt nicht zum Auftrag."));
        }
        result["sicherung"] = json!(crate::draft::backup(db)?);
    }
    let preview = approval.is_none();
    let apply = |db: &rusqlite::Connection| -> Result<Value> {
        store::add_types(db, &Value::Object(plan.ausgaben))?;
        let created = with_images && series.is_none();
        if created {
            let id = uuid::Uuid::new_v4().simple().to_string();
            db.execute("INSERT INTO batches(id,box,sheet,area,mode,notes,finished) VALUES(?,?,?,?,'wenden','Nahaufnahmen',CURRENT_TIMESTAMP)",
            params![id,album,batch["blatt"].as_i64(),batch["bereich"].as_str()])?;
            series = Some(id);
        }
        for (i, (side, pic)) in photos.iter().enumerate() {
            let side = if created && i < 2 {
                side.as_str()
            } else {
                "detail"
            };
            store::save_pic(db, Some(album), series.as_deref(), side, pic)?;
        }
        if with_images && approval.is_some() {
            result["serie"] = json!(series);
        }
        // Negative Fächer sind ausschließlich innerhalb dieser Transaktion sichtbar.
        for change in &writes {
            db.execute("UPDATE coins SET pocket=-pocket WHERE num=?", [change.num])?;
        }
        for (p, change) in plan.plaetze.iter().zip(writes) {
            db.execute(
                "INSERT INTO changes(num,version,previous) VALUES(?,?,?)",
                params![change.num, p.version, change.previous.to_string()],
            )?;
            if with_images {
                db.execute("INSERT INTO captures(num,batch,front,back,front_region,back_region,row_no,pocket,position)
                VALUES(?,?,?,?,?,?,?,?,'einzeln')",params![change.num,series,change.front,change.back,
                change.details["vorn"].to_string(),change.details["hinten"].to_string(),plan.reihe,p.fach])?;
            }
            db.execute("UPDATE coins SET pocket=?,type_id=?,front=?,back=?,details=?,version=version+1 WHERE num=?",
            params![p.fach,change.typ,change.front,change.back,change.details.to_string(),change.num])?;
        }
        db.execute(
            "UPDATE containers SET updated=date('now') WHERE id=?",
            [album],
        )?;
        if let Some(approval) = approval {
            approval.save(db, &result)?;
        }
        Ok(result)
    };
    if preview {
        db::simulate(db, apply)
    } else {
        apply(db)
    }
}
