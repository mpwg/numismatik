// SPDX-License-Identifier: AGPL-3.0-or-later
//! API-Tests ohne Netzwerkzugriff und mit neu erzeugten Testdaten.

use crate::web::{self, App};
use axum::{
    Router,
    body::{Body, to_bytes},
    extract::ConnectInfo,
    http::{Request, StatusCode, request::Builder},
    response::Response,
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{io::Cursor, net::SocketAddr, sync::Arc};
use tempfile::TempDir;
use tokio::sync::Semaphore;
use tower::ServiceExt;

const PREVIOUS_SCHEMA: &str = r#"CREATE TABLE IF NOT EXISTS containers (
 id TEXT PRIMARY KEY COLLATE NOCASE,
 name TEXT NOT NULL, kind TEXT NOT NULL, country TEXT NOT NULL DEFAULT '',
 updated TEXT NOT NULL DEFAULT (date('now'))
) STRICT;
CREATE TABLE IF NOT EXISTS batches (
 id TEXT PRIMARY KEY, box TEXT NOT NULL REFERENCES containers(id),
 sheet INTEGER NOT NULL CHECK(sheet>=1), mode TEXT NOT NULL, notes TEXT NOT NULL,
 expected INTEGER, created TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 finished TEXT, receipt TEXT UNIQUE,
 UNIQUE(box,sheet)
) STRICT;
CREATE TABLE IF NOT EXISTS pictures (
 id TEXT PRIMARY KEY, box TEXT NOT NULL REFERENCES containers(id),
 batch TEXT REFERENCES batches(id), side TEXT NOT NULL,
 width INTEGER NOT NULL, height INTEGER NOT NULL,
 digest TEXT NOT NULL UNIQUE, extension TEXT NOT NULL, provenance TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS files (
 id TEXT PRIMARY KEY REFERENCES pictures(id), avif BLOB NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS types (
 id TEXT PRIMARY KEY, details TEXT NOT NULL CHECK(json_valid(details))
) STRICT;
CREATE TABLE IF NOT EXISTS coins (
 num INTEGER PRIMARY KEY AUTOINCREMENT, batch TEXT NOT NULL REFERENCES batches(id),
 row_no INTEGER NOT NULL, pocket INTEGER NOT NULL, position TEXT NOT NULL,
 type_id TEXT NOT NULL REFERENCES types(id),
 front TEXT NOT NULL REFERENCES pictures(id), back TEXT REFERENCES pictures(id),
 details TEXT NOT NULL CHECK(json_valid(details)), version INTEGER NOT NULL DEFAULT 1,
 UNIQUE(batch,row_no,pocket,position)
) STRICT;
CREATE INDEX IF NOT EXISTS coins_type ON coins(type_id);
CREATE TABLE IF NOT EXISTS changes (
 num INTEGER NOT NULL REFERENCES coins(num), version INTEGER NOT NULL,
 previous TEXT NOT NULL CHECK(json_valid(previous)),
 changed TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(num,version)
) STRICT;
CREATE TABLE IF NOT EXISTS previews (
 id TEXT PRIMARY KEY REFERENCES pictures(id), avif BLOB NOT NULL
) STRICT;
"#;

const PROXY: &str = "192.0.2.1";
const HOST: &str = "test.example";
const ORIGIN: &str = "https://test.example";

fn fixture() -> (TempDir, Router) {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("test.sqlite3");
    crate::init(&db).unwrap();
    let router = web::router(App {
        db,
        proxy: Some(PROXY.parse().unwrap()),
        origin: Some(ORIGIN.into()),
        processing: Arc::new(Semaphore::new(1)),
        uploads: Arc::new(Semaphore::new(1)),
        snapshots: Arc::default(),
        reports: Arc::new(Semaphore::new(1)),
    });
    (dir, router)
}

fn request(peer: &str, host: &str, path: &str) -> Builder {
    let addr = SocketAddr::new(peer.parse().unwrap(), 12345);
    Request::builder()
        .uri(path)
        .header("host", host)
        .header("x-authentik-uid", "test")
        .header("x-archiv-rolle", "verwalten")
        .extension(ConnectInfo(addr))
}

async fn send(app: &Router, req: Builder, body: impl Into<Body>, status: StatusCode) -> Response {
    let res = app
        .clone()
        .oneshot(req.body(body.into()).unwrap())
        .await
        .unwrap();
    assert_eq!(res.status(), status);
    assert_eq!(res.headers()["cache-control"], "private, no-store");
    res
}

async fn bytes(res: Response) -> Vec<u8> {
    to_bytes(res.into_body(), 8 * 1024 * 1024)
        .await
        .unwrap()
        .to_vec()
}

async fn json_body(res: Response) -> Value {
    serde_json::from_slice(&bytes(res).await).unwrap()
}

pub(crate) fn sample() -> Vec<u8> {
    let mut buffer = Cursor::new(Vec::new());
    image::DynamicImage::new_rgb8(64, 64)
        .write_to(&mut buffer, image::ImageFormat::Png)
        .unwrap();
    buffer.into_inner()
}

#[tokio::test]
async fn trusted_peer_host_and_health_exception() {
    let (_dir, app) = fixture();
    for req in [
        request("192.0.2.2", HOST, "/api/bestand").header("x-forwarded-for", PROXY),
        request(PROXY, "other.example", "/api/bestand").header("x-forwarded-host", HOST),
        request("127.0.0.1", HOST, "/api/bestand"),
        request("192.0.2.2", HOST, "/health"),
        request("192.0.2.2", HOST, "/quelle.tar.gz"),
    ] {
        send(&app, req, Body::empty(), StatusCode::FORBIDDEN).await;
    }
    let health = send(
        &app,
        request("127.0.0.1", "localhost", "/health"),
        Body::empty(),
        StatusCode::OK,
    )
    .await;
    assert_eq!(json_body(health).await, json!({"ok":true}));
    let catalog = send(
        &app,
        request(PROXY, HOST, "/api/bestand"),
        Body::empty(),
        StatusCode::OK,
    )
    .await;
    assert_eq!(json_body(catalog).await["muenzen"], json!([]));
}

#[tokio::test]
async fn write_boundary_upload_and_preview_rollback() {
    let (_dir, app) = fixture();
    let post = || request(PROXY, HOST, "/api/serien").method("POST");
    for req in [
        post().header("origin", ORIGIN),
        post().header("x-numismatik", "0").header("origin", ORIGIN),
        post()
            .header("x-numismatik", "1")
            .header("origin", "https://other.example"),
        post()
            .header("x-numismatik", "1")
            .header("sec-fetch-site", "cross-site"),
    ] {
        send(&app, req, Body::empty(), StatusCode::FORBIDDEN).await;
    }

    let mut form = Vec::new();
    for (name, value) in [
        ("album", "TEST"),
        ("name", "Muster"),
        ("art", "Album"),
        ("modus", "einseitig"),
        ("blatt", "1"),
        ("anzahl", "1"),
    ] {
        form.extend_from_slice(
            format!("--test\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}\r\n")
                .as_bytes(),
        );
    }
    form.extend_from_slice(b"--test\r\nContent-Disposition: form-data; name=\"vorn\"; filename=\"test.png\"\r\nContent-Type: image/png\r\n\r\n");
    form.extend(sample());
    form.extend_from_slice(b"\r\n--test--\r\n");
    let upload = post()
        .header("origin", ORIGIN)
        .header("x-numismatik", "1")
        .header("content-type", "multipart/form-data; boundary=test");
    let response = json_body(send(&app, upload, form, StatusCode::CREATED).await).await;
    let series = &response["serie"];
    let id = series["id"].as_str().unwrap();
    for field in ["url", "vorschau"] {
        let path = series["fotos"][0][field].as_str().unwrap();
        let image = send(
            &app,
            request(PROXY, HOST, path),
            Body::empty(),
            StatusCode::OK,
        )
        .await;
        assert_eq!(image.headers()["content-type"], "image/avif");
        assert_eq!(&bytes(image).await[4..12], b"ftypavif");
    }
    let result = json!({
        "serie":id,"ausgaben":{"TEST":{"name":"Mustermünze","praegeserie":"Sternserie","katalog":123}},
        "muenzen":[{"reihe":1,"fach":1,"typ":"TEST","vorn":[32,32,40,0]}]
    });
    let post_action = |action: &str| {
        request(PROXY, HOST, &format!("/api/serien/{id}/{action}"))
            .method("POST")
            .header("x-numismatik", "1")
            .header("origin", ORIGIN)
            .header("content-type", "application/json")
    };
    send(
        &app,
        post_action("uebernehmen"),
        result.to_string(),
        StatusCode::BAD_REQUEST,
    )
    .await;
    let save = json!({"version":0,"serie":id,"ergebnis":result,"notiz":"Test"});
    send(
        &app,
        post_action("entwurf"),
        save.to_string(),
        StatusCode::OK,
    )
    .await;
    send(
        &app,
        post_action("entwurf"),
        save.to_string(),
        StatusCode::CONFLICT,
    )
    .await;
    let read = json_body(
        send(
            &app,
            request(PROXY, HOST, &format!("/api/serien/{id}/entwurf")),
            Body::empty(),
            StatusCode::OK,
        )
        .await,
    )
    .await;
    assert_eq!(read["ausgaben"], json!({}));
    let mut bound = result.clone();
    bound["fotosatz"] = series["fotosatz"].clone();
    assert_eq!(read["ergebnis"], bound);
    assert_eq!(read["notiz"], "Test");
    let mut args = json!({"serie":id,"version":1});
    send(
        &app,
        post_action("uebernehmen"),
        args.to_string(),
        StatusCode::CONFLICT,
    )
    .await;
    for (action, count) in [("pruefen", 0), ("uebernehmen", 1), ("uebernehmen", 1)] {
        let reply =
            json_body(send(&app, post_action(action), args.to_string(), StatusCode::OK).await)
                .await;
        if count == 0 {
            assert!(reply["vorschau"].is_string());
            args["vorschau"] = reply["vorschau"].clone();
        } else {
            let backup =
                crate::connect(&_dir.path().join(reply["sicherung"].as_str().unwrap())).unwrap();
            assert_eq!(crate::cli::status(&backup).unwrap()["muenzen"], 0);
        }
        let catalog = send(
            &app,
            request(PROXY, HOST, "/api/bestand"),
            Body::empty(),
            StatusCode::OK,
        )
        .await;
        let data = json_body(catalog).await;
        assert_eq!(data["muenzen"].as_array().unwrap().len(), count);
        assert_eq!(data["ausgaben"].as_object().unwrap().len(), count);
        if count > 0 {
            assert_eq!(data["ausgaben"]["TEST"]["praegeserie"], "Sternserie");
            assert_eq!(data["ausgaben"]["TEST"]["katalog"], 123);
            assert_eq!(reply["nummern"], json!([data["muenzen"][0]["id"]]));
        }
    }
}

#[tokio::test]
async fn count_changes_require_an_open_series_and_the_previous_count() -> crate::Result<()> {
    let (dir, app) = fixture();
    let db = crate::connect(&dir.path().join("test.sqlite3"))?;
    db.execute_batch(
        "INSERT INTO containers(id,name,kind) VALUES('TEST','Muster','Album');
         INSERT INTO batches(id,box,sheet,mode,notes,expected)
         VALUES('open','TEST',1,'einseitig','Unverändert',NULL);",
    )?;
    let mut expected = crate::store::one_batch(&db, "open")?;
    let patch = |id: &str| {
        request(PROXY, HOST, &format!("/api/serien/{id}"))
            .method("PATCH")
            .header("origin", ORIGIN)
            .header("x-numismatik", "1")
            .header("content-type", "application/json")
    };
    for data in [
        json!({"anzahl":1}),
        json!({"bisher":null}),
        json!({"anzahl":1,"bisher":null,"notiz":"x"}),
        json!({"anzahl":0,"bisher":null}),
        json!({"anzahl":1001,"bisher":null}),
        json!({"anzahl":1.5,"bisher":null}),
        json!({"anzahl":"1","bisher":null}),
        json!({"anzahl":true,"bisher":null}),
        json!({"anzahl":1,"bisher":-1}),
    ] {
        send(
            &app,
            patch("open"),
            data.to_string(),
            StatusCode::BAD_REQUEST,
        )
        .await;
    }
    let initial = json!({"anzahl":1000,"bisher":null}).to_string();
    send(
        &app,
        patch("missing"),
        initial.clone(),
        StatusCode::NOT_FOUND,
    )
    .await;
    let changed = send(&app, patch("open"), initial.clone(), StatusCode::OK).await;
    expected["anzahl"] = json!(1000);
    assert_eq!(json_body(changed).await, json!({"serie":expected}));
    send(&app, patch("open"), initial.clone(), StatusCode::CONFLICT).await;
    assert_eq!(crate::store::one_batch(&db, "open")?, expected);
    let cleared = send(
        &app,
        patch("open"),
        json!({"anzahl":null,"bisher":1000}).to_string(),
        StatusCode::OK,
    )
    .await;
    expected["anzahl"] = Value::Null;
    assert_eq!(json_body(cleared).await, json!({"serie":expected}));
    db.execute(
        "UPDATE batches SET finished=CURRENT_TIMESTAMP WHERE id='open'",
        [],
    )?;
    send(&app, patch("open"), initial, StatusCode::CONFLICT).await;
    assert!(crate::store::one_batch(&db, "open")?["anzahl"].is_null());
    Ok(())
}

#[tokio::test]
async fn only_compiled_browser_scripts_are_served() {
    let (_dir, app) = fixture();
    for path in [
        "archiv",
        "navigation",
        "werte",
        "dom",
        "katalog",
        "listen",
        "suche",
        "aufnahme/aufnahme",
    ] {
        let js = format!("/{path}.js");
        let ts = format!("/{path}.ts");
        let res = send(
            &app,
            request(PROXY, HOST, &js),
            Body::empty(),
            StatusCode::OK,
        )
        .await;
        assert_eq!(
            res.headers()["content-type"],
            "text/javascript; charset=utf-8"
        );
        assert!(!bytes(res).await.is_empty());
        send(
            &app,
            request(PROXY, HOST, &ts),
            Body::empty(),
            StatusCode::NOT_FOUND,
        )
        .await;
    }
}

#[tokio::test]
async fn start_script_is_allowed_only_by_its_exact_hash_on_the_start_page() {
    use base64::prelude::*;
    use sha2::{Digest, Sha256};
    let (_dir, app) = fixture();
    for path in ["/", "/muenzen", "/index.html", "/muenzen?q=Test", "/export"] {
        let response = send(
            &app,
            request(PROXY, HOST, path),
            Body::empty(),
            StatusCode::OK,
        )
        .await;
        let policy = response.headers()["content-security-policy"]
            .to_str()
            .unwrap()
            .to_owned();
        let html = String::from_utf8(bytes(response).await).unwrap();
        let inline = html
            .split_once("<script>")
            .map(|(_, rest)| rest.split_once("</script>").unwrap().0);
        let scripts = policy
            .split(';')
            .map(str::trim)
            .find(|s| s.starts_with("script-src"));
        if matches!(path, "/" | "/muenzen" | "/index.html") {
            let hash = BASE64_STANDARD.encode(Sha256::digest(
                inline.expect("Startskript fehlt").as_bytes(),
            ));
            assert_eq!(
                scripts.unwrap(),
                format!("script-src 'self' 'sha256-{hash}'")
            );
        } else {
            assert!(inline.is_none() && scripts.is_none());
            assert!(policy.starts_with("default-src 'self';"));
        }
    }
}

#[tokio::test]
async fn static_assets_are_versioned_and_only_authentically_cached() {
    use std::io::Read;
    let (_dir, app) = fixture();
    let page = send(
        &app,
        request(PROXY, HOST, "/"),
        Body::empty(),
        StatusCode::OK,
    )
    .await;
    let body = String::from_utf8(bytes(page).await).unwrap();
    let hashed: Vec<_> = body
        .split('"')
        .filter(|s| s.starts_with("/static/"))
        .collect();
    assert!(hashed.iter().any(|s| s.ends_with("/archiv.js")));
    assert!(hashed.iter().any(|s| s.ends_with("/navigation.css")));
    for path in hashed {
        let response = app
            .clone()
            .oneshot(
                request(PROXY, HOST, path)
                    .header("accept-encoding", "gzip")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(
            response.headers()["cache-control"],
            "private, max-age=31536000, immutable"
        );
        assert_eq!(response.headers()["content-encoding"], "gzip");
        assert!(
            response.headers()["vary"]
                .to_str()
                .unwrap()
                .to_lowercase()
                .contains("accept-encoding")
        );
        let encoded = bytes(response).await;
        let mut content = Vec::new();
        flate2::read::GzDecoder::new(&encoded[..])
            .read_to_end(&mut content)
            .unwrap();
        assert!(path.contains(&hex::encode(Sha256::digest(&content))));
        send(
            &app,
            request("192.0.2.2", HOST, path),
            Body::empty(),
            StatusCode::FORBIDDEN,
        )
        .await;
    }
    let raw = send(
        &app,
        request(PROXY, HOST, "/api/v1/openapi.json").header("accept-encoding", "gzip;q=0"),
        Body::empty(),
        StatusCode::OK,
    )
    .await;
    assert!(!raw.headers().contains_key("content-encoding"));
    let compressed = send(
        &app,
        request(PROXY, HOST, "/api/v1/openapi.json").header("accept-encoding", "gzip"),
        Body::empty(),
        StatusCode::OK,
    )
    .await;
    assert_eq!(compressed.headers()["content-encoding"], "gzip");
    let encoded = bytes(compressed).await;
    let mut decoded = Vec::new();
    flate2::read::GzDecoder::new(&encoded[..])
        .read_to_end(&mut decoded)
        .unwrap();
    assert!(encoded.len() < decoded.len() / 2);
    assert_eq!(decoded, bytes(raw).await);
}

#[tokio::test]
async fn projected_views_limit_coins_and_preserve_image_history() -> crate::Result<()> {
    let (dir, app) = fixture();
    let db = crate::connect(&dir.path().join("test.sqlite3"))?;
    checklist_coins(&db)?;
    db.execute_batch("INSERT INTO areas(id,box,sheet,name) VALUES('B1','TEST',1,'Testblatt');
        UPDATE coins SET area='B1' WHERE num=9876;
        INSERT INTO captures(num,batch,front,front_region) VALUES(9876,'sheet','pic','[20,20,20,0]');
        INSERT INTO pictures VALUES('other','TEST','sheet','detail',64,64,'other','png','');
        INSERT INTO types VALUES('unused','{}');")?;
    let read = |path: &str| {
        let req = request(PROXY, HOST, path);
        let app = &app;
        async move { json_body(send(app, req, Body::empty(), StatusCode::OK).await).await }
    };
    let full = read("/api/v1/bestand").await;
    let index = read("/api/v1/katalog").await;
    assert_eq!(index["muenzen"].as_array().unwrap().len(), 2);
    assert!(index["muenzen"][0].get("aufnahmen").is_none());
    assert_eq!(full["muenzen"][0]["aufnahmen"][0]["fotoVorn"], "pic");
    let single = read("/api/v1/muenzen/M9876/ansicht").await;
    assert_eq!(single["muenzen"], json!([full["muenzen"][0]]));
    assert!(single["ausgaben"].get("unused").is_none());
    assert!(single["fotos"].get("other").is_none());
    assert_eq!(single["bereiche"]["B1"]["album"], "TEST");
    let photo = read("/api/v1/fotos/pic/ansicht").await;
    assert_eq!(photo["muenzen"], single["muenzen"]);
    assert_eq!(photo["fotos"], single["fotos"]);
    for path in [
        "/api/v1/bereiche/B1/ansicht",
        "/api/v1/aufbewahrung/TEST/ansicht",
    ] {
        assert_eq!(read(path).await["muenzen"], json!([index["muenzen"][0]]));
    }
    assert_eq!(
        read("/api/v1/aufbewahrung").await["summen"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    for path in [
        "/api/v1/muenzen/M0001/ansicht",
        "/api/v1/fotos/absent/ansicht",
        "/api/v1/miniaturen/M9876-vorn",
    ] {
        send(
            &app,
            request(PROXY, HOST, path),
            Body::empty(),
            StatusCode::NOT_FOUND,
        )
        .await;
    }
    Ok(())
}

#[tokio::test]
async fn archive_pages_share_navigation() {
    let (_dir, app) = fixture();
    let header = include_str!("../public/navigation.html");
    for path in [
        "/",
        "/alben",
        "/auswertungen",
        "/vergleich",
        "/muenzen/M1",
        "/fotos/F1",
        "/bereiche/B1",
        "/aufnahmen",
        "/aufnahmen/neu",
        "/aufnahmen/S1/entwurf",
        "/belege/B1",
        "/verwaltung",
    ] {
        let res = send(
            &app,
            request(PROXY, HOST, path),
            Body::empty(),
            StatusCode::OK,
        )
        .await;
        let html = String::from_utf8(bytes(res).await).unwrap();
        assert_eq!(html.matches(header).count(), 1, "{path}");
        assert!(
            html.contains("href=\"/static/") && html.contains("/navigation.css\""),
            "{path}"
        );
        assert!(html.contains("class=\"brand\" href=\"/\""), "{path}");
    }
    let css = send(
        &app,
        request(PROXY, HOST, "/navigation.css"),
        Body::empty(),
        StatusCode::OK,
    )
    .await;
    assert_eq!(css.headers()["content-type"], "text/css; charset=utf-8");
}

#[tokio::test]
async fn web_pages_show_package_version_and_public_repository() {
    let (_dir, app) = fixture();
    let repo = env!("CARGO_PKG_REPOSITORY");
    assert!(repo.starts_with("https://github.com/"));
    for path in [
        "/",
        "/index.html",
        "/aufnahme",
        "/aufnahme/",
        "/aufnahme/index.html",
        "/aufbewahrung",
    ] {
        let res = send(
            &app,
            request(PROXY, HOST, path),
            Body::empty(),
            StatusCode::OK,
        )
        .await;
        let html = String::from_utf8(bytes(res).await).unwrap();
        assert!(!html.contains("/quelle.tar.gz"));
        let footer = html
            .split_once("<footer")
            .unwrap()
            .1
            .split_once("</footer>")
            .unwrap()
            .0;
        assert!(
            footer.contains(concat!("Version ", env!("CARGO_PKG_VERSION"))),
            "{path}"
        );
        let source = footer
            .split("<a ")
            .find(|link| link.starts_with(&format!("href=\"{repo}\"")))
            .and_then(|link| link.split_once("</a>"))
            .unwrap()
            .0;
        assert!(source.contains("Quellcode auf GitHub"), "{path}");
        assert!(
            !source.contains("download") && !footer.contains("{{"),
            "{path}"
        );
    }
}

#[tokio::test]
async fn server_does_not_offer_source_downloads() {
    let (_dir, app) = fixture();
    for path in [
        "/quelle.tar.gz",
        "/Cargo.toml",
        "/src/web.rs",
        "/public/archiv.ts",
    ] {
        send(
            &app,
            request(PROXY, HOST, path),
            Body::empty(),
            StatusCode::NOT_FOUND,
        )
        .await;
    }
}

#[test]
fn upgrade_v1_and_v2_verifies_input_before_replacing_blobs() -> crate::Result<()> {
    verify_upgrade(1)?;
    verify_upgrade(2)
}

fn verify_upgrade(version: i64) -> crate::Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("test.sqlite3");
    let db = rusqlite::Connection::open(&path)?;
    db.execute_batch(PREVIOUS_SCHEMA)?;
    db.execute_batch(
        "DROP TABLE files; DROP TABLE previews;
        CREATE TABLE files(id TEXT PRIMARY KEY, original BLOB NOT NULL, jpeg BLOB NOT NULL) STRICT;
        INSERT INTO containers(id,name,kind) VALUES('TEST','Muster','Album');
        INSERT INTO pictures VALUES('pic','TEST',NULL,'einband',64,64,'wrong','png','');",
    )?;
    if version == 2 {
        db.execute_batch(
            "CREATE TABLE previews(id TEXT PRIMARY KEY, jpeg BLOB NOT NULL) STRICT;
            INSERT INTO previews VALUES('pic',X'00');",
        )?;
    }
    db.pragma_update(None, "user_version", version)?;
    assert!(crate::init(&path).is_err());
    let png = sample();
    db.execute("INSERT INTO files VALUES('pic',?,X'00')", [&png])?;
    assert!(crate::upgrade(&path).is_err());
    assert_eq!(
        db.query_one("SELECT original FROM files", [], |row| row
            .get::<_, Vec<u8>>(0))?,
        png
    );
    db.execute(
        "UPDATE pictures SET digest=?",
        [hex::encode(Sha256::digest(&png))],
    )?;
    drop(db);
    crate::upgrade(&path)?;
    let db = crate::init(&path)?;
    assert_eq!(
        db.query_one("PRAGMA user_version", [], |r| r.get::<_, i64>(0))?,
        crate::SCHEMA_VERSION
    );
    assert_eq!(crate::orte::box_info(&db, "TEST")?["einband"], "pic");
    for table in ["files", "previews"] {
        let mut stmt = db.prepare(&format!("SELECT * FROM {table}"))?;
        assert!(stmt.column_names().eq(["id", "avif"]));
        let blob = stmt.query_one([], |r| r.get::<_, Vec<u8>>(1))?;
        assert_eq!(&blob[4..12], b"ftypavif");
    }
    Ok(())
}

#[test]
fn draft_requires_current_version_and_preview() -> crate::Result<()> {
    use crate::{draft, store};
    use rusqlite::TransactionBehavior;
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("test.sqlite3");
    let mut db = crate::init(&path)?;
    let id = store::new_batch(
        &db,
        &json!({"album":"TEST","name":"Test","art":"Album","blatt":1,"modus":"einseitig"}),
        &[("vorn".into(), crate::photo::picture(sample(), "")?)],
    )?;
    let action =
        |db: &mut rusqlite::Connection, name: &str, mut a: Value| -> crate::Result<Value> {
            a["serie"] = json!(id);
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let reply = draft::run(&tx, &id, name, &a)?;
            tx.commit()?;
            Ok(reply)
        };
    let mut data = json!({"serie":id,"ausgaben":{"A":{"name":"Muster"}},"muenzen":[{"typ":"A"}]});
    action(&mut db, "speichern", json!({"version":0,"ergebnis":data}))?;
    assert!(action(&mut db, "pruefen", json!({"version":1})).is_err());
    data["fotosatz"] = store::one_batch(&db, &id)?["fotosatz"].clone();
    assert_eq!(draft::read(&db, &id)?["ergebnis"], data);
    data["muenzen"][0] = json!({"reihe":1,"fach":1,"typ":"A","vorn":[32,32,12,0]});
    action(&mut db, "speichern", json!({"version":1,"ergebnis":data}))?;
    let preview = action(&mut db, "pruefen", json!({"version":2}))?;
    store::change_count(&db, &id, &json!({"anzahl":1,"bisher":null}))?;
    let stale = json!({"version":3,"vorschau":preview["vorschau"]});
    assert_eq!(
        action(&mut db, "uebernehmen", stale).unwrap_err().status,
        409
    );
    let preview = action(&mut db, "pruefen", json!({"version":3}))?;
    data["ausgaben"]["A"]["name"] = json!("Korrektur");
    action(&mut db, "speichern", json!({"version":3,"ergebnis":data}))?;
    assert!(
        action(
            &mut db,
            "uebernehmen",
            json!({"version":4,"vorschau":preview["vorschau"]})
        )
        .is_err()
    );
    assert_eq!(crate::cli::status(&db)?["muenzen"], 0);
    // Eine inkonsistente Testkopie muss die Übernahme verhindern.
    let preview = action(&mut db, "pruefen", json!({"version":4}))?;
    db.execute_batch("PRAGMA foreign_keys=OFF; INSERT INTO previews VALUES('orphan',X'00'); PRAGMA foreign_keys=ON;")?;
    let args = json!({"version":4,"vorschau":preview["vorschau"]});
    assert_eq!(
        action(&mut db, "uebernehmen", args.clone())
            .unwrap_err()
            .message,
        "Backup ungültig."
    );
    assert_eq!(crate::cli::status(&db)?["muenzen"], 0);
    assert_eq!(draft::read(&db, &id)?["serie"]["status"], "offen");
    db.execute("DELETE FROM previews WHERE id='orphan'", [])?;
    assert_eq!(
        action(&mut db, "uebernehmen", args)?["nummern"],
        json!([store::collection(&db)?["muenzen"][0]["id"]])
    );
    Ok(())
}

#[test]
fn streamed_import_is_atomic_and_rejects_replays() -> crate::Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("test.sqlite3");
    let db = crate::init(&path)?;
    let png = sample();
    let body = serde_json::to_vec(
        &json!({"serie":{"album":"TEST","name":"Muster","art":"Album","blatt":1,"modus":"einseitig"},"bilder":[["vorn",png.len()]]}),
    )?;
    let mut input = (body.len() as u32).to_be_bytes().to_vec();
    input.extend(body);
    input.extend(png);
    assert!(crate::intake::import(&input[..input.len() - 1], &path).is_err());
    assert_eq!(crate::cli::status(&db)?["bilder"], 0);
    let response = crate::intake::import(&input[..], &path)?;
    assert!(response["serie"].is_string());
    assert_eq!(
        crate::intake::import(&input[..], &path).unwrap_err().status,
        409
    );
    assert_eq!(crate::cli::status(&db)?["bilder"], 1);
    Ok(())
}

#[test]
fn reopen_preserves_catalogue_and_only_books_additions() -> crate::Result<()> {
    use crate::{draft, store};
    let dir = tempfile::tempdir()?;
    let mut db = crate::init(&dir.path().join("test.sqlite3"))?;
    let mut info = json!({"album":"TEST","name":"Test","art":"Album","blatt":1,"modus":"einseitig","anzahl":1});
    let id = store::new_batch(
        &db,
        &info,
        &[("vorn".into(), crate::photo::picture(sample(), "")?)],
    )?;
    let action =
        |db: &mut rusqlite::Connection, name: &str, mut args: Value| -> crate::Result<Value> {
            args["serie"] = json!(id);
            let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
            let result = draft::run(&tx, &id, name, &args)?;
            tx.commit()?;
            Ok(result)
        };
    let mut data = json!({"serie":id,"ausgaben":{"A":{"name":"Muster"}},"muenzen":[{"reihe":1,"fach":1,"typ":"A","vorn":[32,32,12,0]}]});
    action(
        &mut db,
        "speichern",
        json!({"version":0,"ergebnis":data,"notiz":"merken"}),
    )?;
    let preview = action(&mut db, "pruefen", json!({"version":1}))?;
    let old = json!({"version":1,"vorschau":preview["vorschau"]});
    let first = action(&mut db, "uebernehmen", old.clone())?;
    store::change(
        &db,
        first["nummern"][0].as_str().unwrap(),
        &json!({"version":1,"beobachtung":"Korrektur"}),
    )?;
    let before = store::collection(&db)?["muenzen"][0].clone();
    info["wiederaufnahme"] = json!(id);
    info["anzahl"] = json!(2);
    info["version"] = json!(0);
    {
        let tx = db.transaction()?;
        assert!(store::new_batch(&tx, &info, &[]).is_err());
    }
    info["version"] = json!(1);
    {
        let tx = db.transaction()?;
        assert!(
            store::new_batch(
                &tx,
                &info,
                &[("vorn".into(), crate::photo::picture(sample(), "")?)]
            )
            .is_err()
        );
    }
    assert_eq!(draft::read(&db, &id)?["serie"]["status"], "erfasst");
    let mut image = Cursor::new(Vec::new());
    image::DynamicImage::new_rgb8(128, 128)
        .write_to(&mut image, image::ImageFormat::Png)
        .unwrap();
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    assert_eq!(
        store::new_batch(
            &tx,
            &info,
            &[(
                "vorn".into(),
                crate::photo::picture(image.into_inner(), "")?
            )]
        )?,
        id
    );
    tx.commit()?;
    let opened = draft::read(&db, &id)?;
    assert_eq!(opened["vorhanden"][0]["id"], first["nummern"][0]);
    assert_eq!(opened["notiz"], "merken");
    assert_eq!(opened["ergebnis"]["muenzen"], json!([]));
    assert!(opened.get("beleg").is_none());
    assert_eq!(action(&mut db, "uebernehmen", old)?, first);
    assert_eq!(
        store::collection(&db)?["fotos"][before["fotoVorn"].as_str().unwrap()]["seite"],
        "detail"
    );
    assert!(action(&mut db, "pruefen", json!({"version":2})).is_err());
    data["fotosatz"] = opened["serie"]["fotosatz"].clone();
    action(&mut db, "speichern", json!({"version":2,"ergebnis":data}))?;
    assert!(action(&mut db, "pruefen", json!({"version":3})).is_err());
    data["muenzen"][0]["fach"] = json!(2);
    data["muenzen"][0]["vorn"] = json!([96, 96, 12, 0]);
    action(&mut db, "speichern", json!({"version":3,"ergebnis":data}))?;
    let preview = action(&mut db, "pruefen", json!({"version":4}))?;
    assert_eq!(preview["anzahl"], 2);
    assert_eq!(preview["neu"], 1);
    assert_eq!(store::collection(&db)?["muenzen"], json!([before]));
    let args = json!({"version":4,"vorschau":preview["vorschau"]});
    let result = action(&mut db, "uebernehmen", args.clone())?;
    assert_eq!(action(&mut db, "uebernehmen", args)?, result);
    let coins = store::collection(&db)?["muenzen"].clone();
    assert_eq!(coins[0], before);
    assert_eq!(result["nummern"], json!([coins[1]["id"]]));
    assert_ne!(coins[1]["fotoVorn"], before["fotoVorn"]);
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let again = draft::reopen(&tx, &id, &json!(4), &json!(2))?;
    tx.commit()?;
    assert_eq!(again["vorhanden"].as_array().unwrap().len(), 2);
    let preview = action(&mut db, "pruefen", json!({"version":5}))?;
    assert_eq!(preview["neu"], 0);
    Ok(())
}

#[test]
fn reorder_checks_the_whole_row_and_binds_the_preview_to_photos() -> crate::Result<()> {
    use crate::{intake, store};
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("test.sqlite3");
    let db = crate::init(&path)?;
    let id = store::new_batch(
        &db,
        &json!({"album":"TEST","name":"Muster","art":"Album","blatt":1,"modus":"einseitig"}),
        &[("vorn".into(), crate::photo::picture(sample(), "")?)],
    )?;
    let coins: Vec<_> = [1, 3, 5, 7]
        .into_iter()
        .map(|n| json!({"reihe":1,"fach":n,"typ":"A","vorn":[n,32,12,0]}))
        .collect();
    store::apply_batch(
        &db,
        &id,
        &json!({"serie":id,"ausgaben":{"A":{"name":"Muster"}},"muenzen":coins}),
    )?;
    let original = store::coins(&db, None)?;
    let seats: Vec<_> = original
        .iter()
        .zip([3, 5, 1])
        .map(|(coin, target)| json!({"id":coin["id"],"version":1,"fach":target}))
        .collect();
    let mut plan = json!({"serie":id,"reihe":1,"plaetze":seats});
    let run = |args: &Value| -> crate::Result<Value> {
        let mut connection = crate::connect(&path)?;
        let tx = connection.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let out = intake::reorder(&tx, args, &[])?;
        tx.commit()?;
        Ok(out)
    };
    for target in [3, 7, 9] {
        let mut bad = plan.clone();
        bad["plaetze"][1]["fach"] = json!(target);
        assert!(run(&bad).is_err());
    }
    let mut bad = plan.clone();
    bad["reihe"] = json!(2);
    assert!(run(&bad).is_err());
    let preview = run(&plan)?;
    assert_eq!(preview["plaetze"][0]["von"], 1);
    assert_eq!(store::coins(&db, None)?, original);
    plan["vorschau"] = preview["vorschau"].clone();
    let result = run(&plan)?;
    let backup = crate::connect(&dir.path().join(result["sicherung"].as_str().unwrap()))?;
    assert_eq!(store::coins(&backup, None)?, original);
    drop(backup);
    assert_eq!(run(&plan)?, result);
    let mut changed_plan = plan.clone();
    changed_plan["plaetze"][0]["version"] = json!(2);
    assert_eq!(run(&changed_plan).unwrap_err().status, 409);
    let mut expected = original.clone();
    for (coin, target) in expected.iter_mut().zip([3, 5, 1]) {
        coin["fach"] = json!(target);
        coin["version"] = json!(2);
    }
    assert_eq!(store::coins(&db, None)?, expected);

    let send_pair = |args: &Value, size: u32| -> crate::Result<Value> {
        let mut images = Vec::new();
        let mut sizes = Vec::new();
        for (side, n) in [("vorn", 66), ("hinten", size)] {
            let mut buf = Cursor::new(Vec::new());
            image::DynamicImage::new_rgb8(n, n)
                .write_to(&mut buf, image::ImageFormat::Png)
                .unwrap();
            sizes.push((side, buf.get_ref().len()));
            images.extend(buf.into_inner());
        }
        let header = serde_json::to_vec(&json!({"serie":{"umsortieren":args},"bilder":sizes}))?;
        let mut input = (header.len() as u32).to_be_bytes().to_vec();
        input.extend(header);
        input.extend(images);
        intake::import(&input[..], &path)
    };
    let mut update = json!({"serie":id,"reihe":1,"ausgaben":{"B":{"name":"Neu"}},"plaetze":[{
        "id":expected[0]["id"],"version":2,"fach":3,"vorn":[30,30,15,0],"hinten":[35,35,20,90],
        "felder":{"typ":"B","typSicher":true,"jahr":2001,"jahrStatus":"abgelesen","paarung":"Bildpaar"}
    }]});
    assert!(send_pair(&update, 66).is_err());
    let before = store::collection(&db)?;
    let preview = send_pair(&update, 67)?;
    assert_eq!(preview["plaetze"][0]["hinten"]["breite"], 67);
    update["vorschau"] = preview["vorschau"].clone();
    assert_eq!(send_pair(&update, 68).unwrap_err().status, 409);
    assert_eq!(store::collection(&db)?, before);
    let receipt = send_pair(&update, 67)?;
    assert_eq!(send_pair(&update, 67)?, receipt);
    assert_eq!(send_pair(&update, 68).unwrap_err().status, 409);
    assert_eq!(run(&update).unwrap_err().status, 409);
    let mut changed_update = update.clone();
    changed_update["plaetze"][0]["felder"]["jahr"] = json!(2002);
    assert_eq!(send_pair(&changed_update, 67).unwrap_err().status, 409);
    let after = store::collection(&db)?;
    let coin = &after["muenzen"][0];
    assert_eq!(coin["id"], original[0]["id"]);
    assert_eq!(coin["version"], 3);
    assert_eq!(coin["typ"], "B");
    assert_eq!(coin["jahr"], 2001);
    assert_eq!(coin["hinten"], update["plaetze"][0]["hinten"]);
    assert_ne!(coin["fotoVorn"], original[0]["fotoVorn"]);
    assert!(coin["fotoHinten"].is_string());
    assert_eq!(after["fotos"].as_object().unwrap().len(), 3);
    let old: String = db.query_one("SELECT previous FROM changes WHERE version=2", [], |r| {
        r.get(0)
    })?;
    assert_eq!(
        serde_json::from_str::<Value>(&old)?["fotoVorn"],
        original[0]["fotoVorn"]
    );
    assert_eq!(coin["typSicher"], true);

    // Bei Auswahl über den Bereich ist auch die tatsächlich gewählte Serie
    // Teil der Vorschau, selbst wenn die Münzversion unverändert bleibt.
    let image = |name: &str| crate::photo::Picture {
        id: name.to_owned(),
        digest: name.to_owned(),
        width: 64,
        height: 64,
        extension: "avif".into(),
        avif: vec![1],
        preview: vec![2],
        provenance: String::new(),
    };
    let pair = [
        ("vorn".to_string(), image("new_front")),
        ("hinten".to_string(), image("new_back")),
    ];
    let mut again = json!({"bereich":coin["bereich"],"reihe":1,"plaetze":[{
        "id":coin["id"],"version":3,"fach":3,"vorn":[30,30,15,0],"hinten":[35,35,20,90],
        "felder":{"typ":"A"}
    }]});
    let mut write = crate::connect(&path)?;
    let tx = write.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let preview = intake::reorder(&tx, &again, &pair)?;
    tx.commit()?;
    assert_eq!(preview["serie"], id);
    assert_eq!(preview["plaetze"][0]["typSicher"], false);
    again["vorschau"] = preview["vorschau"].clone();
    let next = store::new_batch(
        &db,
        &json!({"album":"TEST","name":"Muster","art":"Album","blatt":1,"modus":"einseitig"}),
        &[("vorn".into(), image("other_sheet"))],
    )?;
    store::apply_batch(
        &db,
        &next,
        &json!({"serie":next,"muenzen":[
        {"typ":"A","reihe":2,"fach":1,"vorn":[30,30,15,0]}]}),
    )?;
    let tx = write.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    assert_eq!(intake::reorder(&tx, &again, &pair).unwrap_err().status, 409);
    tx.rollback()?;
    again.as_object_mut().unwrap().remove("vorschau");
    let tx = write.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let preview = intake::reorder(&tx, &again, &pair)?;
    tx.commit()?;
    assert_eq!(preview["serie"], next);
    again["vorschau"] = preview["vorschau"].clone();
    let tx = write.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    assert_eq!(intake::reorder(&tx, &again, &pair)?["serie"], next);
    tx.commit()?;
    assert_eq!(store::coins(&db, None)?[0]["typSicher"], false);
    // Ein Beleg bleibt nach weiteren Änderungen als ursprüngliche Antwort abrufbar.
    assert_eq!(run(&plan)?, result);
    assert_eq!(send_pair(&update, 67)?, receipt);
    assert_eq!(
        db.query_one("SELECT count(*) FROM operation_receipts", [], |row| row
            .get::<_, i64>(0))?,
        3
    );
    assert_eq!(
        std::fs::read_dir(dir.path())?
            .flatten()
            .filter(|entry| {
                let name = entry.file_name();
                let name = name.to_string_lossy();
                name.starts_with("sicherung-") && name.ends_with(".sqlite3")
            })
            .count(),
        3
    );
    Ok(())
}

fn checklist_coins(db: &rusqlite::Connection) -> crate::Result<()> {
    db.execute_batch(
        r#"INSERT INTO containers(id,name,kind) VALUES('TEST','Muster','Album');
        INSERT INTO batches(id,box,sheet,mode,notes,finished) VALUES('sheet','TEST',1,'einseitig','',CURRENT_TIMESTAMP);
        INSERT INTO pictures VALUES('pic','TEST','sheet','vorn',64,64,'dummy','png','');
        INSERT INTO files VALUES('pic',X'0001');
        INSERT INTO previews VALUES('pic',X'04');
        INSERT INTO types VALUES('A','{}');
        INSERT INTO coins(num,batch,row_no,pocket,position,type_id,front,details) VALUES
          (9876,'sheet',1,1,'','A','pic','{"ausgewaehlt":true}'),
          (10000,'sheet',1,2,'','A','pic','{"ausgewaehlt":false}');"#,
    )?;
    Ok(())
}

#[test]
fn checklist_migration_backs_up_existing_catalog_once() -> crate::Result<()> {
    for version in [0, 3, 4] {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("test.sqlite3");
        let old = rusqlite::Connection::open(&path)?;
        old.execute_batch("PRAGMA journal_mode=WAL;")?;
        old.execute_batch(PREVIOUS_SCHEMA)?;
        checklist_coins(&old)?;
        if version == 4 {
            old.execute_batch(crate::draft::SCHEMA)?;
            old.execute(
                "INSERT INTO drafts(batch,version,body) VALUES('sheet',7,'{}')",
                [],
            )?;
        }
        old.pragma_update(None, "user_version", version)?;
        let mut before = None;
        for _ in 0..2 {
            let upgraded = crate::init(&path)?;
            assert_eq!(crate::schema_version(&upgraded)?, crate::SCHEMA_VERSION);
            let catalog = crate::store::collection(&upgraded)?;
            assert_eq!(catalog["muenzen"][0]["id"], "M9876");
            assert_eq!(catalog["muenzen"][1]["fach"], 2);
            assert_eq!(before.get_or_insert(catalog.clone()), &catalog);
            assert_eq!(crate::listen::all(&upgraded)?, json!({"listen":[]}));
            let draft_version: Option<i64> =
                upgraded.query_one("SELECT max(version) FROM drafts", [], |r| r.get(0))?;
            assert_eq!(draft_version, (version == 4).then_some(7));
        }
        let copies: Vec<_> = std::fs::read_dir(dir.path())?
            .map(|entry| entry.unwrap().path())
            .filter(|file| {
                file.file_name()
                    .unwrap()
                    .to_string_lossy()
                    .starts_with("sicherung-")
            })
            .collect();
        assert_eq!(copies.len(), 1);
        let copy = crate::connect(&copies[0])?;
        assert_eq!(crate::schema_version(&copy)?, version);
        assert!(copy.prepare("SELECT * FROM checklists").is_err());
        assert_eq!(crate::cli::status(&copy)?["muenzen"], 2);
        assert!(copy.prepare("SELECT * FROM areas").is_err());
    }
    Ok(())
}

#[test]
fn checklist_migration_aborts_on_invalid_backup_or_schema() -> crate::Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("test.sqlite3");
    let db = rusqlite::Connection::open(&path)?;
    db.execute_batch(PREVIOUS_SCHEMA)?;
    db.execute_batch(
        "PRAGMA user_version=3; PRAGMA foreign_keys=OFF;
         INSERT INTO files VALUES('missing',X'00');",
    )?;
    assert_eq!(crate::init(&path).unwrap_err().message, "Backup ungültig.");
    assert_eq!(crate::schema_version(&db)?, 3);
    assert!(db.prepare("SELECT * FROM drafts").is_err());
    db.execute_batch("DELETE FROM files; CREATE TABLE checklist_entries(x TEXT);")?;
    assert!(crate::init(&path).is_err());
    assert_eq!(crate::schema_version(&db)?, 3);
    assert!(db.prepare("SELECT * FROM drafts").is_err());
    assert!(db.prepare("SELECT * FROM checklists").is_err());
    let future = crate::SCHEMA_VERSION + 1;
    db.pragma_update(None, "user_version", future)?;
    assert!(crate::init(&path).is_err());
    assert_eq!(
        db.query_one("PRAGMA user_version", [], |r| r.get::<_, i64>(0))?,
        future
    );
    Ok(())
}

const LISTS: &str = "/api/listen";

async fn lists(app: &Router) -> Value {
    let response = send(
        app,
        request(PROXY, HOST, LISTS),
        Body::empty(),
        StatusCode::OK,
    )
    .await;
    json_body(response).await["listen"].take()
}

async fn write_list(
    app: &Router,
    method: &str,
    path: &str,
    data: Value,
    status: StatusCode,
) -> Value {
    let req = request(PROXY, HOST, path)
        .method(method)
        .header("origin", ORIGIN)
        .header("x-numismatik", "1")
        .header("content-type", "application/json");
    let response = json_body(send(app, req, data.to_string(), status).await).await;
    if !status.is_success() {
        assert!(response["error"].is_string());
    }
    response
}

#[tokio::test]
async fn checklist_entries_are_independent_and_restorable() -> crate::Result<()> {
    let (dir, app) = fixture();
    let path = dir.path().join("test.sqlite3");
    let db = crate::connect(&path)?;
    checklist_coins(&db)?;
    db.execute_batch("INSERT INTO captures(num,batch,front,front_region) SELECT num,batch,front,'[20,20,20,0]' FROM coins;")?;
    let before = crate::store::collection(&db)?;
    assert_eq!(lists(&app).await, json!([]));
    let ok = StatusCode::OK;
    let data = json!({"name":"  Test  ","muenzen":["M9876","M9876"]});
    let first = write_list(&app, "POST", LISTS, data.clone(), ok).await;
    let second = write_list(&app, "POST", LISTS, data, ok).await;
    assert_ne!(first, second);
    let list = format!("{LISTS}/{}", first["id"].as_str().unwrap());
    let other = format!("{LISTS}/{}", second["id"].as_str().unwrap());
    let initial = lists(&app).await;
    let item = initial[0]["eintraege"][0]["id"].as_str().unwrap();
    assert_ne!(initial[1]["eintraege"][0]["id"], item);
    let entry = format!("{list}/{item}");
    let found = json!({"gefunden":true,"version":1});
    write_list(
        &app,
        "PATCH",
        &format!("{other}/{item}"),
        found.clone(),
        StatusCode::NOT_FOUND,
    )
    .await;
    write_list(&app, "PATCH", &entry, found, ok).await;
    let additions = json!({"muenzen":["M9876","M10000"]});
    for _ in 0..2 {
        write_list(&app, "PATCH", &list, additions.clone(), ok).await;
    }
    let saved = lists(&app).await;
    assert_eq!(saved[1], initial[1]);
    assert_eq!(saved[0]["name"], "Test");
    assert_eq!(saved[0]["version"], 3);
    assert_eq!(saved[0]["eintraege"].as_array().unwrap().len(), 2);
    assert_eq!(
        saved[0]["eintraege"][0],
        json!({"id":item,"muenze":"M9876","gefunden":true,"version":2})
    );
    assert_eq!(saved[0]["eintraege"][1]["muenze"], "M10000");
    assert_eq!(saved[0]["eintraege"][1]["gefunden"], false);
    let unchanged = json!({"gefunden":true,"version":2});
    write_list(&app, "PATCH", &entry, unchanged, ok).await;
    write_list(
        &app,
        "PATCH",
        &list,
        json!({"name":" Test ","version":3}),
        ok,
    )
    .await;
    assert!(db.execute("DELETE FROM coins WHERE num=10000", []).is_err());
    assert_eq!(crate::listen::all(&crate::init(&path)?)?["listen"], saved);
    let copy = dir.path().join("restore.sqlite3");
    crate::cli::backup(&db, &copy)?;
    write_list(
        &app,
        "DELETE",
        &entry,
        json!({"version":1}),
        StatusCode::CONFLICT,
    )
    .await;
    write_list(&app, "DELETE", &entry, json!({"version":2}), ok).await;
    write_list(&app, "PATCH", &list, additions, ok).await;
    write_list(
        &app,
        "PATCH",
        &entry,
        json!({"version":1,"gefunden":true}),
        StatusCode::NOT_FOUND,
    )
    .await;
    let updated = lists(&app).await;
    assert_ne!(updated[0]["eintraege"][1]["id"], item);
    assert_eq!(updated[0]["eintraege"][1]["gefunden"], false);
    write_list(&app, "PATCH", &list, json!({"version":5,"name":"Neu"}), ok).await;
    assert_eq!(lists(&app).await[0]["name"], "Neu");
    write_list(&app, "DELETE", &list, json!({"version":6}), ok).await;
    assert_eq!(lists(&app).await, json!([initial[1]]));
    assert!(
        !db.prepare("SELECT 1 FROM checklist_entries WHERE list_id=?")?
            .exists([first["id"].as_str().unwrap()])?
    );
    assert_eq!(crate::store::collection(&db)?, before);
    assert!(!db.prepare("SELECT 1 FROM changes")?.exists([])?);
    let restored = crate::init(&copy)?;
    assert_eq!(crate::listen::all(&restored)?["listen"], saved);
    assert_eq!(crate::cli::status(&restored)?["verweise"], 0);
    Ok(())
}

#[tokio::test]
async fn checklist_updates_from_two_clients_detect_stale_versions() -> crate::Result<()> {
    let (dir, app) = fixture();
    checklist_coins(&crate::connect(&dir.path().join("test.sqlite3"))?)?;
    let data = json!({"name":"Test","muenzen":["M9876","M10000"]});
    let ok = StatusCode::OK;
    let conflict = StatusCode::CONFLICT;
    let created = write_list(&app, "POST", LISTS, data, ok).await;
    let list = format!("{LISTS}/{}", created["id"].as_str().unwrap());
    let latest = lists(&app).await;
    let entry = |index: usize| {
        format!(
            "{list}/{}",
            latest[0]["eintraege"][index]["id"].as_str().unwrap()
        )
    };
    let (first, second) = (entry(0), entry(1));
    let found = json!({"gefunden":true,"version":1});
    tokio::join!(
        write_list(&app, "PATCH", &first, found.clone(), ok),
        write_list(&app, "PATCH", &second, found.clone(), ok)
    );
    let both = lists(&app).await;
    assert_eq!(both[0]["version"], 3);
    for item in both[0]["eintraege"].as_array().unwrap() {
        assert_eq!(item["gefunden"], true);
        assert_eq!(item["version"], 2);
    }
    write_list(&app, "PATCH", &first, found, conflict).await;
    write_list(&app, "DELETE", &list, json!({"version":1}), conflict).await;
    write_list(
        &app,
        "PATCH",
        &list,
        json!({"name":"Alt","version":2}),
        conflict,
    )
    .await;
    let uncheck = || {
        let req = request(PROXY, HOST, &first)
            .method("PATCH")
            .header("origin", ORIGIN)
            .header("x-numismatik", "1")
            .header("content-type", "application/json")
            .body(Body::from(r#"{"gefunden":false,"version":2}"#))
            .unwrap();
        app.clone().oneshot(req)
    };
    let (left, right) = tokio::join!(uncheck(), uncheck());
    let mut statuses = [left.unwrap().status(), right.unwrap().status()];
    statuses.sort();
    assert_eq!(statuses, [ok, conflict]);
    let after = lists(&app).await;
    assert_eq!(after[0]["version"], 4);
    assert_eq!(after[0]["eintraege"][0]["gefunden"], false);
    assert_eq!(after[0]["eintraege"][0]["version"], 3);
    assert_eq!(after[0]["eintraege"][1], both[0]["eintraege"][1]);
    Ok(())
}

#[tokio::test]
async fn checklist_invalid_requests_leave_no_partial_writes() -> crate::Result<()> {
    let (dir, app) = fixture();
    checklist_coins(&crate::connect(&dir.path().join("test.sqlite3"))?)?;
    let ok = StatusCode::OK;
    let bad = StatusCode::BAD_REQUEST;
    let missing = StatusCode::NOT_FOUND;
    let forbidden = request(PROXY, HOST, LISTS).method("POST");
    send(&app, forbidden, Body::empty(), StatusCode::FORBIDDEN).await;
    for data in [
        json!({"name":" ","muenzen":[]}),
        json!({"name":"N".repeat(101),"muenzen":[]}),
        json!({"name":"A\0B","muenzen":[]}),
        json!({"name":"A","muenzen":["M09876"]}),
        json!({"name":"A","muenzen":[1]}),
        json!({"name":"A","muenzen":{}}),
        json!({"name":"A","muenzen":[],"version":1}),
    ] {
        write_list(&app, "POST", LISTS, data, bad).await;
    }
    let unknown = json!({"name":"A","muenzen":["M9876","M9999"]});
    write_list(&app, "POST", LISTS, unknown, missing).await;
    assert_eq!(lists(&app).await, json!([]));
    let empty = json!({"name":"Ä".repeat(100),"muenzen":[]});
    let created = write_list(&app, "POST", LISTS, empty, ok).await;
    let list = format!("{LISTS}/{}", created["id"].as_str().unwrap());
    let invalid = json!({"muenzen":["M10000","M9999"]});
    write_list(&app, "PATCH", &list, invalid, missing).await;
    assert_eq!(lists(&app).await[0]["eintraege"], json!([]));
    write_list(&app, "PATCH", &list, json!({"muenzen":["M9876"]}), ok).await;
    let before = lists(&app).await;
    assert_eq!(before[0]["version"], 2);
    let entry = format!(
        "{list}/{}",
        before[0]["eintraege"][0]["id"].as_str().unwrap()
    );
    for (path, data) in [
        (&list, json!({"name":"A","muenzen":[],"version":2})),
        (&list, json!({"name":"A"})),
        (&list, json!({"name":" ","version":2})),
        (&entry, json!({"gefunden":1,"version":1})),
        (
            &entry,
            json!({"gefunden":true,"version":1,"ausgewaehlt":true}),
        ),
        (&entry, json!({"gefunden":true,"version":"1"})),
    ] {
        write_list(&app, "PATCH", path, data, bad).await;
    }
    for path in [&list, &entry] {
        write_list(&app, "DELETE", path, json!({}), bad).await;
    }
    assert_eq!(lists(&app).await, before);
    Ok(())
}

#[test]
fn schema_five_keeps_drafts_pictures_lists_and_historical_receipts() -> crate::Result<()> {
    use crate::{draft, listen, orte, store};
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("test.sqlite3");
    let old = rusqlite::Connection::open(&path)?;
    old.execute_batch(PREVIOUS_SCHEMA)?;
    old.execute_batch(draft::SCHEMA)?;
    old.execute_batch(listen::SCHEMA)?;
    checklist_coins(&old)?;
    old.execute_batch(r#"
        PRAGMA user_version=5;
        INSERT INTO checklists(id,name) VALUES('list','Test');
        INSERT INTO checklist_entries(id,list_id,num) VALUES('entry','list',9876);
        INSERT INTO batches(id,box,sheet,mode,notes) VALUES('pending','TEST',2,'einseitig','');
        INSERT INTO pictures VALUES('new','TEST','sheet','detail',64,64,'other','png','');
        INSERT INTO files VALUES('new',X'0203');
        INSERT INTO previews VALUES('new',X'05');
        INSERT INTO drafts VALUES('pending',4,'{"ergebnis":{"serie":"pending","muenzen":[{"typ":"A"}]},"notiz":"Prüfen"}','stale',NULL);
        INSERT INTO drafts VALUES('sheet',3,'{"ergebnis":{"serie":"sheet","muenzen":[]},"notiz":"OK"}','old',
            '{"serie":"sheet","nummern":["M9876","M10000"],"anzahl":2,"sicherung":"test.sqlite3"}');
        UPDATE coins SET position='einzeln', details='{"vorn":[1,2,3,4],"hinten":null}';
        INSERT INTO changes(num,version,previous) VALUES(9876,1,
            '{"reihe":1,"fach":3,"fotoVorn":"pic","fotoHinten":null,"vorn":[10,11,12,13]}');
        UPDATE coins SET version=2,front='new' WHERE num=9876;
    "#)?;
    let expected_list = listen::all(&old)?;
    let original = "SELECT num,batch,row_no,pocket,position,front,back,type_id,details,version FROM coins ORDER BY num";
    let rows = |db: &rusqlite::Connection| -> crate::Result<Vec<Vec<rusqlite::types::Value>>> {
        Ok(db
            .prepare(original)?
            .query_map([], |row| (0..10).map(|i| row.get(i)).collect())?
            .collect::<rusqlite::Result<_>>()?)
    };
    let before = rows(&old)?;
    drop(old);
    for _ in 0..2 {
        let db = crate::init(&path)?;
        assert_eq!(rows(&db)?, before);
        assert_eq!(listen::all(&db)?, expected_list);
        let catalog = store::collection(&db)?;
        assert_eq!(catalog["bereiche"].as_object().unwrap().len(), 2);
        let coin = &catalog["muenzen"][0];
        assert_eq!(coin["bereich"], "B1");
        assert_eq!(coin["fach"], 1);
        assert_eq!(coin["aufnahmen"][0]["fach"], 3);
        assert_eq!(coin["aufnahmen"][0]["vorn"], json!([10, 11, 12, 13]));
        assert_eq!(coin["aufnahmen"][1]["fotoVorn"], "new");
        assert_eq!(
            db.query_one("SELECT avif FROM files WHERE id='pic'", [], |r| r
                .get::<_, Vec<u8>>(0))?,
            vec![0, 1]
        );
        let open = draft::read(&db, "pending")?;
        assert_eq!(open["version"], 4);
        assert_eq!(open["notiz"], "Prüfen");
        assert_eq!(open["ergebnis"]["muenzen"][0]["typ"], "A");
        assert!(open["vorschau"].is_null());
        let receipt = orte::receipt(&db, "R1")?;
        assert_eq!(receipt["nummern"], json!(["M9876", "M10000"]));
        assert_eq!(receipt["sicherung"], "test.sqlite3");
        assert_eq!(draft::read(&db, "sheet")?["beleg"], receipt);
        assert_eq!(orte::receipts(&db)?, json!([receipt]));
        assert_eq!(
            draft::run(
                &db,
                "sheet",
                "uebernehmen",
                &json!({"serie":"sheet","version":3,"vorschau":"old"})
            )?,
            receipt
        );
        assert_eq!(crate::cli::status(&db)?["verweise"], 0);
    }
    let backups = std::fs::read_dir(dir.path())?
        .filter_map(|e| e.ok())
        .filter(|e| e.file_name().to_string_lossy().starts_with("sicherung-"))
        .collect::<Vec<_>>();
    assert_eq!(backups.len(), 1);
    let restored = crate::connect(&backups[0].path())?;
    assert_eq!(crate::schema_version(&restored)?, 5);
    assert_eq!(rows(&restored)?, before);
    assert_eq!(listen::all(&restored)?, expected_list);
    assert!(restored.prepare("SELECT * FROM areas").is_err());
    Ok(())
}

#[test]
fn schema_seven_upgrade_preserves_cover_choice_and_protects_the_old_copy() -> crate::Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("test.sqlite3");
    let db = crate::init(&path)?;
    db.execute_batch(
        "DROP TABLE operation_receipts;
        PRAGMA user_version=7;
        INSERT INTO containers(id,name,kind) VALUES('TEST','Test','Album');
        INSERT INTO pictures VALUES('pic','TEST',NULL,'einband',64,64,'dummy','png','');
        INSERT INTO files VALUES('pic',X'01');
        INSERT INTO previews VALUES('pic',X'01');",
    )?;
    drop(db);
    for _ in 0..2 {
        let db = crate::init(&path)?;
        assert_eq!(crate::schema_version(&db)?, crate::SCHEMA_VERSION);
        assert!(crate::orte::box_info(&db, "TEST")?["einband"].is_null());
        assert!(!db.prepare("SELECT 1 FROM operation_receipts")?.exists([])?);
    }
    let backups = std::fs::read_dir(dir.path())?
        .filter_map(Result::ok)
        .filter(|f| {
            f.file_name()
                .to_string_lossy()
                .starts_with("sicherung-migration-")
        })
        .collect::<Vec<_>>();
    assert_eq!(backups.len(), 1);
    let restored = crate::connect(&backups[0].path())?;
    assert_eq!(crate::schema_version(&restored)?, 7);
    assert!(
        restored
            .prepare("SELECT 1 FROM operation_receipts")
            .is_err()
    );
    Ok(())
}

#[test]
fn schema_five_fails_atomically_on_ambiguous_locations() -> crate::Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("original.sqlite3");
    let old = rusqlite::Connection::open(&path)?;
    old.execute_batch(PREVIOUS_SCHEMA)?;
    old.execute_batch(crate::draft::SCHEMA)?;
    old.execute_batch(crate::listen::SCHEMA)?;
    checklist_coins(&old)?;
    old.execute_batch(
        "PRAGMA user_version=5;
        UPDATE coins SET position='oben' WHERE num=9876;
        UPDATE coins SET pocket=1,position='OBEN' WHERE num=10000;",
    )?;
    assert!(crate::init(&path).is_err());
    assert_eq!(crate::schema_version(&old)?, 5);
    assert!(old.prepare("SELECT * FROM areas").is_err());
    assert!(old.prepare("SELECT * FROM old_coins").is_err());
    assert_eq!(crate::cli::status(&old)?["muenzen"], 2);
    Ok(())
}

fn authenticated(role: &str, method: &str, path: &str) -> Builder {
    let peer = SocketAddr::new(PROXY.parse().unwrap(), 4321);
    Request::builder()
        .uri(path)
        .method(method)
        .extension(ConnectInfo(peer))
        .header("host", HOST)
        .header("origin", ORIGIN)
        .header("content-type", "application/json")
        .header("x-numismatik", "1")
        .header("x-authentik-uid", "test")
        .header("x-archiv-rolle", role)
}

#[tokio::test]
async fn contract_matches_routes_methods_and_effective_roles() {
    use std::collections::BTreeSet;
    let (_dir, app) = fixture();
    let spec = json_body(
        send(
            &app,
            authenticated("lesen", "GET", "/api/v1/openapi.json"),
            Body::empty(),
            StatusCode::OK,
        )
        .await,
    )
    .await;
    assert_eq!(spec["openapi"], "3.1.0");
    assert_eq!(spec["info"]["version"], env!("CARGO_PKG_VERSION"));
    let paths = spec["paths"].as_object().unwrap();
    // Nach beiden Richtungen prüfen. Axum nennt die erlaubten Methoden
    // für jeden Pfad, der Quelltextvergleich findet vergessene neue Pfade.
    let mut ids = BTreeSet::new();
    for code in [include_str!("web.rs"), include_str!("operations.rs")] {
        for rest in code.split("\"/api/v1/").skip(1) {
            let suffix = rest.split('"').next().unwrap();
            if !suffix.is_empty() {
                assert!(
                    paths.contains_key(&format!("/api/v1/{suffix}")),
                    "Vertrag fehlt für {suffix}"
                );
            }
        }
    }
    for (path, routes) in paths {
        let target = path.replace("{id}", "TEST").replace("{eintrag}", "M0001");
        let probe = send(
            &app,
            authenticated("verwalten", "OPTIONS", &target),
            Body::empty(),
            StatusCode::METHOD_NOT_ALLOWED,
        )
        .await;
        let methods: BTreeSet<_> = probe.headers()["allow"]
            .to_str()
            .unwrap()
            .split(',')
            .map(str::trim)
            .filter(|s| *s != "HEAD")
            .map(str::to_ascii_lowercase)
            .collect();
        let routes = routes.as_object().unwrap();
        assert_eq!(methods, routes.keys().cloned().collect(), "{path}");
        for (verb, op) in routes {
            let method = verb.to_ascii_uppercase();
            assert!(ids.insert(op["operationId"].as_str().unwrap()));
            let minimum = match (path.starts_with("/api/v1/verwaltung/"), verb.as_str()) {
                (true, _) => "verwalten",
                (false, "get") => "lesen",
                (false, "post") if path == "/api/v1/export.ods" => "lesen",
                _ => "bearbeiten",
            };
            assert_eq!(op["x-required-role"], minimum, "{method} {path}");
            assert!(op["responses"]["403"].is_object());
            if verb != "get" {
                assert!(
                    op["parameters"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .any(|p| p["name"] == "X-Numismatik" && p["required"] == true)
                );
            }
            for role in ["lesen", "bearbeiten"] {
                if minimum == "verwalten" || (minimum == "bearbeiten" && role == "lesen") {
                    let denied = send(
                        &app,
                        authenticated(role, &method, &target),
                        "{}",
                        StatusCode::FORBIDDEN,
                    )
                    .await;
                    assert!(json_body(denied).await["error"].is_string());
                }
            }
        }
    }
}

#[tokio::test]
async fn cover_changes_keep_images_and_check_ownership_version_and_role() -> crate::Result<()> {
    let (dir, app) = fixture();
    let db = crate::connect(&dir.path().join("test.sqlite3"))?;
    db.execute_batch(
        "INSERT INTO containers(id,name,kind) VALUES ('A','Album A','Album'),('B','Album B','Album');
         INSERT INTO batches(id,box,mode,notes,finished) VALUES
            ('done','A','einseitig','',CURRENT_TIMESTAMP),('open','A','einseitig','',NULL);
         INSERT INTO pictures VALUES
            ('front','A','done','vorn',64,64,'1','png',''),
            ('detail','A','done','detail',64,64,'2','png',''),
            ('pending','A','open','detail',64,64,'3','png',''),
            ('other','B',NULL,'einband',64,64,'4','png',''),
            ('original','A',NULL,'einband',64,64,'5','png','');",
    )?;
    let path = "/api/v1/aufbewahrung/A";
    let patch = async |data: Value, status: StatusCode| {
        json_body(
            send(
                &app,
                authenticated("bearbeiten", "PATCH", path),
                data.to_string(),
                status,
            )
            .await,
        )
        .await
    };
    let select = json!({"version":1,"einband":"detail"});
    send(
        &app,
        authenticated("lesen", "PATCH", path),
        select.to_string(),
        StatusCode::FORBIDDEN,
    )
    .await;
    for bad in [
        json!("front"),
        json!("pending"),
        json!("other"),
        json!("missing"),
        json!(42),
    ] {
        patch(
            json!({"version":1,"einband":bad,"name":"Falsch"}),
            StatusCode::BAD_REQUEST,
        )
        .await;
    }
    patch(json!({"version":1}), StatusCode::BAD_REQUEST).await;
    let ok = StatusCode::OK;
    let saved = patch(select.clone(), ok).await;
    assert_eq!(saved["name"], "Album A");
    assert_eq!(saved["einband"], "detail");
    assert_eq!(saved["version"], 2);
    patch(select, StatusCode::CONFLICT).await;
    assert_eq!(
        patch(json!({"version":2,"einband":"detail"}), ok).await,
        saved
    );
    db.execute("UPDATE batches SET finished=NULL WHERE id='done'", [])?;
    let collection = crate::store::collection(&db)?;
    assert_eq!(collection["fotos"]["detail"]["seite"], "detail");
    assert_eq!(collection["alben"]["A"], saved);
    assert_eq!(
        patch(json!({"version":2,"name":"Neu"}), ok).await["einband"],
        "detail"
    );
    let combined = patch(json!({"version":3,"name":"Test","einband":"original"}), ok).await;
    assert_eq!(combined["einband"], "original");
    assert_eq!(combined["version"], 4);
    let cleared = patch(json!({"version":4,"einband":null}), ok).await;
    assert_eq!(cleared["name"], "Test");
    assert!(cleared["einband"].is_null());
    assert_eq!(
        db.query_one("SELECT count(*) FROM pictures", [], |r| r.get::<_, i64>(0))?,
        5
    );
    Ok(())
}

#[test]
fn schema_six_preserves_the_original_cover_and_container_version() -> crate::Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("test.sqlite3");
    let db = crate::init(&path)?;
    db.execute_batch(
        "DROP TABLE operation_receipts;
         ALTER TABLE containers DROP COLUMN cover;
         INSERT INTO containers(id,name,kind,version) VALUES('A','Test','Album',3);
         INSERT INTO pictures VALUES('pic','A',NULL,'einband',64,64,'1','png','');
         INSERT INTO files VALUES('pic',X'01');
         INSERT INTO previews VALUES('pic',X'02');
         PRAGMA user_version=6;",
    )?;
    drop(db);
    let db = crate::init(&path)?;
    let album = crate::orte::box_info(&db, "A")?;
    assert_eq!(album["version"], 3);
    assert_eq!(album["einband"], "pic");
    crate::orte::save_box(&db, Some("A"), &json!({"version":3,"einband":null}))?;
    drop(db);
    assert!(crate::orte::box_info(&crate::init(&path)?, "A")?["einband"].is_null());
    Ok(())
}

#[tokio::test]
async fn api_transactions_validate_payloads_versions_and_location_links() {
    let (_dir, app) = fixture();
    let invoke = async |method: &str, path: &str, data: Value, code: StatusCode| {
        json_body(
            send(
                &app,
                authenticated("bearbeiten", method, path),
                data.to_string(),
                code,
            )
            .await,
        )
        .await
    };
    let ok = StatusCode::OK;
    for id in ["A", "B"] {
        let result = invoke(
            "POST",
            "/api/v1/aufbewahrung",
            json!({"id":id,"name":"Probe","art":"Kiste"}),
            ok,
        )
        .await;
        assert_eq!(result["id"], id);
    }
    let area = invoke(
        "POST",
        "/api/v1/bereiche",
        json!({"album":"A","blatt":2,"name":"Einlage"}),
        ok,
    )
    .await;
    let url = format!("/api/v1/bereiche/{}", area["id"].as_str().unwrap());
    let saved = invoke(
        "PATCH",
        &url,
        json!({"album":"B","blatt":3,"version":1}),
        ok,
    )
    .await;
    assert_eq!(saved["id"], area["id"]);
    assert_eq!(saved["version"], 2);
    invoke(
        "PATCH",
        &url,
        json!({"name":"Veraltet","version":1}),
        StatusCode::CONFLICT,
    )
    .await;
    assert_eq!(invoke("GET", &url, Value::Null, ok).await, saved);
    for (path, status) in [
        ("/api/v1/muenzen?seite=0", 400),
        ("/api/v1/fotos/TEST/ausschnitt?x=-1", 400),
        ("/api/v1/fehlend", 404),
    ] {
        let data = invoke(
            "GET",
            path,
            Value::Null,
            StatusCode::from_u16(status).unwrap(),
        )
        .await;
        assert!(data["error"].is_string());
    }
    for path in [
        "/verwaltung",
        "/verwaltung/integritaet",
        "/verwaltung/erstimport",
        "/verwaltung/sicherungen",
    ] {
        send(
            &app,
            authenticated("bearbeiten", "GET", path),
            Body::empty(),
            StatusCode::FORBIDDEN,
        )
        .await;
    }
    let dup = authenticated("lesen", "POST", "/api/v1/aufbewahrung")
        .header("x-archiv-rolle", "verwalten");
    send(&app, dup, "{}", StatusCode::FORBIDDEN).await;
}
