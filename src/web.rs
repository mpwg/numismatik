// SPDX-License-Identifier: AGPL-3.0-or-later
#[path = "access.rs"]
mod access;
#[path = "openapi.rs"]
mod openapi;
#[path = "operations.rs"]
mod operations;
#[path = "reports.rs"]
mod reports;
#[path = "snapshots.rs"]
mod snapshots;
use crate::{Error, Result, check, cli, connect, listen, photo, store};
use access::Role;
use axum::{
    Json, Router,
    body::{Body, Bytes},
    extract::{ConnectInfo, DefaultBodyLimit, Multipart, Path, Request, State},
    http::{HeaderMap, HeaderValue, Method, StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, patch, post},
};
use rusqlite::{Connection, TransactionBehavior};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    env,
    io::{Seek, Write},
    net::{IpAddr, SocketAddr},
    path::PathBuf,
    sync::Arc,
};
use tokio::sync::Semaphore;
use tokio_util::io::ReaderStream;
use tower_http::compression::{
    CompressionLayer, CompressionLevel, Predicate,
    predicate::{NotForContentType, SizeAbove},
};

#[derive(Clone)]
pub(crate) struct App {
    pub db: PathBuf,
    pub proxy: Option<IpAddr>,
    pub origin: Option<String>,
    pub processing: Arc<Semaphore>,
    pub uploads: Arc<Semaphore>,
    pub reports: Arc<Semaphore>,
    pub snapshots: Arc<snapshots::Snapshots>,
}
impl IntoResponse for Error {
    fn into_response(self) -> Response {
        let status = StatusCode::from_u16(self.status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
        (status, Json(json!({"error":self.message}))).into_response()
    }
}

fn authorised(state: &App, req: &Request, peer: IpAddr) -> bool {
    let get = |key: &str| req.headers().get(key).and_then(|v| v.to_str().ok());
    if req.uri().path() == "/health" && peer.is_loopback() {
        return true;
    }
    // Only the TCP peer can vouch for a request. Never accept forwarded IP headers.
    if state.proxy.is_some_and(|p| p != peer) {
        return false;
    }
    let host = get("host").unwrap_or("");
    let expected = match &state.origin {
        Some(origin) if origin.strip_prefix("https://") == Some(host) => origin.to_owned(),
        None if state.proxy.is_none()
            && host
                .parse::<axum::http::uri::Authority>()
                .is_ok_and(|h| matches!(h.host(), "localhost" | "127.0.0.1" | "[::1]")) =>
        {
            format!("http://{host}")
        }
        _ => return false,
    };
    matches!(req.method(), &Method::GET | &Method::HEAD)
        || (get("x-numismatik") == Some("1")
            && get("origin").is_none_or(|o| o == expected)
            && get("sec-fetch-site") != Some("cross-site"))
}
const POLICY: &str = "default-src 'self'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";

async fn boundary(
    State(state): State<App>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    mut req: Request,
    next: Next,
) -> Response {
    let start = std::time::Instant::now();
    let api = req.uri().path().starts_with("/api/");
    let mut res = if authorised(&state, &req, peer.ip()) {
        let local =
            state.proxy.is_none() || (req.uri().path() == "/health" && peer.ip().is_loopback());
        match access::identify(&req, local) {
            Ok(role) => {
                req.extensions_mut().insert(role);
                next.run(req).await
            }
            Err(error) => error.into_response(),
        }
    } else {
        Error::new(403, "Kein Zugriff.").into_response()
    };
    // Auch Ablehnungen der Axum-Extraktoren als stabiles JSON liefern.
    if api
        && (res.status().is_client_error() || res.status().is_server_error())
        && !res
            .headers()
            .get(header::CONTENT_TYPE)
            .is_some_and(|v| v == "application/json")
    {
        let status = res.status();
        let allow = res.headers().get(header::ALLOW).cloned();
        let reason = match status {
            StatusCode::UNSUPPORTED_MEDIA_TYPE => "Falscher Inhaltstyp.",
            StatusCode::PAYLOAD_TOO_LARGE => "Anfrage zu groß.",
            StatusCode::METHOD_NOT_ALLOWED => "Diese Methode ist hier nicht erlaubt.",
            _ => "Ungültige Anfrage.",
        };
        res = Error::new(status.as_u16(), reason).into_response();
        if let Some(methods) = allow {
            res.headers_mut().insert(header::ALLOW, methods);
        }
    }
    if api {
        let duration = format!("app;dur={:.1}", start.elapsed().as_secs_f64() * 1000.);
        if let Ok(value) = HeaderValue::try_from(duration) {
            res.headers_mut().insert("server-timing", value);
        }
    }
    res.headers_mut()
        .entry(header::CONTENT_SECURITY_POLICY)
        .or_insert(HeaderValue::from_static(POLICY));
    // Nur ein erfolgreich ausgeliefertes, unveränderliches Programm-Asset
    // trägt selbst eine Cache-Regel. Ablehnungen bleiben immer privat.
    res.headers_mut()
        .entry(header::CACHE_CONTROL)
        .or_insert(HeaderValue::from_static("private, no-store"));
    for (name, value) in [
        ("referrer-policy", "no-referrer"),
        ("x-frame-options", "DENY"),
        ("x-content-type-options", "nosniff"),
    ] {
        res.headers_mut()
            .insert(name, HeaderValue::from_static(value));
    }
    res
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T> + Send + 'static,
) -> Result<T> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|_| Error::new(500, "Auftrag fehlgeschlagen."))?
}
// Eingehende Daten, Dekodierung und QuickJS dürfen einander nicht blockieren.
// Teure Jobs behalten ihr Permit auch nach Abbruch der HTTP-Verbindung.
async fn slot(queue: &Arc<Semaphore>) -> Result<tokio::sync::OwnedSemaphorePermit> {
    let busy = || Error::new(503, "Verarbeitung belegt. Bitte später erneut versuchen.");
    tokio::time::timeout(
        std::time::Duration::from_secs(10),
        queue.clone().acquire_owned(),
    )
    .await
    .map_err(|_| busy())?
    .map_err(|_| busy())
}

