// SPDX-License-Identifier: AGPL-3.0-or-later
use crate::{Error, Result, check, cli, connect, listen, photo, store};
use axum::{
    Json, Router,
    body::Body,
    extract::{ConnectInfo, DefaultBodyLimit, Multipart, Path, Request, State},
    http::{HeaderValue, Method, StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, patch, post},
};
use rusqlite::{Connection, TransactionBehavior};
use serde_json::{Value, json};
use std::{
    env,
    io::{Seek, Write},
    net::{IpAddr, SocketAddr},
    path::PathBuf,
    sync::Arc,
};
use tokio::sync::Semaphore;
use tokio_util::io::ReaderStream;

#[derive(Clone)]
pub(crate) struct App {
    pub db: PathBuf,
    pub proxy: Option<IpAddr>,
    pub origin: Option<String>,
    pub processing: Arc<Semaphore>,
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
async fn boundary(
    State(state): State<App>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    req: Request,
    next: Next,
) -> Response {
    let mut res = if authorised(&state, &req, peer.ip()) {
        next.run(req).await
    } else {
        Error::new(403, "Kein Zugriff.").into_response()
    };
    for (name, value) in [
        ("cache-control", "private, no-store"),
        ("referrer-policy", "no-referrer"),
        ("x-frame-options", "DENY"),
        ("x-content-type-options", "nosniff"),
        (
            "content-security-policy",
            "default-src 'self'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
        ),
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
impl App {
    async fn transaction<T: Send + 'static>(
        &self,
        write: bool,
        op: impl FnOnce(&Connection) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        let path = self.db.clone();
        blocking(move || {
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
        .await
    }
}

async fn health(State(app): State<App>) -> Result<Json<Value>> {
    app.transaction(false, |db| {
        db.query_one("SELECT EXISTS(SELECT 1 FROM batches)", [], |_| Ok(()))?;
        Ok(Json(json!({"ok":true})))
    })
    .await
}
async fn catalog(State(app): State<App>) -> Result<Json<Value>> {
    app.transaction(false, store::collection).await.map(Json)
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
    app.transaction(false,|db|{
        let boxes=store::boxes(db)?;
        Ok(Json(json!({"serien":store::batches(db,None)?,"alben":boxes.as_object().into_iter().flat_map(|m|m.values()).collect::<Vec<_>>()})))
    }).await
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
    let _permit = app
        .processing
        .acquire()
        .await
        .map_err(|_| Error::new(503, "Aufnahme belegt."))?;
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
        while let Some(chunk) = item
            .chunk()
            .await
            .map_err(|e| Error::new(e.status().as_u16(), "Datei konnte nicht gelesen werden."))?
        {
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
                name != "detail" || images.iter().filter(|(k, _)| k == "detail").count() < 4,
                "Höchstens vier Detailaufnahmen.",
            )?;
            let pic = blocking(move || photo::picture(buf, &filename)).await?;
            images.push((name, pic));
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
            let text = String::from_utf8(buf).map_err(|_| Error::bad("Ungültiges Textfeld."))?;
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
    app.transaction(true, move |db| {
        let uid = store::new_batch(db, &fields, &images)?;
        Ok((
            StatusCode::CREATED,
            Json(json!({"serie":store::one_batch(db,&uid)?})),
        ))
    })
    .await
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

macro_rules! files {
    ($($name:literal),+ $(,)?)=>{&[$(($name,include_bytes!(concat!("../",$name)) as &'static [u8])),+]};
}
pub(crate) const SOURCES: &[(&str, &[u8])] = files!(
    ".gitignore",
    ".dockerignore",
    "LICENSE",
    "README.md",
    "AGENTS.md",
    "Dockerfile",
    "compose.yaml",
    "public/index.html",
    "public/archiv.css",
    "public/archiv.ts",
    "public/werte.ts",
    "public/dom.ts",
    "public/katalog.ts",
    "public/listen.ts",
    "public/listen.css",
    "public/suche.ts",
    "tests/suche.test.ts",
    "tests/werte.test.ts",
    "public/aufnahme/index.html",
    "public/aufnahme/aufnahme.css",
    "public/aufnahme/aufnahme.ts",
    "package.json",
    "bun.lock",
    "tsconfig.json",
    "build.rs",
    "renovate.json",
    "Cargo.toml",
    "Cargo.lock",
    "src/cli.rs",
    "src/listen.rs",
    "src/main.rs",
    "src/schema.sql",
    "src/store.rs",
    "src/photo.rs",
    "src/web.rs",
    "src/draft.rs",
    "src/mcp.rs",
    "src/intake.rs",
    "numismatik/SKILL.md",
    "numismatik/import.py",
    "src/tests.rs"
);
async fn source() -> Result<Response> {
    let body = blocking(|| {
        let gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
        let mut tar = tar::Builder::new(gz);
        for &(name, content) in SOURCES {
            let mut h = tar::Header::new_gnu();
            h.set_mode(0o644);
            h.set_size(content.len() as u64);
            h.set_cksum();
            tar.append_data(&mut h, format!("numismatik/{name}"), content)?;
        }
        Ok(tar.into_inner()?.finish()?)
    })
    .await?;
    Ok((
        [
            (header::CONTENT_TYPE, "application/gzip"),
            (
                header::CONTENT_DISPOSITION,
                "attachment; filename=numismatik.tar.gz",
            ),
        ],
        body,
    )
        .into_response())
}

pub(crate) fn router(state: App) -> Router {
    let mut routes = Router::new()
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
        .route("/api/serien/{id}/{action}", post(apply))
        .route("/quelle.tar.gz", get(source));
    let scripts: &[(&str, &[u8])] = &[
        (
            "public/werte.js",
            include_bytes!(concat!(env!("OUT_DIR"), "/werte.js")),
        ),
        (
            "public/suche.js",
            include_bytes!(concat!(env!("OUT_DIR"), "/suche.js")),
        ),
        (
            "public/dom.js",
            include_bytes!(concat!(env!("OUT_DIR"), "/dom.js")),
        ),
        (
            "public/katalog.js",
            include_bytes!(concat!(env!("OUT_DIR"), "/katalog.js")),
        ),
        (
            "public/listen.js",
            include_bytes!(concat!(env!("OUT_DIR"), "/listen.js")),
        ),
        (
            "public/archiv.js",
            include_bytes!(concat!(env!("OUT_DIR"), "/archiv.js")),
        ),
        (
            "public/aufnahme/aufnahme.js",
            include_bytes!(concat!(env!("OUT_DIR"), "/aufnahme/aufnahme.js")),
        ),
    ];
    for &(name, content) in SOURCES.iter().chain(scripts) {
        let Some(path) = name.strip_prefix("public/") else {
            continue;
        };
        let mime = if path.ends_with(".css") {
            "text/css"
        } else if path.ends_with(".js") {
            "text/javascript; charset=utf-8"
        } else if path.ends_with(".html") {
            "text/html; charset=utf-8"
        } else {
            continue;
        };
        let handler = get(move || async move { ([(header::CONTENT_TYPE, mime)], content) });
        if path == "index.html" {
            routes = routes.route("/", handler.clone());
        }
        if path == "aufnahme/index.html" {
            routes = routes
                .route("/aufnahme", handler.clone())
                .route("/aufnahme/", handler.clone());
        }
        routes = routes.route(&format!("/{path}"), handler);
    }
    routes
        .layer(DefaultBodyLimit::max(4 * 1024 * 1024))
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
    let app = router(App {
        db,
        proxy,
        origin,
        processing: Arc::new(Semaphore::new(1)),
    });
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
