// SPDX-License-Identifier: AGPL-3.0-or-later
//! Dieselben reinen TypeScript-Regeln wie im Browser. Keine Daten als Code,
//! keine Dateisystem-, Netzwerk- oder Laufzeitmodule im JS-Kontext.
use super::{App, slot};
use crate::{Error, Result, check, store};
use axum::{
    extract::{Path, Query, State},
    http::header,
    response::{IntoResponse, Response},
};
use rquickjs::{Context, Function, Runtime};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::time::{Duration, Instant};

type Filters = BTreeMap<String, String>;
pub(super) fn evaluate(input: String) -> Result<String> {
    let failure = |_| Error::new(500, "Auswertung konnte nicht abgeschlossen werden.");
    let rt = Runtime::new().map_err(failure)?;
    rt.set_memory_limit(192 * 1024 * 1024);
    let start = Instant::now();
    rt.set_interrupt_handler(Some(Box::new(move || {
        start.elapsed() > Duration::from_secs(10)
    })));
    let ctx = Context::full(&rt).map_err(failure)?;
    ctx.with(|ctx| {
        let run: Function = ctx
            .eval(concat!(
                "(function(){const module={exports:{}}; const exports=module.exports;\n",
                include_str!(concat!(env!("OUT_DIR"), "/auswertung.cjs")),
                "\nreturn module.exports.auswertung;})()"
            ))
            .map_err(failure)?;
        run.call((input,)).map_err(failure)
    })
}
pub(super) const FILTERS: &[&str] = &[
    "q",
    "jahrstatus",
    "typ",
    "aufbewahrung",
    "bereich",
    "blatt",
    "einschaetzung",
    "hinweis",
    "wert",
    "sortierung",
    "seite",
    "pruefliste",
    "grund",
    "begutachtung",
    "standort",
];
fn validate(filters: &Filters) -> Result<()> {
    for (key, value) in filters {
        let v = value.as_str();
        check(
            match key.as_str() {
                "seite" | "blatt" => v.parse::<u32>().is_ok_and(|n| n > 0),
                "pruefliste" | "begutachtung" | "wert" | "standort" => matches!(v, "0" | "1"),
                "sortierung" => matches!(v, "platz" | "jahr" | "hoch" | "niedrig"),
                "grund" => matches!(v, "jahr" | "fotos" | "typ" | "weitere"),
                "jahrstatus" => matches!(v, "abgelesen" | "vermutet" | "offen"),
                "hinweis" => matches!(v, "zuerst" | "weitere" | "alle"),
                k => FILTERS.contains(&k) && v.len() <= 2048,
            },
            "Ungültiger Suchparameter.",
        )?;
    }
    Ok(())
}
// Die Reihenfolge stammt aus der gleichen Auswertung wie die reguläre API.
// Nur die ersten 32 Treffer, ihre Typen und die nötigen Fotoangaben senden.
pub(super) fn start(db: &rusqlite::Connection) -> Result<Value> {
    let mut data = store::report_data(db, false)?;
    let result: Value = serde_json::from_str(&evaluate(
        json!({"daten":data,"filter":{},"format":"liste"}).to_string(),
    )?)?;
    data["gesamt"] = result["gesamt"].clone();
    data["muenzen"] = result["sicher"].clone();
    let mut kinds = std::collections::HashSet::new();
    let mut ids = std::collections::HashSet::new();
    for coin in data["muenzen"]
        .as_array()
        .ok_or_else(|| Error::bad("Trefferliste fehlt."))?
    {
        if let Some(kind) = coin["typ"].as_str() {
            kinds.insert(kind.to_owned());
        }
        for field in ["fotoVorn", "fotoHinten"] {
            if let Some(id) = coin[field].as_str() {
                ids.insert(id.to_owned());
            }
        }
    }
    if let Some(types) = data["ausgaben"].as_object_mut() {
        types.retain(|kind, _| kinds.contains(kind));
    }
    let mut photos = store::photo_rows(db, None, true)?;
    photos.retain(|p| p["id"].as_str().is_some_and(|id| ids.contains(id)));
    data["fotos"] = store::by_id(photos)?;
    Ok(data)
}

pub(super) fn pictures(db: &rusqlite::Connection, data: &Value) -> Result<Value> {
    let coins = data["muenzen"]
        .as_array()
        .ok_or_else(|| Error::bad("Trefferliste fehlt."))?;
    let mut versions = json!({});
    for coin in coins.iter().take(4) {
        if let Some(id) = coin["id"].as_str() {
            versions[id] = coin["version"].clone();
        }
    }
    Ok(json!({"versionen":versions,"bilder":crate::thumbnails::initial(db,coins,&data["fotos"])}))
}

