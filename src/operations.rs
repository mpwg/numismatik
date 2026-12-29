// SPDX-License-Identifier: AGPL-3.0-or-later
use super::{App, blocking, receive, slot};
use crate::{Error, Result, check, cli, draft, intake, orte, photo, store, zusatzfotos};
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Multipart, Path, Query, State},
    http::header,
    routing::{get, patch, post},
};
use rusqlite::{Connection, OptionalExtension};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;

pub(super) fn routes() -> Router<App> {
    let uploads = Router::new()
        .route("/api/v1/umsortieren", post(reorder))
        .route(
            "/api/v1/muenzen/{id}/zusatzfotos",
            get(extra_photos).post(add_photo),
        )
        .route("/api/v1/verwaltung/erstimport", post(first_import))
        .layer(DefaultBodyLimit::max(120 * 1024 * 1024));
    Router::new()
        .merge(uploads)
        .route("/api/v1/aufbewahrung", get(places).post(create_box))
        .route("/api/v1/aufbewahrung/{id}", get(box_info).patch(edit_box))
        .route("/api/v1/bereiche", get(areas).post(create_area))
        .route("/api/v1/bereiche/{id}", get(area).patch(edit_area))
        .route("/api/v1/muenzen/{id}/ort", post(move_coin))
        .route(
            "/api/v1/muenzen/{id}/zusatzfotos/{eintrag}",
            patch(mark_photo),
        )
        .route("/api/v1/muenzen/{id}/hauptbilder", post(main_pair))
        .route("/api/v1/belege", get(receipts))
        .route("/api/v1/belege/{id}", get(receipt))
        .route("/api/v1/fotos/{id}/ausschnitt", get(crop))
}
type Output = Result<Json<Value>>;
async fn places(State(app): State<App>) -> Output {
    app.read(|db| {
        let counts = store::json_rows(
            db,
            "SELECT json_object('album',coalesce(c.box,a.box),'anzahl',count(*))
             FROM coins c LEFT JOIN areas a ON a.id=c.area GROUP BY coalesce(c.box,a.box)",
            [],
        )?;
        Ok(Json(
            json!({"alben":store::boxes(db)?,"bereiche":orte::areas(db)?,"summen":counts}),
        ))
    })
    .await
}
async fn areas(State(app): State<App>) -> Output {
    app.read(|db| Ok(Json(json!({"bereiche":orte::areas(db)?}))))
        .await
}
async fn receipts(State(app): State<App>) -> Output {
    app.read(orte::receipts).await.map(Json)
}
async fn receipt(State(app): State<App>, Path(id): Path<String>) -> Output {
    app.read(move |db| orte::receipt(db, &id)).await.map(Json)
}
async fn box_info(State(app): State<App>, Path(id): Path<String>) -> Output {
    app.read(move |db| orte::box_info(db, &id)).await.map(Json)
}
async fn area(State(app): State<App>, Path(id): Path<String>) -> Output {
    app.read(move |db| orte::area(db, &id)).await.map(Json)
}
async fn create_box(State(app): State<App>, Json(data): Json<Value>) -> Output {
    app.write(move |db| orte::save_box(db, None, &data))
        .await
        .map(Json)
}
async fn edit_box(
    State(app): State<App>,
    Path(id): Path<String>,
    Json(data): Json<Value>,
) -> Output {
    app.write(move |db| orte::save_box(db, Some(&id), &data))
        .await
        .map(Json)
}
async fn create_area(State(app): State<App>, Json(data): Json<Value>) -> Output {
    app.write(move |db| orte::save_area(db, None, &data))
        .await
        .map(Json)
}
async fn edit_area(
    State(app): State<App>,
    Path(id): Path<String>,
    Json(data): Json<Value>,
) -> Output {
    app.write(move |db| orte::save_area(db, Some(&id), &data))
        .await
        .map(Json)
}
async fn move_coin(
    State(app): State<App>,
    Path(id): Path<String>,
    Json(data): Json<Value>,
) -> Output {
    app.write(move |db| orte::move_coin(db, &id, &data))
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
    let permit = slot(&app.processing).await?;
    let raw: Vec<u8> = app
        .read(move |db| {
            db.query_row("SELECT avif FROM files WHERE id=?", [id], |r| r.get(0))
                .optional()?
                .ok_or_else(|| Error::new(404, "Bild fehlt."))
        })
        .await?;
    let jpeg = blocking(move || {
        let _permit = permit;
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

async fn extra_photos(State(app): State<App>, Path(id): Path<String>) -> Output {
    app.read(move |db| zusatzfotos::history(db, &id))
        .await
        .map(Json)
}

async fn mark_photo(
    State(app): State<App>,
    Path((id, entry)): Path<(String, String)>,
    Json(data): Json<zusatzfotos::Mark>,
) -> Output {
    app.write(move |db| zusatzfotos::mark(db, &id, &entry, data))
        .await
        .map(Json)
}

async fn main_pair(
    State(app): State<App>,
    Path(id): Path<String>,
    Json(data): Json<zusatzfotos::MainPair>,
) -> Output {
    app.write(move |db| zusatzfotos::main_pair(db, &id, data))
        .await
        .map(Json)
}

async fn add_photo(State(app): State<App>, Path(id): Path<String>, mut form: Multipart) -> Output {
    store::coin_number(&id)?;
    let _upload = slot(&app.uploads).await?;
    let (version, topics, raw) = receive(async {
        let mut version = None;
        let mut topics = None;
        let mut images = Vec::new();
        while let Some(item) = form.next_field().await.map_err(invalid)? {
            let name = item.name().unwrap_or("").to_string();
            let data = item.bytes().await.map_err(invalid)?;
            match name.as_str() {
                "version" if version.is_none() && data.len() <= 20 => {
                    version = Some(serde_json::from_slice::<i64>(&data)?);
                }
                "auftraege" if topics.is_none() && data.len() <= 1024 => {
                    topics = Some(serde_json::from_slice::<Vec<String>>(&data)?);
                }
                "vorn" | "hinten" | "rand" | "detail" if images.len() < 2 => {
                    if data.len() > photo::MAX_BYTES {
                        return Err(Error::new(413, "Bild überschreitet 30 MiB."));
                    }
                    images.push((name, data));
                }
                _ => return Err(Error::bad("Ungültiges Feld beim Zusatzfoto.")),
            }
        }
        let version = version
            .filter(|n| *n > 0)
            .ok_or_else(|| Error::bad("Stückversion fehlt."))?;
        Ok((version, topics.unwrap_or_default(), images))
    })
    .await?;
    let permit = slot(&app.processing).await?;
    let images = blocking(move || {
        let _permit = permit;
        raw.into_iter()
            .map(|(name, data)| Ok((name, photo::picture(data.to_vec(), "")?)))
            .collect::<Result<Vec<_>>>()
    })
    .await?;
    app.write(move |db| zusatzfotos::add(db, &id, version, &topics, &images))
        .await
        .map(Json)
}
async fn reorder(State(app): State<App>, mut form: Multipart) -> Output {
    let _upload = slot(&app.uploads).await?;
    let (plan, raw) = receive(async {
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
                    images.push((name, data));
                }
                _ => return Err(Error::bad("Ungültiges Feld beim Umsortieren.")),
            }
        }
        let plan = plan.ok_or_else(|| Error::bad("Auftrag fehlt."))?;
        Ok((plan, images))
    })
    .await?;
    let permit = slot(&app.processing).await?;
    let images = blocking(move || {
        let _permit = permit;
        raw.into_iter()
            .map(|(name, data)| Ok((name, photo::picture(data.to_vec(), "")?)))
            .collect::<Result<Vec<_>>>()
    })
    .await?;
    app.write(move |db| intake::reorder(db, &plan, &images))
        .await
        .map(Json)
}