async fn receive<T>(input: impl Future<Output = Result<T>>) -> Result<T> {
    tokio::time::timeout(std::time::Duration::from_secs(180), input)
        .await
        .map_err(|_| Error::new(408, "Zeitlimit für die Übertragung überschritten."))?
}

impl App {
    // Die erste Seite nach dem Dienststart und nach einer Schreibserie
    // vorbereiten. Andere Prozesse dürfen jederzeit in dieselbe DB schreiben,
    // deshalb prüft der Cache jede Anfrage gegen den SQLite-Stand.
    fn prepare_views(&self) {
        let state = self.clone();
        tokio::spawn(async move {
            let Ok(permit) = state.reports.clone().try_acquire_owned() else {
                return;
            };
            let warm = state.clone();
            let ready = blocking(move || {
                let _permit = permit;
                warm.snapshots.start(&warm.db)?;
                warm.snapshots.get(&warm.db, false)?;
                Ok(())
            })
            .await;
            if ready.is_ok()
                && let Ok(permit) = state.processing.clone().try_acquire_owned()
            {
                let _ = blocking(move || {
                    let _permit = permit;
                    state.snapshots.pictures(&state.db)
                })
                .await;
            }
        });
    }

    async fn transaction<T: Send + 'static>(
        &self,
        write: bool,
        op: impl FnOnce(&Connection) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        let path = self.db.clone();
        let reply = blocking(move || {
            let mut db = connect(&path)?;
            let behavior = if write {
                TransactionBehavior::Immediate
            } else {
                TransactionBehavior::Deferred
            };
            let tx = db.transaction_with_behavior(behavior)?;
            let result = op(&tx)?;
            tx.commit()?;
            Ok(result)
        })
        .await?;
        if write {
            self.prepare_views();
        }
        Ok(reply)
    }
}

async fn health(State(app): State<App>) -> Result<Json<Value>> {
    app.transaction(false, |db| {
        db.query_one("SELECT EXISTS(SELECT 1 FROM batches)", [], |_| Ok(()))?;
        Ok(Json(json!({"ok":true})))
    })
    .await
}
enum View {
    Full,
    Catalog,
    Start,
    Pictures,
}

