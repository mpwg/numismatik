// SPDX-License-Identifier: AGPL-3.0-or-later
//! Der vorgeschaltete Dienst ersetzt Identitätsangaben, bevor er Anfragen
//! weiterleitet. Die TCP-Gegenstelle und der Host werden in web.rs geprüft.
use crate::{Error, Result};
use axum::{
    extract::{MatchedPath, Request},
    http::Method,
};

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Debug, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Role {
    Lesen,
    Bearbeiten,
    Verwalten,
}

pub(super) fn required(method: &Method, route: &str) -> Role {
    if route.starts_with("/verwaltung") || route.starts_with("/api/v1/verwaltung/") {
        Role::Verwalten
    } else if matches!(*method, Method::GET | Method::HEAD)
        || (method == Method::POST && route == "/api/v1/export.ods")
    {
        Role::Lesen
    } else {
        Role::Bearbeiten
    }
}

pub(super) fn identify(req: &Request, local: bool) -> Result<Role> {
    // Der dokumentierte lokale Einzelplatzbetrieb hat keinen Proxy.
    // In diesem Modus niemals Rollen aus HTTP-Feldern lesen.
    if local {
        return Ok(Role::Verwalten);
    }
    let one = |key| {
        let mut values = req.headers().get_all(key).iter();
        let value = values.next()?.to_str().ok()?.trim();
        (!value.is_empty() && values.next().is_none()).then_some(value)
    };
    one("x-authentik-uid").ok_or_else(|| Error::new(401, "Anmeldung erforderlich."))?;
    let role = one("x-archiv-rolle")
        .unwrap_or("")
        .split('|')
        .filter_map(|s| match s.trim() {
            "lesen" => Some(Role::Lesen),
            "bearbeiten" => Some(Role::Bearbeiten),
            "verwalten" => Some(Role::Verwalten),
            _ => None,
        })
        .max()
        .ok_or_else(|| Error::new(403, "Keine Archivrolle zugewiesen."))?;
    let route = req
        .extensions()
        .get::<MatchedPath>()
        .map_or("", MatchedPath::as_str);
    if role < required(req.method(), route) {
        return Err(Error::new(403, "Keine Berechtigung für diesen Vorgang."));
    }
    Ok(role)
}

#[cfg(test)]
mod tests {
    use crate::web::{App, router};
    use axum::{
        body::{Body, to_bytes},
        extract::ConnectInfo,
        http::{Request, StatusCode},
    };
    use std::{net::SocketAddr, sync::Arc};
    use tokio::sync::Semaphore;
    use tower::ServiceExt;
    #[tokio::test]
    async fn role_checks_cover_pages_legacy_api_and_v1() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("roles.sqlite3");
        crate::init(&db).unwrap();
        let peer: SocketAddr = "192.0.2.1:8000".parse().unwrap();
        let app = router(App {
            db,
            proxy: Some(peer.ip()),
            origin: Some("https://test.example".into()),
            processing: Arc::new(Semaphore::new(1)),
            uploads: Arc::new(Semaphore::new(1)),
            snapshots: Arc::default(),
            reports: Arc::new(Semaphore::new(1)),
        });
        for (role, method, path, code) in [
            (None, "GET", "/api/v1/bestand", 401),
            (Some(""), "GET", "/api/v1/bestand", 403),
            (Some("unbekannt"), "GET", "/api/fotos/abc", 403),
            (None, "GET", "/export", 401),
            (Some("lesen"), "GET", "/export", 200),
            (Some("lesen"), "GET", "/muenzen/M0042", 200),
            (Some("lesen"), "GET", "/api/v1/muenzen/M0042", 404),
            (Some("lesen"), "GET", "/api/v1/bestand", 200),
            (Some("lesen"), "POST", "/api/listen", 403),
            (Some("lesen"), "POST", "/api/v1/export.ods", 422),
            (Some("lesen"), "PATCH", "/api/v1/muenzen/M0042", 403),
            (Some("bearbeiten"), "POST", "/api/v1/checklisten", 200),
            (
                Some("bearbeiten"),
                "GET",
                "/api/v1/verwaltung/integritaet",
                403,
            ),
            (Some("verwalten|lesen"), "GET", "/api/v1/sitzung", 200),
        ] {
            let mut r = Request::builder()
                .method(method)
                .uri(path)
                .header("host", "test.example")
                .header("content-type", "application/json")
                .header("x-numismatik", "1")
                .extension(ConnectInfo(peer));
            if let Some(role) = role {
                r = r
                    .header("x-authentik-uid", "synthetisch")
                    .header("x-archiv-rolle", role);
            }
            let res = app
                .clone()
                .oneshot(
                    r.body(Body::from(r#"{"name":"Liste","muenzen":[]}"#))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(
                res.status(),
                StatusCode::from_u16(code).unwrap(),
                "{method} {path}"
            );
            if path.ends_with("sitzung") {
                assert_eq!(
                    to_bytes(res.into_body(), 1024).await.unwrap(),
                    r#"{"rolle":"verwalten"}"#
                );
            }
        }
    }
}