async fn first_import(State(app): State<App>, mut form: Multipart) -> Output {
    let _upload = slot(&app.uploads).await?;
    let (manifest, files, preview) = receive(async {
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
                "fotos"
                    if !file.is_empty() && body.len() <= photo::MAX_BYTES && files.len() < 1000 =>
                {
                    check(files.insert(file, body).is_none(), "Doppelter Dateiname.")?;
                }
                "vorschau" if preview.is_none() && body.len() == 64 => {
                    preview = Some(
                        String::from_utf8(body.to_vec())
                            .map_err(|_| Error::bad("Vorschau fehlt."))?,
                    )
                }
                _ => return Err(Error::bad("Ungültige Importdaten.")),
            }
        }
        Ok((manifest, files, preview))
    })
    .await?;
    let index = manifest.ok_or_else(|| Error::bad("Bestandsindex fehlt."))?;
    import_upload(&app, index, files, preview).await.map(Json)
}

type Files = BTreeMap<String, axum::body::Bytes>;

async fn import_upload(
    app: &App,
    index: Value,
    files: Files,
    preview: Option<String>,
) -> Result<Value> {
    let permit = slot(&app.processing).await?;
    let (index, files, token, approval, permit) = blocking(move || {
        let token = hex::encode(Sha256::digest(serde_json::to_vec(&index)?));
        let approval = if let Some(preview) = preview {
            if preview != token {
                return Err(Error::new(409, "Geänderten Index erneut prüfen."));
            }
            // Auch bei Wiederholung die tatsächlichen Uploads vergleichen.
            // Die Reihenfolge der Multipart-Felder ist bei benannten Dateien egal.
            let digests: Vec<_> = files
                .iter()
                .map(|(name, raw)| (name, hex::encode(Sha256::digest(raw))))
                .collect();
            Some(intake::Approval::new(
                &token,
                &("erstimport", &token, digests),
            )?)
        } else {
            None
        };
        Ok((index, files, token, approval, permit))
    })
    .await?;
    let prior = approval.clone();
    if let Some(result) = app.read(move |db| check_import(db, prior.as_ref())).await? {
        return Ok(result);
    }
    let (migration, permit) = blocking(move || {
        let migration = prepare_upload(index, files)?;
        Ok((migration, permit))
    })
    .await?;
    app.write(move |db| {
        let _permit = permit;
        import_index(db, migration, token, approval)
    })
    .await
}