async fn snapshot(app: App, headers: HeaderMap, view: View) -> Result<Response> {
    let data = blocking(move || match view {
        View::Full => app.snapshots.get(&app.db, true),
        View::Catalog => app.snapshots.get(&app.db, false),
        View::Start => app.snapshots.start(&app.db),
        View::Pictures => app.snapshots.pictures(&app.db),
    })
    .await?;
    // Browser bieten gzip meist ohne Gewichtung an. Andere Formen verhandelt
    // wie bei den übrigen Routen die äußere Kompressionsschicht.
    let gzip = data.raw.len() >= 512
        && headers
            .get_all(header::ACCEPT_ENCODING)
            .iter()
            .filter_map(|h| h.to_str().ok())
            .flat_map(|v| v.split(','))
            .any(|coding| coding.trim().eq_ignore_ascii_case("gzip"));
    let mut response = (
        [
            (header::CONTENT_TYPE, "application/json"),
            (header::VARY, "Accept-Encoding"),
        ],
        if gzip { data.gzip } else { data.raw },
    )
        .into_response();
    if gzip {
        response
            .headers_mut()
            .insert(header::CONTENT_ENCODING, HeaderValue::from_static("gzip"));
    }
    Ok(response)
}

async fn catalog(State(app): State<App>, headers: HeaderMap) -> Result<Response> {
    snapshot(app, headers, View::Full).await
}

async fn index(State(app): State<App>, headers: HeaderMap) -> Result<Response> {
    snapshot(app, headers, View::Catalog).await
}

async fn scoped(app: App, id: String, scope: store::Scope) -> Result<Json<Value>> {
    app.transaction(false, move |db| store::scoped_view(db, &id, scope))
        .await
        .map(Json)
}

async fn coin_view(State(app): State<App>, Path(id): Path<String>) -> Result<Json<Value>> {
    app.transaction(false, move |db| store::coin_view(db, &id))
        .await
        .map(Json)
}

async fn specimen(State(app): State<App>, Path(id): Path<String>) -> Result<Json<Value>> {
    app.transaction(false, move |db| {
        let number = store::coin_number(&id)?;
        let coin = store::coins(db, Some(number))?
            .pop()
            .filter(|c| c["id"] == id)
            .ok_or_else(|| Error::new(404, "Münze fehlt."))?;
        let issue: String = db.query_one(
            "SELECT details FROM types WHERE id=?",
            [coin["typ"].as_str()],
            |r| r.get(0),
        )?;
        Ok(Json(
            json!({"muenze":coin,"ausgabe":serde_json::from_str::<Value>(&issue)?}),
        ))
    })
    .await
}

async fn one_list(State(app): State<App>, Path(id): Path<String>) -> Result<Json<Value>> {
    app.transaction(false, move |db| listen::one(db, &id))
        .await
        .map(Json)
}

