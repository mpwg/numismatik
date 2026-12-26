// SPDX-License-Identifier: AGPL-3.0-or-later
use super::{App, blocking};
use crate::{Error, Result, check, cli, draft, intake, orte, photo, store};
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Multipart, Path, Query, State},
    http::header,
    routing::{get, post},
};
use rusqlite::{Connection, OptionalExtension};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;

pub(super) fn routes() -> Router<App> {
    let uploads = Router::new()
        .route("/api/v1/umsortieren", post(reorder))
        .route("/api/v1/verwaltung/erstimport", post(first_import))
        .layer(DefaultBodyLimit::max(120 * 1024 * 1024));
    Router::new()
        .merge(uploads)
        .route("/api/v1/aufbewahrung", get(places).post(create_box))
        .route("/api/v1/aufbewahrung/{id}", get(box_info).patch(rename_box))
        .route("/api/v1/bereiche", get(areas).post(create_area))
        .route("/api/v1/bereiche/{id}", get(area).patch(edit_area))
        .route("/api/v1/muenzen/{id}/ort", post(move_coin))
        .route("/api/v1/belege", get(receipts))
        .route("/api/v1/belege/{id}", get(receipt))
        .route("/api/v1/fotos/{id}/ausschnitt", get(crop))
}
type Output = Result<Json<Value>>;
async fn places(State(app): State<App>) -> Output {
    app.transaction(false, |db| {
        Ok(Json(
            json!({"alben":store::boxes(db)?,"bereiche":orte::areas(db)?}),
        ))
    })
    .await
}
async fn areas(State(app): State<App>) -> Output {
    app.transaction(false, |db| Ok(Json(json!({"bereiche":orte::areas(db)?}))))
        .await
}
async fn receipts(State(app): State<App>) -> Output {
    app.transaction(false, orte::receipts).await.map(Json)
}
async fn receipt(State(app): State<App>, Path(id): Path<String>) -> Output {
    app.transaction(false, move |db| orte::receipt(db, &id))
        .await
        .map(Json)
}
async fn box_info(State(app): State<App>, Path(id): Path<String>) -> Output {
    app.transaction(false, move |db| orte::box_info(db, &id))
        .await
        .map(Json)
}
async fn area(State(app): State<App>, Path(id): Path<String>) -> Output {
    app.transaction(false, move |db| orte::area(db, &id))
        .await
        .map(Json)
}
async fn create_box(State(app): State<App>, Json(data): Json<Value>) -> Output {
    app.transaction(true, move |db| orte::save_box(db, None, &data))
        .await
        .map(Json)
}
async fn rename_box(
    State(app): State<App>,
    Path(id): Path<String>,
    Json(data): Json<Value>,
) -> Output {
    app.transaction(true, move |db| orte::save_box(db, Some(&id), &data))
        .await
        .map(Json)
}
async fn create_area(State(app): State<App>, Json(data): Json<Value>) -> Output {
    app.transaction(true, move |db| orte::save_area(db, None, &data))
        .await
        .map(Json)
}
async fn edit_area(
    State(app): State<App>,
    Path(id): Path<String>,
    Json(data): Json<Value>,
) -> Output {
    app.transaction(true, move |db| orte::save_area(db, Some(&id), &data))
        .await
        .map(Json)
}
async fn move_coin(
    State(app): State<App>,
    Path(id): Path<String>,
    Json(data): Json<Value>,
) -> Output {
    app.transaction(true, move |db| orte::move_coin(db, &id, &data))
        .await
        .map(Json)
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct Rect {
    x: u32,
    y: u32,
    breite: u32,
    hoehe: u32,
}
async fn crop(
    State(app): State<App>,
    Path(id): Path<String>,
    Query(rect): Query<Rect>,
) -> Result<([(header::HeaderName, &'static str); 1], Vec<u8>)> {
    let _permit = app
        .processing
        .acquire()
        .await
        .map_err(|_| Error::new(503, "Bildverarbeitung belegt."))?;
    let raw: Vec<u8> = app
        .transaction(false, move |db| {
            db.query_row("SELECT avif FROM files WHERE id=?", [id], |r| r.get(0))
                .optional()?
                .ok_or_else(|| Error::new(404, "Bild fehlt."))
        })
        .await?;
    let jpeg = blocking(move || {
        let Rect {
            x,
            y,
            breite: w,
            hoehe: h,
        } = rect;
        let img = photo::decode_container(&raw)?;
        check(
            (1..=1800).contains(&w)
                && (1..=1800).contains(&h)
                && x.checked_add(w).is_some_and(|r| r <= img.width())
                && y.checked_add(h).is_some_and(|b| b <= img.height()),
            "Ausschnitt außerhalb des Bildes.",
        )?;
        let mut bytes = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut bytes, 94)
            .encode_image(&img.crop_imm(x, y, w, h))
            .map_err(|_| Error::bad("Bildfehler."))?;
        Ok(bytes)
    })
    .await?;
    Ok(([(header::CONTENT_TYPE, "image/jpeg")], jpeg))
}

fn invalid(e: axum::extract::multipart::MultipartError) -> Error {
    Error::new(e.status().as_u16(), "Ungültige oder zu große Datei.")
}
async fn reorder(State(app): State<App>, mut form: Multipart) -> Output {
    let _permit = app
        .processing
        .acquire()
        .await
        .map_err(|_| Error::new(503, "Aufnahme belegt."))?;
    let mut plan = None;
    let mut images = Vec::new();
    while let Some(item) = form.next_field().await.map_err(invalid)? {
        let name = item.name().unwrap_or("").to_string();
        let data = item.bytes().await.map_err(invalid)?;
        match name.as_str() {
            "auftrag" if plan.is_none() && data.len() <= 1024 * 1024 => {
                plan = Some(serde_json::from_slice::<Value>(&data)?)
            }
            "vorn" | "hinten" if images.len() < 24 && data.len() <= photo::MAX_BYTES => {
                let pic = blocking(move || photo::picture(data.to_vec(), "")).await?;
                images.push((name, pic));
            }
            _ => return Err(Error::bad("Ungültiges Feld beim Umsortieren.")),
        }
    }
    let plan = plan.ok_or_else(|| Error::bad("Auftrag fehlt."))?;
    app.transaction(true, move |db| intake::reorder(db, &plan, &images))
        .await
        .map(Json)
}

async fn first_import(State(app): State<App>, mut form: Multipart) -> Output {
    let _permit = app
        .processing
        .acquire()
        .await
        .map_err(|_| Error::new(503, "Import belegt."))?;
    let mut manifest = None;
    let mut files = BTreeMap::new();
    let mut preview = None;
    while let Some(item) = form.next_field().await.map_err(invalid)? {
        let name = item.name().unwrap_or("").to_string();
        let file = item.file_name().unwrap_or("").to_string();
        let body = item.bytes().await.map_err(invalid)?;
        match name.as_str() {
            "index" if manifest.is_none() && body.len() <= 4 * 1024 * 1024 => {
                manifest = Some(serde_json::from_slice::<Value>(&body)?)
            }
            "fotos" if !file.is_empty() && body.len() <= photo::MAX_BYTES && files.len() < 1000 => {
                check(files.insert(file, body).is_none(), "Doppelter Dateiname.")?;
            }
            "vorschau" if preview.is_none() && body.len() == 64 => {
                preview = Some(
                    String::from_utf8(body.to_vec()).map_err(|_| Error::bad("Vorschau fehlt."))?,
                )
            }
            _ => return Err(Error::bad("Ungültige Importdaten.")),
        }
    }
    let index = manifest.ok_or_else(|| Error::bad("Bestandsindex fehlt."))?;
    app.transaction(true, move |db| import_index(db, index, files, preview))
        .await
        .map(Json)
}

// Anwendungsdaten enthalten niemals verwendbare Serverpfade. Aus den Namen
// werden nur die zugehörigen Uploads ausgewählt. cli::migrate prüft Bildhashes.
fn import_index(
    db: &Connection,
    mut index: Value,
    mut files: BTreeMap<String, axum::body::Bytes>,
    preview: Option<String>,
) -> Result<Value> {
    let dir = tempfile::tempdir()?;
    let token = hex::encode(Sha256::digest(serde_json::to_vec(&index)?));
    let photos = index
        .get_mut("fotos")
        .and_then(Value::as_object_mut)
        .ok_or_else(|| Error::bad("Fotoliste fehlt."))?;
    for (n, p) in photos.values_mut().enumerate() {
        let key = p["pfad"]
            .as_str()
            .unwrap_or("")
            .rsplit(['/', '\\'])
            .next()
            .unwrap_or("");
        let file = files
            .remove(key)
            .ok_or_else(|| Error::bad("Foto aus dem Index fehlt."))?;
        let name = format!("bild-{n}");
        std::fs::write(dir.path().join(&name), file)?;
        p["pfad"] = name.into();
    }
    check(files.is_empty(), "Nicht zugeordnete Bilder.")?;
    let path = dir.path().join("index.json");
    std::fs::write(&path, serde_json::to_vec(&index)?)?;
    if let Some(approval) = preview {
        if approval != token {
            return Err(Error::new(409, "Geänderten Index erneut prüfen."));
        }
        let backup = draft::backup(db)?;
        let result = cli::migrate(db, &path)?;
        Ok(json!({"ergebnis":result,"sicherung":backup}))
    } else {
        db.execute_batch("SAVEPOINT erstimport")?;
        let result = cli::migrate(db, &path)?;
        db.execute_batch("ROLLBACK TO erstimport; RELEASE erstimport")?;
        Ok(json!({"vorschau":token,"ergebnis":result}))
    }
}