// Nach der Konvertierung kann ein paralleler Auftrag bereits gebucht sein.
fn check_import(db: &Connection, approval: Option<&intake::Approval>) -> Result<Option<Value>> {
    if let Some(approval) = approval
        && let Some(result) = approval.receipt(db)?
    {
        return Ok(Some(result));
    }
    cli::require_empty(db)?;
    Ok(None)
}

// Anwendungsdaten enthalten niemals verwendbare Serverpfade. Aus den Namen
// werden nur die zugehörigen Uploads ausgewählt. Die SHA-256-Werte im
// freigegebenen Index werden vor der Buchung von prepare_migration geprüft.
fn prepare_upload(index: Value, mut files: Files) -> Result<cli::Migration> {
    let migration = cli::prepare_migration(index, |name| {
        let key = name.rsplit(['/', '\\']).next().unwrap_or("");
        files
            .remove(key)
            .map(|file| file.to_vec())
            .ok_or_else(|| Error::bad("Foto aus dem Index fehlt."))
    })?;
    check(files.is_empty(), "Nicht zugeordnete Bilder.")?;
    Ok(migration)
}

fn import_index(
    db: &Connection,
    migration: cli::Migration,
    token: String,
    approval: Option<intake::Approval>,
) -> Result<Value> {
    if let Some(approval) = approval {
        if let Some(result) = check_import(db, Some(&approval))? {
            return Ok(result);
        }
        let backup = draft::backup(db)?;
        let result = cli::migrate(db, migration)?;
        let receipt = json!({"ergebnis":result,"sicherung":backup});
        approval.save(db, &receipt)?;
        Ok(receipt)
    } else {
        db.execute_batch("SAVEPOINT erstimport")?;
        let result = cli::migrate(db, migration)?;
        db.execute_batch("ROLLBACK TO erstimport; RELEASE erstimport")?;
        Ok(json!({"vorschau":token,"ergebnis":result}))
    }
}