async fn lists(State(app): State<App>) -> Result<Json<Value>> {
    app.transaction(false, listen::all).await.map(Json)
}
async fn create_list(State(app): State<App>, Json(data): Json<Value>) -> Result<Json<Value>> {
    app.transaction(true, move |db| listen::create(db, &data))
        .await
        .map(Json)
}
async fn edit_list(
    State(app): State<App>,
    Path(id): Path<String>,
    method: Method,
    Json(data): Json<Value>,
) -> Result<Json<Value>> {
    app.transaction(true, move |db| {
        if method == Method::DELETE {
            listen::remove(db, &id, &data)
        } else {
            listen::change(db, &id, &data)
        }
    })
    .await
    .map(Json)
}
async fn edit_entry(
    State(app): State<App>,
    Path((id, item)): Path<(String, String)>,
    method: Method,
    Json(data): Json<Value>,
) -> Result<Json<Value>> {
    app.transaction(true, move |db| {
        listen::entry(db, &id, &item, &data, method == Method::DELETE)
    })
    .await
    .map(Json)
}
async fn series(State(app): State<App>) -> Result<Json<Value>> {
    app.transaction(false, |db| {
        let series = store::batches(db, None)?;
        let boxes = store::box_rows(db, None)?;
        Ok(Json(json!({"serien": series, "alben": boxes})))
    })
    .await
}
async fn edit(
    State(app): State<App>,
    Path(id): Path<String>,
    Json(data): Json<Value>,
) -> Result<Json<Value>> {
    app.transaction(true, move |db| {
        Ok(Json(json!({"muenze":store::change(db,&id,&data)?})))
    })
    .await
}
async fn edit_count(
    State(app): State<App>,
    Path(id): Path<String>,
    Json(data): Json<Value>,
) -> Result<Json<Value>> {
    app.transaction(true, move |db| {
        let series = store::change_count(db, &id, &data)?;
        Ok(Json(json!({"serie": series})))
    })
    .await
}
async fn read_draft(State(app): State<App>, Path(id): Path<String>) -> Result<Json<Value>> {
    app.transaction(false, move |db| {
        let mut data = crate::draft::read(db, &id)?;
        if data["serie"]["status"] == "offen" {
            data["ausgaben"] = store::issues(db)?;
        }
        Ok(data)
    })
    .await
    .map(Json)
}
async fn save_draft(
    State(app): State<App>,
    Path(id): Path<String>,
    Json(data): Json<Value>,
) -> Result<Json<Value>> {
    app.transaction(true, move |db| {
        crate::draft::run(db, &id, "speichern", &data)
    })
    .await
    .map(Json)
}
async fn apply(
    State(app): State<App>,
    Path((id, action)): Path<(String, String)>,
    Json(data): Json<Value>,
) -> Result<Json<Value>> {
    app.transaction(true, move |db| crate::draft::run(db, &id, &action, &data))
        .await
        .map(Json)
}
async fn upload(State(app): State<App>, mut form: Multipart) -> Result<(StatusCode, Json<Value>)> {
    let _upload = slot(&app.uploads).await?;
    let (fields, raw) = receive(async {
        let mut fields = json!({});
        let mut images = Vec::new();
        let mut visited = std::collections::BTreeSet::new();
        let mut total = 0;
        while let Some(mut item) = form
            .next_field()
            .await
            .map_err(|e| Error::new(e.status().as_u16(), "Ungültige oder zu große Bildserie."))?
        {
            let name = item.name().unwrap_or("").to_owned();
            check(
                name == "detail" || visited.insert(name.clone()),
                "Doppeltes Eingabefeld.",
            )?;
            let image = matches!(name.as_str(), "vorn" | "hinten" | "detail");
            let filename = item
                .file_name()
                .unwrap_or("")
                .rsplit(['/', '\\'])
                .next()
                .unwrap_or("")
                .chars()
                .take(200)
                .collect::<String>();
            let mut buf = Vec::new();
            while let Some(chunk) = item.chunk().await.map_err(|e| {
                Error::new(e.status().as_u16(), "Datei konnte nicht gelesen werden.")
            })? {
                total += chunk.len();
                if buf.len() + chunk.len() > if image { 30 * 1024 * 1024 } else { 8192 }
                    || total > 120 * 1024 * 1024
                {
                    return Err(Error::new(
                        413,
                        "Datei zu groß. Höchstens 30 MiB je Bild und 120 MiB insgesamt.",
                    ));
                }
                buf.extend_from_slice(&chunk);
            }
            if image {
                check(
                    name != "detail" || images.iter().filter(|(k, _, _)| k == "detail").count() < 4,
                    "Höchstens vier Detailaufnahmen.",
                )?;
                images.push((name, buf, filename));
            } else {
                check(
                    matches!(
                        name.as_str(),
                        "album"
                            | "name"
                            | "art"
                            | "modus"
                            | "notiz"
                            | "anzahl"
                            | "blatt"
                            | "wiederaufnahme"
                            | "version"
                    ),
                    "Unerwartetes Eingabefeld.",
                )?;
                let text =
                    String::from_utf8(buf).map_err(|_| Error::bad("Ungültiges Textfeld."))?;
                fields[&name] = match name.as_str() {
                    "anzahl" if text.is_empty() => Value::Null,
                    "anzahl" | "blatt" | "version" => json!(
                        text.parse::<u32>()
                            .map_err(|_| Error::bad("Ungültige Zahl."))?
                    ),
                    _ => Value::String(text),
                };
            }
        }
        Ok((fields, images))
    })
    .await?;
    let permit = slot(&app.processing).await?;
    let images = blocking(move || {
        let _permit = permit;
        raw.into_iter()
            .map(|(name, data, filename)| Ok((name, photo::picture(data, &filename)?)))
            .collect::<Result<Vec<_>>>()
    })
    .await?;
    app.transaction(true, move |db| {
        let uid = store::new_batch(db, &fields, &images)?;
        Ok((
            StatusCode::CREATED,
            Json(json!({"serie":store::one_batch(db,&uid)?})),
        ))
    })
    .await
}
async fn thumbnail(State(app): State<App>, Path(id): Path<String>) -> Result<Response> {
    let raw = app
        .transaction(false, move |db| crate::thumbnails::read(db, &id))
        .await?;
    Ok(([(header::CONTENT_TYPE, "image/jpeg")], raw).into_response())
}