async fn report(
    a: App,
    mode: &'static str,
    mut filter: Filters,
    id: Option<String>,
) -> Result<Response> {
    match mode {
        "bewertung" => check(
            filter.iter().all(|(k, v)| {
                k == "kilopreis" && v.parse::<f64>().is_ok_and(|n| (0.0..=1e12).contains(&n))
            }),
            "Ungültiger Kilopreis.",
        )?,
        "serien" => check(
            filter.iter().all(|(k, v)| k == "q" && v.len() <= 2048),
            "Ungültige Seriensuche.",
        )?,
        "werte" => check(filter.is_empty(), "Unerwartete Suchparameter.")?,
        _ => validate(&filter)?,
    }
    if mode == "bericht" {
        filter.insert("begutachtung".into(), "1".into());
    }
    let permit = slot(&a.reports).await?;
    let body = a
        .read(move |db| {
            let _permit = permit;
            let data = if mode == "werte" {
                json!({"ausgaben":store::issues(db)?})
            } else if let Some(id) = id {
                store::coin_view(db, &id)?
            } else {
                store::report_data(db, mode == "csv")?
            };
            let result = evaluate(json!({"daten":data,"filter":filter,"format":mode}).to_string())?;
            if mode != "liste" {
                return Ok(result);
            }
            // Nur für die angezeigte Seite die Bildhistorie ergänzen. Dieselbe
            // Lesetransaktion garantiert eine konsistente Reihenfolge und Version.
            let mut page: Value = serde_json::from_str(&result)?;
            let mut numbers = Vec::new();
            for group in ["sicher", "moeglich"] {
                for item in page[group]
                    .as_array()
                    .ok_or_else(|| Error::bad("Trefferliste fehlt."))?
                {
                    numbers.push(store::coin_number(item["id"].as_str().unwrap_or_default())?);
                }
            }
            let mut rows = store::by_id(store::page_coins(db, &numbers)?)?;
            for group in ["sicher", "moeglich"] {
                for item in page[group]
                    .as_array_mut()
                    .ok_or_else(|| Error::bad("Trefferliste fehlt."))?
                {
                    let id = item["id"].as_str().unwrap_or_default();
                    let full = rows
                        .get_mut(id)
                        .ok_or_else(|| Error::bad("Treffer fehlt."))?;
                    *item = full.take();
                }
            }
            Ok(page.to_string())
        })
        .await?;
    if mode == "csv" {
        Ok((
            [
                (header::CONTENT_TYPE, "text/csv; charset=utf-8"),
                (
                    header::CONTENT_DISPOSITION,
                    "attachment; filename=archiv.csv",
                ),
            ],
            body,
        )
            .into_response())
    } else {
        Ok(([(header::CONTENT_TYPE, "application/json")], body).into_response())
    }
}
pub(super) async fn list(State(a): State<App>, Query(f): Query<Filters>) -> Result<Response> {
    report(a, "liste", f, None).await
}
pub(super) async fn csv(State(a): State<App>, Query(f): Query<Filters>) -> Result<Response> {
    report(a, "csv", f, None).await
}
pub(super) async fn review(State(a): State<App>, Query(f): Query<Filters>) -> Result<Response> {
    report(a, "bericht", f, None).await
}
pub(super) async fn series(State(a): State<App>, Query(f): Query<Filters>) -> Result<Response> {
    report(a, "serien", f, None).await
}
pub(super) async fn sources(State(a): State<App>, Query(f): Query<Filters>) -> Result<Response> {
    report(a, "werte", f, None).await
}
pub(super) async fn value(
    State(a): State<App>,
    Path(id): Path<String>,
    Query(f): Query<Filters>,
) -> Result<Response> {
    report(a, "bewertung", f, Some(id)).await
}

#[test]
fn same_search_and_prices_as_browser() {
    let input = |format: &str| {
        json!({"format":format,"filter":{"q":"5S 1960"},"daten":{
        "alben":{},"bereiche":{},"ausgaben":{"t":{"name":"5 Schilling","katalog":741}},
        "muenzen":[{"id":"M0001","typ":"t","typSicher":true,"jahr":1960,"jahrStatus":"abgelesen","land":"AT","aufnahmen":[]}]
    }}).to_string()
    };
    let data = |mode| serde_json::from_str::<Value>(&evaluate(input(mode)).unwrap()).unwrap();
    assert_eq!(data("liste")["sicher"][0]["id"], "M0001");
    assert_eq!(data("bewertung")["merkmale"]["nennwert"], "5 Schilling");
    assert!(evaluate(input("csv")).unwrap().contains("M0001"));
    assert_eq!(data("serien")["serien"][0]["sicher"][0], "M0001");
    assert_eq!(data("werte")["ausgaben"][0]["typ"], "t");
    let priced = input("bewertung").replace(r#""q":"5S 1960""#, r#""kilopreis":"1000""#);
    let price: Value = serde_json::from_str(&evaluate(priced).unwrap()).unwrap();
    assert!(price["angebot"].is_number());
    assert_eq!(price["angebot"], price["bewertung"]["type"]["grams"]);
}