#[tokio::test]
async fn first_import_binds_uploads_to_preview_and_rechecks_empty_archive() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let app = App {
        db: dir.path().join("test.sqlite3"),
        origin: None,
        proxy: None,
        uploads: tokio::sync::Semaphore::new(2).into(),
        snapshots: Default::default(),
        processing: tokio::sync::Semaphore::new(2).into(),
        reports: tokio::sync::Semaphore::new(2).into(),
    };
    let db = crate::init(&app.db)?;
    let mut index = json!({
        "album":{"id":"TEST","name":"Muster","land":"Testland","stand":"2024-01-01"},
        "ausgaben":{"TEST":{"name":"Mustermünze"}},
        "muenzen":[{
            "id":"M9009","album":"TEST","blatt":2,"reihe":1,"fach":1,"typ":"TEST",
            "fotoVorn":"2v","fotoHinten":"2r","vorn":[30,30,40,0],"hinten":[31,32,41,90]
        }]
    });
    let mut files = BTreeMap::new();
    for (tint, key, path) in [(1, "2v", "album/2v.png"), (2, "2r", r"album\2r.png")] {
        let mut png = std::io::Cursor::new(Vec::new());
        image::RgbImage::from_pixel(64, 64, image::Rgb([tint, 0, 0]))
            .write_to(&mut png, image::ImageFormat::Png)
            .unwrap();
        let image = png.into_inner();
        index["fotos"][key] = json!({
            "pfad":path, "breite":64, "hoehe":64, "sha256":hex::encode(Sha256::digest(&image))
        });
        files.insert(format!("{key}.png"), axum::body::Bytes::from(image));
    }
    let preview = import_upload(&app, index.clone(), files.clone(), None).await?;
    let token = preview["vorschau"].as_str().unwrap().to_string();
    assert_eq!(preview["ergebnis"]["anzahl"], 1);
    cli::require_empty(&db)?;
    assert!(!db.prepare("SELECT 1 FROM operation_receipts")?.exists([])?);

    let mut changed = index.clone();
    changed["album"]["name"] = "Anderes Album".into();
    assert!(matches!(
        import_upload(&app, changed.clone(), files.clone(), Some(token.clone())).await,
        Err(Error { status: 409, .. })
    ));
    let mut switched = files.clone();
    switched.insert("2v.png".into(), files["2r.png"].clone());
    assert!(
        import_upload(&app, index.clone(), switched.clone(), Some(token.clone()))
            .await
            .is_err()
    );

    let confirm = || import_upload(&app, index.clone(), files.clone(), Some(token.clone()));
    let (one, two) = tokio::join!(confirm(), confirm());
    let saved = one?;
    assert_eq!(two?, saved);
    assert_eq!(confirm().await?, saved);
    assert_eq!(preview["ergebnis"], saved["ergebnis"]);
    assert!(
        dir.path()
            .join(saved["sicherung"].as_str().unwrap())
            .is_file()
    );
    for (manifest, photos) in [
        (changed, files.clone()),
        (index.clone(), switched),
        (index.clone(), Files::new()),
    ] {
        let err = import_upload(&app, manifest, photos, Some(token.clone()))
            .await
            .unwrap_err();
        assert_eq!(err.status, 409);
    }
    assert_eq!(
        import_upload(&app, index, files, None)
            .await
            .unwrap_err()
            .status,
        409
    );
    assert_eq!(
        db.query_one("SELECT count(*) FROM operation_receipts", [], |row| row
            .get::<_, i64>(0))?,
        1
    );
    assert_eq!(
        std::fs::read_dir(dir.path())?
            .flatten()
            .filter(|entry| entry
                .file_name()
                .to_string_lossy()
                .starts_with("sicherung-"))
            .count(),
        1
    );
    Ok(())
}