async fn image(app: App, id: String, small: bool) -> Result<Response> {
    let sql = if small {
        "SELECT avif FROM previews WHERE id=?"
    } else {
        "SELECT avif FROM files WHERE id=?"
    };
    let raw: Vec<u8> = app
        .transaction(false, move |db| {
            use rusqlite::OptionalExtension;
            db.query_one(sql, [id], |row| row.get(0))
                .optional()?
                .ok_or_else(|| Error::new(404, "Bild fehlt."))
        })
        .await?;
    Ok(([(header::CONTENT_TYPE, "image/avif")], raw).into_response())
}
async fn export(State(app): State<App>, Path(id): Path<String>) -> Result<Response> {
    check(
        id.len() == 32 && id.bytes().all(|c| c.is_ascii_hexdigit()),
        "Ungültige Serienkennung.",
    )?;
    let filename = format!("attachment; filename=serie-{id}.tar.gz");
    let file = app
        .transaction(false, move |db| {
            let mut f = tempfile::tempfile()?;
            cli::bundle(db, &id, &mut f)?;
            f.flush()?;
            f.rewind()?;
            Ok(f)
        })
        .await?;
    let stream = ReaderStream::new(tokio::fs::File::from_std(file));
    Ok((
        [
            (header::CONTENT_TYPE, "application/gzip"),
            (header::CONTENT_DISPOSITION, filename.as_str()),
        ],
        Body::from_stream(stream),
    )
        .into_response())
}

const ASSETS: &[(&str, &[u8])] = &[
    (
        "/navigation.js",
        include_bytes!(concat!(env!("OUT_DIR"), "/navigation.js")),
    ),
    (
        "/labels.js",
        include_bytes!(concat!(env!("OUT_DIR"), "/labels.js")),
    ),
    (
        "/export.js",
        include_bytes!(concat!(env!("OUT_DIR"), "/export.js")),
    ),
    (
        "/aufnahme/zuordnung.js",
        include_bytes!(concat!(env!("OUT_DIR"), "/aufnahme/zuordnung.js")),
    ),
    (
        "/orte.js",
        include_bytes!(concat!(env!("OUT_DIR"), "/pages/orte.js")),
    ),
    (
        "/navigation.css",
        include_bytes!("../public/navigation.css"),
    ),
    ("/orte.css", include_bytes!("../public/orte.css")),
    ("/archiv.css", include_bytes!("../public/archiv.css")),
    ("/listen.css", include_bytes!("../public/listen.css")),
    (
        "/aufnahme/aufnahme.css",
        include_bytes!("../public/aufnahme/aufnahme.css"),
    ),
    (
        "/werte.js",
        include_bytes!(concat!(env!("OUT_DIR"), "/werte.js")),
    ),
    (
        "/suche.js",
        include_bytes!(concat!(env!("OUT_DIR"), "/suche.js")),
    ),
    (
        "/api.js",
        include_bytes!(concat!(env!("OUT_DIR"), "/api.js")),
    ),
    (
        "/dom.js",
        include_bytes!(concat!(env!("OUT_DIR"), "/dom.js")),
    ),
    (
        "/katalog.js",
        include_bytes!(concat!(env!("OUT_DIR"), "/katalog.js")),
    ),
    (
        "/listen.js",
        include_bytes!(concat!(env!("OUT_DIR"), "/listen.js")),
    ),
    (
        "/archiv.js",
        include_bytes!(concat!(env!("OUT_DIR"), "/pages/archiv.js")),
    ),
    (
        "/aufnahme/aufnahme.js",
        include_bytes!(concat!(env!("OUT_DIR"), "/pages/aufnahme/aufnahme.js")),
    ),
];

fn asset_path(path: &str, content: &[u8]) -> String {
    format!("/static/{}{path}", hex::encode(Sha256::digest(content)))
}

fn page(template: &str) -> axum::routing::MethodRouter<App> {
    let mut html = template
        .replace("{{navigation}}", include_str!("../public/navigation.html"))
        .replace("{{version}}", env!("CARGO_PKG_VERSION"))
        .replace("{{repository}}", env!("CARGO_PKG_REPOSITORY"));
    for &(path, content) in ASSETS {
        let quoted = format!("\"{path}\"");
        if html.contains(&quoted) {
            html = html.replace(&quoted, &format!("\"{}\"", asset_path(path, content)));
        }
    }
    // WebKit verwendet Fetch-Preloads mit no-store nicht zuverlässig wieder.
    // Das statische Startmodul fordert die Daten schon beim Lesen des Kopfs an.
    // Ausschließlich dieser unveränderte Build darf als Inline-Skript laufen.
    use base64::prelude::*;
    let script = concat!(
        "(()=>{",
        include_str!(concat!(env!("OUT_DIR"), "/pages/start.js")),
        "})();"
    );
    let hash = BASE64_STANDARD.encode(Sha256::digest(script.as_bytes()));
    let policy =
        HeaderValue::try_from(format!("{POLICY}; script-src 'self' 'sha256-{hash}'")).unwrap();
    let start = Bytes::from(
        html.replace("<title>", &format!("<script>{script}</script><title>"))
            .replace(
                r#"<script type="module" src="#,
                r#"<script type="module" fetchpriority="low" src="#,
            ),
    );
    let html = Bytes::from(html);
    get(move |uri: axum::http::Uri| {
        let response =
            if matches!(uri.path(), "/" | "/muenzen" | "/index.html") && uri.query().is_none() {
                (
                    [(header::CONTENT_SECURITY_POLICY, policy.clone())],
                    axum::response::Html(start.clone()),
                )
                    .into_response()
            } else {
                axum::response::Html(html.clone()).into_response()
            };
        async move { response }
    })
}

async fn missing(uri: axum::http::Uri) -> Response {
    if uri.path().starts_with("/api/") {
        Error::new(404, "API-Pfad fehlt.").into_response()
    } else {
        (
            StatusCode::NOT_FOUND,
            axum::response::Html(concat!(
                "<!doctype html><html lang=de><meta charset=utf-8><title>Seite fehlt</title>",
                "<h1>Seite nicht gefunden</h1><a href=/muenzen>Zum Archiv</a>"
            )),
        )
            .into_response()
    }
}

async fn session(axum::Extension(role): axum::Extension<Role>) -> Json<Value> {
    Json(json!({"rolle":role}))
}

async fn status(State(app): State<App>) -> Result<Json<Value>> {
    app.transaction(false, cli::status).await.map(Json)
}

async fn backup(State(app): State<App>) -> Result<Json<Value>> {
    app.transaction(false, |db| {
        Ok(Json(json!({"sicherung":crate::draft::backup(db)?})))
    })
    .await
}

fn step(action: &'static str) -> axum::routing::MethodRouter<App> {
    post(
        move |state: State<App>, Path(id): Path<String>, data: Json<Value>| {
            apply(state, Path((id, action.to_owned())), data)
        },
    )
}

pub(crate) fn router(state: App) -> Router {
    let catalog_page = page(include_str!("../public/index.html"));
    let intake_page = page(include_str!("../public/aufnahme/index.html"));
    let mut routes = Router::new()
        .route("/", catalog_page.clone())
        .route("/index.html", catalog_page.clone())
        .route("/aufnahme", intake_page.clone())
        .route("/aufnahme/", intake_page.clone())
        .route("/aufnahme/index.html", intake_page.clone())
        .route("/health", get(health))
        .route("/api/bestand", get(catalog))
        .route("/api/listen", get(lists).post(create_list))
        .route("/api/listen/{id}", patch(edit_list).delete(edit_list))
        .route(
            "/api/listen/{id}/{eintrag}",
            patch(edit_entry).delete(edit_entry),
        )
        .route("/api/muenzen/{id}", patch(edit))
        .route(
            "/api/fotos/{id}",
            get(|State(a), Path(id)| image(a, id, false)),
        )
        .route(
            "/api/vorschau/{id}",
            get(|State(a), Path(id)| image(a, id, true)),
        )
        .route(
            "/api/serien",
            get(series)
                .post(upload)
                .layer(DefaultBodyLimit::max(120 * 1024 * 1024)),
        )
        .route("/api/serien/{id}", patch(edit_count))
        .route("/api/serien/{id}/entwurf", get(read_draft).post(save_draft))
        .route("/api/serien/{id}/export", get(export))
        .route("/api/serien/{id}/{action}", post(apply));
    for path in [
        "/vergleich",
        "/muenzen",
        "/muenzen/{id}",
        "/serien",
        "/fotos",
        "/blaetter",
        "/pruefliste",
        "/checklisten",
        "/checklisten/{id}",
        "/begutachtung",
        "/werte",
    ] {
        routes = routes.route(path, catalog_page.clone());
    }
    for path in [
        "/aufnahmen",
        "/aufnahmen/neu",
        "/aufnahmen/{id}",
        "/aufnahmen/{id}/entwurf",
        "/belege/{id}",
    ] {
        routes = routes.route(path, intake_page.clone());
    }
    routes = routes
        .route("/api/v1/openapi.json", get(openapi::document))
        .route("/api/v1/sitzung", get(session))
        .route("/api/v1/bestand", get(catalog))
        .route("/api/v1/katalog", get(index))
        .route(
            "/api/v1/start",
            get(|State(a), h: HeaderMap| snapshot(a, h, View::Start)),
        )
        .route(
            "/api/v1/startbilder",
            get(|State(a), h: HeaderMap| snapshot(a, h, View::Pictures)),
        )
        .route("/api/v1/miniaturen/{id}", get(thumbnail))
        .route("/api/v1/muenzen/{id}/ansicht", get(coin_view))
        .route(
            "/api/v1/fotos/{id}/ansicht",
            get(|State(a), Path(id)| scoped(a, id, store::Scope::Photo)),
        )
        .route(
            "/api/v1/aufbewahrung/{id}/ansicht",
            get(|State(a), Path(id)| scoped(a, id, store::Scope::Box)),
        )
        .route(
            "/api/v1/bereiche/{id}/ansicht",
            get(|State(a), Path(id)| scoped(a, id, store::Scope::Area)),
        )
        .route("/api/v1/checklisten", get(lists).post(create_list))
        .route(
            "/api/v1/checklisten/{id}",
            get(one_list).patch(edit_list).delete(edit_list),
        )
        .route(
            "/api/v1/checklisten/{id}/{eintrag}",
            patch(edit_entry).delete(edit_entry),
        )
        .route("/api/v1/muenzen/{id}", get(specimen).patch(edit))
        .route(
            "/api/v1/fotos/{id}",
            get(|State(a), Path(id)| image(a, id, false)),
        )
        .route(
            "/api/v1/vorschau/{id}",
            get(|State(a), Path(id)| image(a, id, true)),
        )
        .route(
            "/api/v1/aufnahmen",
            get(series)
                .post(upload)
                .layer(DefaultBodyLimit::max(120 * 1024 * 1024)),
        )
        .route("/api/v1/aufnahmen/{id}", get(read_draft).patch(edit_count))
        .route(
            "/api/v1/aufnahmen/{id}/entwurf",
            get(read_draft).post(save_draft),
        )
        .route("/api/v1/aufnahmen/{id}/export", get(export))
        .route("/api/v1/aufnahmen/{id}/pruefen", step("pruefen"))
        .route("/api/v1/aufnahmen/{id}/uebernehmen", step("uebernehmen"))
        .route("/api/v1/verwaltung/integritaet", get(status))
        .route("/api/v1/verwaltung/sicherungen", post(backup))
        .fallback(missing)
        .merge(operations::routes())
        .route("/api/v1/serien", get(reports::series))
        .route("/api/v1/werte", get(reports::sources))
        .route("/api/v1/muenzen", get(reports::list))
        .route("/api/v1/muenzen/{id}/bewertung", get(reports::value))
        .route("/api/v1/export.csv", get(reports::csv))
        .route("/api/v1/begutachtung", get(reports::review));
    let place_page = page(include_str!("../public/orte.html"));
    for path in [
        "/aufbewahrung",
        "/aufbewahrung/{id}",
        "/bereiche/{id}",
        "/fotos/{id}",
        "/verwaltung",
        "/verwaltung/sicherungen",
        "/verwaltung/erstimport",
        "/verwaltung/integritaet",
    ] {
        routes = routes.route(path, place_page.clone());
    }
    for &(path, content) in ASSETS {
        let mime = if path.ends_with(".css") {
            "text/css; charset=utf-8"
        } else {
            "text/javascript; charset=utf-8"
        };
        routes = routes.route(
            &asset_path(path, content),
            get(move || async move {
                (
                    [
                        (header::CONTENT_TYPE, mime),
                        (
                            header::CACHE_CONTROL,
                            "private, max-age=31536000, immutable",
                        ),
                    ],
                    content,
                )
            }),
        );
        routes = routes.route(
            path,
            get(move || async move { ([(header::CONTENT_TYPE, mime)], content) }),
        );
    }
    routes
        .layer(DefaultBodyLimit::max(4 * 1024 * 1024))
        .layer(
            CompressionLayer::new()
                .gzip(true)
                .quality(CompressionLevel::Precise(4))
                .compress_when(
                    SizeAbove::new(512)
                        .and(NotForContentType::IMAGES)
                        .and(NotForContentType::const_new("application/gzip")),
                ),
        )
        .layer(middleware::from_fn_with_state(state.clone(), boundary))
        .with_state(state)
}

pub async fn serve(db: PathBuf) -> Result<()> {
    let proxy = env::var("TRUSTED_PROXY")
        .ok()
        .map(|p| p.parse())
        .transpose()
        .map_err(|_| Error::bad("Ungültige Proxy-Adresse."))?;
    let origin = env::var("PUBLIC_ORIGIN")
        .ok()
        .map(|v| v.trim_end_matches('/').to_owned());
    check(
        proxy.is_some() == origin.is_some()
            && origin.as_ref().is_none_or(|v| {
                v.strip_prefix("https://")
                    .is_some_and(|h| h.parse::<axum::http::uri::Authority>().is_ok())
            }),
        "HTTPS-Ursprung und Proxy-IP gemeinsam konfigurieren.",
    )?;
    let state = App {
        db,
        proxy,
        origin,
        processing: Arc::new(Semaphore::new(1)),
        uploads: Arc::new(Semaphore::new(1)),
        snapshots: Arc::default(),
        reports: Arc::new(Semaphore::new(1)),
    };
    state.prepare_views();
    let app = router(state);
    let addr = env::var("LISTEN").unwrap_or_else(|_| "127.0.0.1:8080".into());
    let listener = tokio::net::TcpListener::bind(addr).await?;
    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(shutdown())
    .await?;
    Ok(())
}
async fn shutdown() {
    #[cfg(unix)]
    {
        if let Ok(mut term) =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        {
            tokio::select! { _=term.recv()=>{},_=tokio::signal::ctrl_c()=>{} }
            return;
        }
    }
    let _ = tokio::signal::ctrl_c().await;
}
