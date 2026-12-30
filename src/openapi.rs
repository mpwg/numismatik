// SPDX-License-Identifier: AGPL-3.0-or-later
//! Maschinenlesbarer Vertrag der versionierten API. Keine Datenbankabfrage,
//! keine Hostnamen, Rollen oder Beispieldaten aus der laufenden Installation.
use super::{access, reports};
use axum::{Json, http::Method};
use serde_json::{Value, json};
use std::sync::LazyLock;

pub(super) async fn document() -> Json<Value> {
    static SPEC: LazyLock<Value> = LazyLock::new(specification);
    Json(SPEC.clone())
}

fn specification() -> Value {
    json!({
        "openapi":"3.1.0",
        "info":{
            "title":"Numismatik – Archiv-API",
            "version":env!("CARGO_PKG_VERSION"),
            "license":{"name":env!("CARGO_PKG_LICENSE"),"identifier":env!("CARGO_PKG_LICENSE")},
            "description":"Im Netzwerk authentifiziert der vorgeschaltete Authentik-Proxy jede Anfrage. Nur der Proxy setzt Identität und Rollen. Clients senden keine Rollenheader. Die Mindestrolle steht je Operation in x-required-role. Verwalten umfasst Bearbeiten und Lesen, Bearbeiten umfasst Lesen. Im lokalen Einzelplatzbetrieb gilt Verwalten ohne Anmeldung. Änderungen benötigen X-Numismatik mit dem Wert 1. Bei HTTP 409 den aktuellen Stand laden und die Änderung erneut prüfen."
        },
        "security":[{"AuthentikBrowser":[]},{"AuthentikBearer":[]}],
        "paths":paths(),
        "components":{
            "securitySchemes":{
                "AuthentikBrowser":{
                    "type":"apiKey","in":"cookie","name":"authentik_proxy",
                    "description":"Bestehende Browsersitzung am Proxy. Der Cookie-Name ist ein Beispiel und hängt von der Installation ab."
                },
                "AuthentikBearer":{
                    "type":"http","scheme":"bearer",
                    "description":"OAuth-Zugriffstoken für den Authentik-Proxy."
                }
            },
            "schemas":schemas(),
            "responses":errors()
        }
    })
}

fn schema(name: &str) -> Value {
    json!({"$ref":format!("#/components/schemas/{name}")})
}

fn response(description: &str, media: &str, body: Value) -> Value {
    json!({"description":description,"content":{(media):{"schema":body}}})
}

fn errors() -> Value {
    let mut errors = json!({});
    for (code, message) in [
        (
            "400",
            "Ungültige Parameter, Eingabedaten oder Bildzuordnung.",
        ),
        ("401", "Anmeldung erforderlich."),
        (
            "403",
            "Zugriff verweigert. Rolle, Ursprung oder X-Numismatik prüfen.",
        ),
        ("404", "Angeforderter oder referenzierter Datensatz fehlt."),
        (
            "409",
            "Veralteter Stand, abweichende Vorschau oder Konflikt mit dem Bestand.",
        ),
        ("408", "Zeitlimit für die Übertragung überschritten."),
        ("413", "Anfrage oder Datei überschreitet das Größenlimit."),
        ("415", "Nicht unterstützter Medientyp."),
        ("422", "JSON lässt sich nicht verarbeiten."),
        ("500", "Interner Fehler."),
        ("503", "Datenbank oder Verarbeitung belegt."),
    ] {
        errors[code] = response(message, "application/json", schema("Fehler"));
    }
    errors
}

fn filters(names: &[&str]) -> Vec<Value> {
    names.iter().map(|&name| {
        let flag = || choices(&["0", "1"]);
        let text = || string(2048);
        let (description, value) = match name {
            "q" => ("Suchtext, Nennwert, Serie oder Jahrgang. Höchstens 2048 UTF-8-Bytes.", text()),
            "kilopreis" => ("Angebotener Preis in Euro je Kilogramm.", json!({"type":"number","minimum":0,"maximum":1e12})),
            "jahrstatus" => ("Sicherheit des Jahrgangs.", schema("Jahrstatus")),
            "typ" => ("Typkennung.", text()),
            "aufbewahrung" => ("Behälterkennung. lose steht für Stücke ohne Behälter, :lose für den Behälter mit der Kennung lose.", text()),
            "bereich" => ("Bereichskennung.", text()),
            "blatt" => ("Blattnummer.", integer(1, u32::MAX)),
            "einschaetzung" => ("Gespeicherte Einschätzung.", schema("Einschaetzung")),
            "hinweis" => ("Stücke mit Werthinweisen nach Priorität.", choices(&["zuerst","weitere","alle"])),
            "wert" => ("1 beschränkt auf Stücke mit Preisspanne oder Katalogpreis.", flag()),
            "sortierung" => ("Sortierung nach Platz, Jahr oder Wert. Standard ist die Priorität, bei Begutachtung der Platz.", choices(&["platz","jahr","hoch","niedrig"])),
            "seite" => ("Nur bei der Münzsuche wirksam. Ab Seite 1 jeweils bis zu 32 Treffer pro Gruppe.", integer(1, u32::MAX)),
            "grund" => ("Prüfgrund der Münze.", choices(&["fotos","jahr","typ","weitere"])),
            "pruefliste" => ("1 beschränkt auf Stücke mit Prüfbedarf.", flag()),
            "begutachtung" => ("1 beschränkt auf ausgewählte Stücke und aktiviert das Begutachtungsformat für CSV. Beim Bericht immer aktiv.", flag()),
            "standort" => ("1 ergänzt die Standortangabe im Begutachtungsbericht und im CSV für die Begutachtung. Das reguläre CSV und die Münzsuche enthalten immer Ortsdaten.", flag()),
            _ => unreachable!("Suchparameter ohne Dokumentation"),
        };
        json!({"name":name,"in":"query","description":description,"schema":value})
    }).collect()
}

fn parameters(path: &str, write: bool) -> Vec<Value> {
    let mut params = match path {
        "/muenzen" | "/begutachtung" | "/export.csv" => filters(reports::FILTERS),
        "/serien" => filters(&["q"]),
        "/muenzen/{id}/bewertung" => filters(&["kilopreis"]),
        "/fotos/{id}/ausschnitt" => ["x","y","breite","hoehe"].map(|name| {
            let value = match name {
                "x" | "y" => integer(0, u32::MAX),
                _ => integer(1,1800),
            };
            json!({"name":name,"in":"query","required":true,"schema":value,
                "description":"Pixel im aufrechten Vollbild. Ursprung ist die linke obere Ecke. Das Rechteck muss vollständig im Bild liegen."})
        }).into(),
        _ => vec![],
    };
    for name in ["id", "eintrag"] {
        if path.contains(&format!("{{{name}}}")) {
            let kind = if name == "eintrag" && path.starts_with("/muenzen/") {
                "Uuid"
            } else if path.starts_with("/miniaturen/") {
                "Miniaturkennung"
            } else if path.starts_with("/muenzen/") {
                "Muenznummer"
            } else if path.starts_with("/checklisten/") || path.starts_with("/aufnahmen/") {
                "Uuid"
            } else {
                "Kennung"
            };
            params.push(json!({"name":name,"in":"path","required":true,"schema":schema(kind)}));
        }
    }
    if write {
        params.push(json!({"name":"X-Numismatik","in":"header","required":true,
            "description":"Für Änderungen erforderlich. Falls Origin gesetzt ist, muss der Ursprung übereinstimmen. Cross-Site-Anfragen werden abgewiesen.",
            "schema":{"type":"string","const":"1","example":"1"}}));
    }
    params
}

enum Body {
    Empty,
    Json(&'static str),
    Form(&'static str),
}

fn paths() -> Value {
    use Body::{Empty, Form, Json};
    let mut paths = json!({});
    let mut add = |method: Method,
                   path: &str,
                   operation: &str,
                   summary: &str,
                   body: Body,
                   success: Value| {
        let full = format!("/api/v1{path}");
        let write = method != Method::GET;
        let status = if write && path == "/aufnahmen" {
            "201"
        } else {
            "200"
        };
        let mut responses = json!({(status):success});
        let mut codes = vec!["401", "403"];
        if !matches!(path, "/sitzung" | "/openapi.json") {
            codes.extend(["400", "500", "503"]);
        }
        if path.contains("{id}")
            || (write
                && matches!(
                    path,
                    "/checklisten" | "/aufnahmen" | "/bereiche" | "/umsortieren"
                ))
        {
            codes.push("404");
        }
        if write && path != "/verwaltung/sicherungen" {
            codes.push("409");
        }
        if !matches!(body, Empty) {
            codes.extend(["413", "415"]);
        }
        if matches!(body, Form(_)) {
            codes.push("408");
        }
        if matches!(body, Json(_)) {
            codes.push("422");
        }
        for code in codes {
            responses[code] = json!({"$ref":format!("#/components/responses/{code}")});
        }
        let mut op = json!({"operationId":operation,"summary":summary,
            "x-required-role":access::required(&method,&full),
            "parameters":parameters(path,write),"responses":responses});
        if let Json(name) | Form(name) = body {
            let (media, description) = match body {
                Form(_) => (
                    "multipart/form-data",
                    "Höchstens 120 MiB einschließlich Formulardaten und 30 MiB je Bild. Mehrere Dateien mit demselben Feldnamen einzeln senden.",
                ),
                _ => ("application/json", "Höchstens 4 MiB."),
            };
            op["requestBody"] = json!({"required":true,"description":description,
                "content":{(media):{"schema":schema(name)}}});
        }
        paths[full][method.as_str().to_ascii_lowercase()] = op;
    };
    let data = |name| response("Erfolgreich.", "application/json", schema(name));
    let binary = |media| response("Bild.", media, binary_file());
    let download = |media: &str, description: &str, filename: &str| {
        let mut res = response(
            description,
            media,
            if media == "text/csv" {
                text()
            } else {
                binary_file()
            },
        );
        res["headers"] =
            json!({"Content-Disposition":{"schema":{"type":"string"},"example":filename}});
        res
    };
    add(
        Method::GET,
        "/openapi.json",
        "openapi",
        "OpenAPI-Vertrag laden",
        Empty,
        data("OpenApi"),
    );
    add(
        Method::GET,
        "/sitzung",
        "sitzung",
        "Wirksame Archivrolle lesen",
        Empty,
        data("Sitzung"),
    );
    add(
        Method::GET,
        "/bestand",
        "bestand",
        "Gesamten Bestand mit Bildverweisen laden",
        Empty,
        data("Bestand"),
    );
    add(
        Method::GET,
        "/start",
        "startseite",
        "Erste Treffer in Standardreihenfolge ohne Bilddaten lesen",
        Empty,
        data("Startseite"),
    );
    add(
        Method::GET,
        "/startbilder",
        "startbilder",
        "Kleine JPEG-Ausschnitte der ersten vier Treffer mit den zugehörigen Versionen lesen",
        Empty,
        data("Startbilder"),
    );
    add(
        Method::GET,
        "/katalog",
        "katalogIndex",
        "Bestandsindex ohne historische Bildzuordnungen lesen",
        Empty,
        data("Katalog"),
    );
    add(
        Method::GET,
        "/fotos/{id}/ansicht",
        "fotoAnzeigen",
        "Foto mit den abgebildeten Münzen und ihrer Bildhistorie laden",
        Empty,
        data("Bestand"),
    );
    add(
        Method::GET,
        "/aufbewahrung/{id}/ansicht",
        "behaelterAnzeigen",
        "Behälter mit Einbandwahl, Stücken und möglichen Zielorten laden",
        Empty,
        data("Katalog"),
    );
    add(
        Method::GET,
        "/bereiche/{id}/ansicht",
        "bereichAnzeigen",
        "Bereich mit seinen Stücken und möglichen Zielorten laden",
        Empty,
        data("Katalog"),
    );
    add(
        Method::GET,
        "/muenzen/{id}/ansicht",
        "muenzeAnzeigen",
        "Einzelstück mit seinem Typ, aktuellen Ort und zugehörigen Bildverweisen laden",
        Empty,
        data("Einzelansicht"),
    );
    add(
        Method::GET,
        "/muenzen",
        "muenzenSuchen",
        "Sichere und mögliche Treffer getrennt durchsuchen",
        Empty,
        data("Treffer"),
    );
    add(
        Method::GET,
        "/muenzen/{id}",
        "muenzeLesen",
        "Münze mit Ausgabe lesen",
        Empty,
        data("Exemplar"),
    );
    add(
        Method::PATCH,
        "/muenzen/{id}",
        "muenzeAendern",
        "Angaben zur Münze korrigieren",
        Json("Korrektur"),
        data("GeaenderteMuenze"),
    );
    add(
        Method::POST,
        "/muenzen/{id}/ort",
        "muenzeVerschieben",
        "Aktuellen Ort wechseln oder aufheben",
        Json("Ortswechsel"),
        data("Muenze"),
    );
    add(
        Method::GET,
        "/muenzen/{id}/zusatzfotos",
        "zusatzfotosLesen",
        "Zusatzfotos und Vormerkungen eines Exemplars laden",
        Empty,
        data("Zusatzfotos"),
    );
    add(
        Method::POST,
        "/muenzen/{id}/zusatzfotos",
        "zusatzfotoSpeichern",
        "Ein Foto oder ein Bildpaar nach Vorschau im Browser sichern und zur Prüfung vormerken",
        Form("Fotoupload"),
        data("Zusatzfotos"),
    );
    add(
        Method::PATCH,
        "/muenzen/{id}/zusatzfotos/{eintrag}",
        "fotopruefungAendern",
        "Vormerkung und Prüfaufträge eines Zusatzfotos ändern",
        Json("Fotopruefung"),
        data("Zusatzfotos"),
    );
    add(
        Method::POST,
        "/muenzen/{id}/hauptbilder",
        "hauptbilderAuswaehlen",
        "Ein vollständiges Bildpaar derselben Aufnahme zum Hauptbildpaar machen",
        Json("Hauptbilder"),
        data("Zusatzfotos"),
    );
    add(
        Method::GET,
        "/muenzen/{id}/bewertung",
        "bewertung",
        "Wert und Typmerkmale eines Stücks lesen",
        Empty,
        data("Bewertung"),
    );
    add(
        Method::GET,
        "/serien",
        "praegeserien",
        "Sichere und mögliche Treffer nach Prägeserie gruppieren",
        Empty,
        data("Praegeserien"),
    );
    add(
        Method::GET,
        "/werte",
        "werte",
        "Vergleichsdaten und Quellen zu den Ausgaben lesen",
        Empty,
        data("Werte"),
    );
    add(
        Method::GET,
        "/begutachtung",
        "begutachtung",
        "Alle sicheren Treffer der Auswahl zur Begutachtung lesen",
        Empty,
        data("Bericht"),
    );
    add(
        Method::POST,
        "/export.ods",
        "odsExport",
        "Münzen in der gewählten Reihenfolge mit Werten und Fotos als ODS herunterladen",
        Json("OdsAuswahl"),
        download(
            super::ods::MIME,
            "Vollständige Tabelle mit privaten Angaben und Fotos. Bei Abbruch der Übertragung die unvollständige Datei verwerfen.",
            "attachment; filename=Muenzliste-Komplett.ods",
        ),
    );
    add(
        Method::GET,
        "/export.csv",
        "csvExport",
        "Alle sicheren Treffer als CSV exportieren",
        Empty,
        download(
            "text/csv",
            "UTF-8 mit BOM, Semikolon als Trennzeichen und CRLF als Zeilenumbruch.",
            "attachment; filename=archiv.csv",
        ),
    );
    add(
        Method::GET,
        "/checklisten",
        "checklisten",
        "Checklisten mit Einträgen lesen",
        Empty,
        data("Checklisten"),
    );
    add(
        Method::POST,
        "/checklisten",
        "checklisteAnlegen",
        "Checkliste anlegen",
        Json("NeueCheckliste"),
        data("Listenkennung"),
    );
    add(
        Method::GET,
        "/checklisten/{id}",
        "checklisteLesen",
        "Checkliste lesen",
        Empty,
        data("Checkliste"),
    );
    add(
        Method::PATCH,
        "/checklisten/{id}",
        "checklisteAendern",
        "Liste umbenennen oder Münzen ergänzen",
        Json("ListenAenderung"),
        data("Listenkennung"),
    );
    add(
        Method::DELETE,
        "/checklisten/{id}",
        "checklisteLoeschen",
        "Liste mit aktueller Listenversion löschen",
        Json("Version"),
        data("Listenkennung"),
    );
    add(
        Method::PATCH,
        "/checklisten/{id}/{eintrag}",
        "eintragMarkieren",
        "Fundstatus mit aktueller Eintragsversion setzen",
        Json("Fundstatus"),
        data("Listenkennung"),
    );
    add(
        Method::DELETE,
        "/checklisten/{id}/{eintrag}",
        "eintragLoeschen",
        "Eintrag mit aktueller Eintragsversion löschen",
        Json("Version"),
        data("Listenkennung"),
    );
    add(
        Method::GET,
        "/aufbewahrung",
        "aufbewahrung",
        "Behälter und Bereiche lesen",
        Empty,
        data("Aufbewahrung"),
    );
    add(
        Method::POST,
        "/aufbewahrung",
        "behaelterAnlegen",
        "Behälter anlegen",
        Json("NeuerBehaelter"),
        data("Behaelter"),
    );
    add(
        Method::GET,
        "/aufbewahrung/{id}",
        "behaelterLesen",
        "Behälter lesen",
        Empty,
        data("Behaelter"),
    );
    add(
        Method::PATCH,
        "/aufbewahrung/{id}",
        "behaelterUmbenennen",
        "Namen oder Einband des Behälters ändern",
        Json("BehaelterAenderung"),
        data("Behaelter"),
    );
    add(
        Method::GET,
        "/bereiche",
        "bereiche",
        "Bereiche lesen",
        Empty,
        data("Bereiche"),
    );
    add(
        Method::POST,
        "/bereiche",
        "bereichAnlegen",
        "Bereich anlegen",
        Json("NeuerBereich"),
        data("Bereich"),
    );
    add(
        Method::GET,
        "/bereiche/{id}",
        "bereichLesen",
        "Bereich lesen",
        Empty,
        data("Bereich"),
    );
    add(
        Method::PATCH,
        "/bereiche/{id}",
        "bereichAendern",
        "Bereich umbenennen oder mit Inhalt verschieben",
        Json("BereichsAenderung"),
        data("Bereich"),
    );
    add(
        Method::GET,
        "/fotos/{id}",
        "foto",
        "Vollbild als AVIF laden",
        Empty,
        binary("image/avif"),
    );
    add(
        Method::GET,
        "/miniaturen/{id}",
        "miniatur",
        "Vorab berechneten Münzausschnitt als JPEG laden",
        Empty,
        binary("image/jpeg"),
    );
    add(
        Method::GET,
        "/vorschau/{id}",
        "vorschaubild",
        "Vorschaubild als AVIF laden",
        Empty,
        binary("image/avif"),
    );
    add(
        Method::GET,
        "/fotos/{id}/ausschnitt",
        "ausschnitt",
        "Rechteckigen Bildausschnitt als JPEG laden",
        Empty,
        binary("image/jpeg"),
    );
    add(
        Method::GET,
        "/aufnahmen",
        "aufnahmen",
        "Serien und Behälter auflisten",
        Empty,
        data("Aufnahmen"),
    );
    add(
        Method::POST,
        "/aufnahmen",
        "aufnahmeAnlegen",
        "Aufnahmeserie anlegen oder wieder öffnen",
        Form("Aufnahmeformular"),
        data("Aufnahme"),
    );
    add(
        Method::GET,
        "/aufnahmen/{id}",
        "aufnahmeLesen",
        "Serie mit Entwurf lesen",
        Empty,
        data("Entwurf"),
    );
    add(
        Method::PATCH,
        "/aufnahmen/{id}",
        "kontrollzahlAendern",
        "Kontrollzahl einer offenen Serie ändern",
        Json("Kontrollzahl"),
        data("Aufnahme"),
    );
    add(
        Method::GET,
        "/aufnahmen/{id}/entwurf",
        "entwurfLesen",
        "Entwurf mit Serie lesen",
        Empty,
        data("Entwurf"),
    );
    add(
        Method::POST,
        "/aufnahmen/{id}/entwurf",
        "entwurfSpeichern",
        "Entwurf speichern und vorige Vorschau verwerfen",
        Json("EntwurfSpeichern"),
        data("Entwurfsstand"),
    );
    add(
        Method::POST,
        "/aufnahmen/{id}/pruefen",
        "entwurfPruefen",
        "Übernahme simulieren und Vorschau erzeugen",
        Json("EntwurfPruefen"),
        data("Vorschau"),
    );
    add(
        Method::POST,
        "/aufnahmen/{id}/uebernehmen",
        "entwurfUebernehmen",
        "Geprüften Stand nach Sicherung übernehmen oder vorhandenen Beleg zurückgeben",
        Json("Freigabe"),
        data("Beleg"),
    );
    add(
        Method::GET,
        "/aufnahmen/{id}/export",
        "aufnahmeExport",
        "Serie mit Bildern und Zuordnungen exportieren",
        Empty,
        download(
            "application/gzip",
            "Tar-Archiv mit AVIF-Bildern, serie.json und ergebnis.json.",
            "attachment; filename=serie-{id}.tar.gz",
        ),
    );
    add(
        Method::GET,
        "/belege",
        "belege",
        "Alle Übernahmebelege lesen",
        Empty,
        data("Belege"),
    );
    add(
        Method::GET,
        "/belege/{id}",
        "belegLesen",
        "Übernahmebeleg lesen",
        Empty,
        data("Beleg"),
    );
    add(
        Method::POST,
        "/umsortieren",
        "umsortieren",
        "Fachwechsel einer Reihe prüfen oder nach Sicherung übernehmen",
        Form("Umsortierung"),
        data("Tauschergebnis"),
    );
    add(
        Method::GET,
        "/verwaltung/integritaet",
        "integritaet",
        "Datenbank und Verweise prüfen",
        Empty,
        data("Integritaet"),
    );
    add(
        Method::POST,
        "/verwaltung/sicherungen",
        "sicherung",
        "Geprüfte Sicherung auf dem Server erstellen",
        Empty,
        data("Sicherung"),
    );
    add(
        Method::POST,
        "/verwaltung/erstimport",
        "erstimport",
        "Erstimport in ein leeres Archiv prüfen oder nach Sicherung übernehmen",
        Form("Importformular"),
        data("Importergebnis"),
    );
    paths
}

fn text() -> Value {
    json!({"type":"string"})
}
fn string(limit: u32) -> Value {
    json!({"type":"string","maxLength":limit})
}
fn nonblank(limit: u32) -> Value {
    json!({"type":"string","minLength":1,"maxLength":limit,"pattern":r"\S"})
}
fn choices(values: &[&str]) -> Value {
    json!({"type":"string","enum":values})
}
fn integer(min: u32, max: u32) -> Value {
    json!({"type":"integer","minimum":min,"maximum":max})
}
fn count() -> Value {
    json!({"type":"integer","minimum":0})
}
fn version() -> Value {
    json!({"type":"integer","minimum":1})
}
fn slot() -> Value {
    integer(1, 99_999)
}
fn boolean() -> Value {
    json!({"type":"boolean"})
}
fn number() -> Value {
    json!({"type":"number"})
}
fn binary_file() -> Value {
    json!({"type":"string","format":"binary"})
}
fn nullable(value: Value) -> Value {
    json!({"anyOf":[value,{"type":"null"}]})
}
fn array(items: Value) -> Value {
    json!({"type":"array","items":items})
}
fn index(name: &str) -> Value {
    json!({"type":"object","additionalProperties":schema(name)})
}
fn object(properties: Value, required: &[&str]) -> Value {
    json!({"type":"object","properties":properties,"required":required,"additionalProperties":false})
}
fn complete(properties: Value) -> Value {
    let keys = properties
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect::<Vec<_>>();
    json!({"type":"object","properties":properties,"required":keys,"additionalProperties":false})
}
fn extend(mut properties: Value, extra: Value) -> Value {
    if let Value::Object(extra) = extra {
        properties.as_object_mut().unwrap().extend(extra);
    }
    properties
}

fn schemas() -> Value {
    let mut s = json!({});
    s["Fehler"] = complete(json!({"error":text()}));
    s["Sitzung"] = complete(json!({"rolle":choices(&["lesen","bearbeiten","verwalten"])}));
    s["OpenApi"] = json!({"type":"object","required":["openapi","info","paths","components","security"],
        "properties":{"openapi":{"const":"3.1.0"},"info":{"type":"object"},"paths":{"type":"object"},
            "components":{"type":"object"},"security":{"type":"array","items":{"type":"object"}}}});
    s["Kennung"] = json!({"type":"string","pattern":"^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$",
        "not":{"enum":["constructor","prototype"]}});
    s["Uuid"] = json!({"type":"string","pattern":"^[0-9a-f]{32}$"});
    s["Sha256"] = json!({"type":"string","pattern":"^[0-9a-f]{64}$"});
    s["Muenznummer"] =
        json!({"type":"string","pattern":"^M([0-9]{4}|[1-9][0-9]{4,11})$","not":{"const":"M0000"}});
    s["Jahrstatus"] = choices(&["offen", "vermutet", "abgelesen"]);
    s["Einschaetzung"] = choices(&[
        "Keine Besonderheit",
        "Interessant",
        "Potenziell wertvoll",
        "Offen",
    ]);
    s["Modus"] = choices(&["umblättern", "wenden", "einseitig"]);
    s["Art"] = choices(&[
        "Album",
        "Dose",
        "Kiste",
        "Schachtel",
        "Tablett",
        "Etui",
        "Sonstiges",
    ]);
    s["OdsAuswahl"] = complete(json!({
        "muenzen":{"type":"array","minItems":1,"uniqueItems":true,
            "items":complete(json!({"id":schema("Muenznummer"),"version":version()}))},
        "hoch":{"type":"boolean","description":"Hohe Bildauflösung bis 1024 statt 256 Pixel."}
    }));
    s["Version"] = complete(json!({"version":version()}));
    s["Bilddatei"] = binary_file();
    s["Bilddatei"]["description"] = json!(
        "JPEG, PNG, WebP, HEIC oder AVIF. Je Kante 32 bis 16384 Pixel. Bis zu 55 Millionen Pixel und 30 MiB."
    );
    s["Bildlage"] = json!({"type":"array","minItems":4,"maxItems":4,
        "description":"Mittelpunkt x und y im aufrechten Vollbild, Durchmesser in Pixeln und Drehwinkel in Grad. Durchmesser höchstens das Doppelte der längeren Bildkante.",
        "prefixItems":[{"type":"number","minimum":0},{"type":"number","minimum":0},{"type":"number","minimum":1},{"type":"number","minimum":-360,"maximum":360}]});
    s["Foto"] = complete(json!({
        "id":schema("Kennung"),"album":nullable(schema("Kennung")),"blatt":nullable(slot()),
        "serie":nullable(schema("Uuid")),"seite":choices(&["vorn","hinten","detail","einband"]),
        "breite":integer(32,16384),"hoehe":integer(32,16384),
        "url":{"type":"string","format":"uri-reference"},"vorschau":{"type":"string","format":"uri-reference"}
    }));
    place_schemas(&mut s);
    coin_schemas(&mut s);
    supplemental_schemas(&mut s);
    list_schemas(&mut s);
    report_schemas(&mut s);
    intake_schemas(&mut s);
    reorder_schemas(&mut s);
    admin_schemas(&mut s);
    s
}

fn supplemental_schemas(s: &mut Value) {
    for coin in ["Muenze", "Katalogstueck"] {
        s[coin]["properties"]["fotoAuftraege"] = json!({"type":"array","minItems":1,
            "uniqueItems":true,"items":{"type":"string","enum":crate::zusatzfotos::TOPICS}});
        s[coin]["properties"]["neueFotos"] = json!({"type":"integer","minimum":1,
            "description":"Offene Fotoaufnahmen dieser Münze. Fehlt bei null offenen Vormerkungen."});
    }
    let topics = json!({"type":"array","uniqueItems":true,"maxItems":5,
        "items":{"type":"string","enum":crate::zusatzfotos::TOPICS}});
    s["Fotopruefung"] = complete(json!({"version":version(),"offen":boolean(),"auftraege":topics}));
    s["Hauptbilder"] = complete(
        json!({"version":version(),"fotoVorn":schema("Kennung"),"fotoHinten":schema("Kennung")}),
    );
    s["Fotoupload"] = object(
        json!({"version":version(),"auftraege":{"type":"string","maxLength":1024,
            "contentMediaType":"application/json","contentSchema":topics},
        "vorn":schema("Bilddatei"),"hinten":schema("Bilddatei"),
        "rand":schema("Bilddatei"),"detail":schema("Bilddatei")}),
        &["version"],
    );
    s["Fotoupload"]["description"] = json!(
        "Genau ein Bild oder vorn und hinten zusammen. Optionale auftraege als JSON-Liste in einem Textfeld (maximal 1024 Bytes). Inventarnummer, Hauptbilder und Standort bleiben erhalten."
    );
    s["Fotoupload"]["oneOf"] = json!([
        {"required":["vorn"],"not":{"anyOf":[{"required":["rand"]},{"required":["detail"]}]}},
        {"required":["hinten"],"not":{"anyOf":[{"required":["vorn"]},{"required":["rand"]},{"required":["detail"]}]}},
        {"required":["rand"],"not":{"anyOf":[{"required":["vorn"]},{"required":["hinten"]},{"required":["detail"]}]}},
        {"required":["detail"],"not":{"anyOf":[{"required":["vorn"]},{"required":["hinten"]},{"required":["rand"]}]}}
    ]);
    s["Zusatzfoto"] = complete(json!({"id":schema("Uuid"),"erstellt":text(),
        "art":choices(&["vorn","hinten","rand","detail","paar"]),
        "bilder":{"type":"array","items":schema("Uuid"),"uniqueItems":true,"minItems":1,"maxItems":2},
        "offen":boolean(),"auftraege":topics}));
    s["Zusatzfoto"]["if"] = json!({"properties":{"art":{"const":"paar"}}});
    s["Zusatzfoto"]["then"] = json!({"properties":{"bilder":{"minItems":2}}});
    s["Zusatzfoto"]["else"] = json!({"properties":{"bilder":{"maxItems":1}}});
    s["Zusatzfoto"]["description"] = json!(
        "id ist die Kennung des ersten Bilds. Bei Paaren steht die Vorderseite zuerst. Die Bilder sind wie alle Archivfotos über /api/v1/fotos/{id} und /api/v1/vorschau/{id} erreichbar."
    );
    s["Zusatzfotos"] = complete(
        json!({"id":schema("Muenznummer"),"version":version(),"fotos":array(schema("Zusatzfoto"))}),
    );
}

fn place_schemas(s: &mut Value) {
    let container = json!({"id":schema("Kennung"),"art":schema("Art"),"name":nonblank(120)});
    s["NeuerBehaelter"] = complete(container.clone());
    let mut cover = nullable(schema("Kennung"));
    cover["description"] = json!(
        "Bildkennung eines Einbands oder Detailfotos einer erfassten Serie desselben Behälters. null entfernt nur die Zuordnung. Ohne das Feld bleibt der Einband erhalten."
    );
    s["BehaelterAenderung"] = object(
        json!({"name":nonblank(120),"version":version(),"einband":cover}),
        &["version"],
    );
    s["BehaelterAenderung"]["anyOf"] = json!([{"required":["name"]},{"required":["einband"]}]);
    s["Behaelter"] = complete(extend(
        container,
        json!({
            "version":version(),"stand":text(),"land":text(),"einband":nullable(schema("Kennung"))
        }),
    ));
    let area = json!({"album":schema("Kennung"),"blatt":slot(),"name":nonblank(120)});
    s["NeuerBereich"] = object(area.clone(), &["album", "blatt"]);
    s["BereichsAenderung"] = object(
        extend(area.clone(), json!({"version":version()})),
        &["version"],
    );
    s["Bereich"] = complete(extend(
        area,
        json!({"id":schema("Kennung"),"version":version()}),
    ));
    s["Bereiche"] = complete(json!({"bereiche":index("Bereich")}));
    s["Aufbewahrung"] = complete(
        json!({"alben":index("Behaelter"),"bereiche":index("Bereich"),
        "summen":array(complete(json!({"album":nullable(schema("Kennung")),"anzahl":count()})))}),
    );
    s["Ort"] = object(
        json!({
            "album":schema("Kennung"),"bereich":schema("Kennung"),"reihe":slot(),"fach":slot(),"lage":nonblank(120)
        }),
        &[],
    );
    s["Ort"]["oneOf"] = json!([{"required":["album"]},{"required":["bereich"]}]);
    s["Ort"]["dependentRequired"] =
        json!({"reihe":["fach"],"fach":["reihe"],"lage":["reihe","fach"]});
    s["Ort"]["description"] = json!(
        "Direkt im Behälter oder im Bereich. Reihe und Fach gemeinsam angeben. Ohne Lage gilt das Stück im Fach als einzeln."
    );
    s["Ortswechsel"] = complete(json!({"version":version(),"ort":nullable(schema("Ort"))}));
    s["Ortswechsel"]["description"] =
        json!("Mit ort = null die Zuordnung zum bisherigen Ort aufheben.");
}

fn editable() -> Value {
    let price = nullable(json!({"type":"number","minimum":0,"exclusiveMaximum":1e12}));
    json!({
        "typ":schema("Kennung"),"jahr":nullable(integer(1,3000)),"jahrStatus":schema("Jahrstatus"),
        "typSicher":boolean(),"ausgewaehlt":boolean(),"einschaetzung":schema("Einschaetzung"),
        "land":string(2000),"beobachtung":string(2000),"paarung":nonblank(2000),
        "praegestaette":string(2000),"praegequalitaet":nonblank(2000),"erhaltung":nonblank(2000),
        "pruefen":string(2000),"frage":string(2000),"oenbMin":price,"oenbMax":price,"sammlerMin":price,"sammlerMax":price,"materialMin":price,"materialMax":price,"vergleichQuelle":string(2000),"vergleichSerie":string(2000),"vergleichStand":{"type":"string","anyOf":[{"const":""},{"format":"date"}]},"wertMin":price,"wertMax":price,"wertQuelle":string(2000),
        "wertStand":{"type":"string","anyOf":[{"const":""},{"format":"date","pattern":"^[0-9]{4}-[0-9]{2}-[0-9]{2}$"}]}
    })
}

fn position() -> Value {
    json!({"reihe":nullable(slot()),"fach":nullable(slot()),"lage":nullable(nonblank(120))})
}

fn sides() -> Value {
    json!({"fotoVorn":schema("Kennung"),"fotoHinten":nullable(schema("Kennung")),
        "vorn":schema("Bildlage"),"hinten":nullable(schema("Bildlage"))})
}

fn coin_schemas(s: &mut Value) {
    s["NeueAusgabe"] = object(
        json!({
            "name":nonblank(2000),"motiv":string(2000),"material":string(2000),"masse":string(2000),
            "durchmesser":string(2000),"rand":string(2000),"grund":string(2000),"praegeserie":string(200),
            "katalog":nullable(json!({"type":"integer","minimum":1,"maximum":10_000_000_000_i64})),
            "wert":nullable(json!({"type":"number","exclusiveMinimum":-1e12,"exclusiveMaximum":1e12})),
            "vergleich":{"type":"object","propertyNames":{"pattern":"^[0-9]+$"},
                "additionalProperties":{"type":"string","pattern":"^[0-9]{1,10}([,.][0-9]{1,2})?$"}}
        }),
        &["name"],
    );
    // Beim Speichern ergänzt der Katalog die Standardwerte fehlender Angaben.
    // Nur die Prägeserie bleibt auch beim Lesen optional.
    s["Ausgabe"] = s["NeueAusgabe"].clone();
    s["Ausgabe"]["required"] = json!([
        "name",
        "motiv",
        "material",
        "masse",
        "durchmesser",
        "rand",
        "grund",
        "katalog",
        "wert",
        "vergleich"
    ]);
    for (name, value) in [("Ausgaben", "Ausgabe"), ("NeueAusgaben", "NeueAusgabe")] {
        s[name] = index(value);
        s[name]["propertyNames"] = schema("Kennung");
    }
    s["Korrektur"] = object(
        extend(editable(), json!({"version":version()})),
        &["version"],
    );
    s["Korrektur"]["minProperties"] = json!(2);
    s["Korrektur"]["description"] = json!(
        "Aktuelle Version und mindestens ein geändertes Feld senden. Bei offenem Jahr gilt jahr = null, sonst ist das Jahr erforderlich. Für eine Preisspanne beide Grenzen in aufsteigender Reihenfolge mit Quelle und Datum angeben."
    );
    let location = extend(
        position(),
        json!({"album":nullable(schema("Kennung")),"blatt":nullable(slot())}),
    );
    let capture = extend(location, sides());
    s["Bildzuordnung"] = complete(extend(capture.clone(), json!({"serie":schema("Uuid")})));
    let catalog_coin = extend(
        extend(capture, editable()),
        json!({
            "erstSerie":nullable(schema("Uuid")),"id":schema("Muenznummer"),"version":version(),"bereich":nullable(schema("Kennung"))
        }),
    );
    s["Miniaturkennung"] = json!({"type":"string","pattern":"^M[0-9]{4,}-(vorn|hinten)$"});
    s["Katalogstueck"] = complete(catalog_coin.clone());
    for name in ["miniVorn", "miniHinten"] {
        s["Katalogstueck"]["properties"][name] = boolean();
    }
    s["Muenze"] = complete(extend(
        catalog_coin,
        json!({"aufnahmen":array(schema("Bildzuordnung"))}),
    ));
    s["Muenze"]["description"] = json!(
        "Die Ortsangaben der Münze gelten heute. Die Einträge in aufnahmen zeigen die jeweilige Lage zum Aufnahmezeitpunkt."
    );
    s["GeaenderteMuenze"] = complete(json!({"muenze":schema("Muenze")}));
    s["Exemplar"] = complete(json!({"muenze":schema("Muenze"),"ausgabe":schema("Ausgabe")}));
    for (name, entry) in [
        ("Bestand", "Muenze"),
        ("Katalog", "Katalogstueck"),
        ("Einzelansicht", "Muenze"),
    ] {
        s[name] = complete(json!({
            "alben":index("Behaelter"),"bereiche":index("Bereich"),"ausgaben":schema("Ausgaben"),
            "fotos":index("Foto"),"muenzen":array(schema(entry))
        }));
    }
    s["Startseite"] = s["Katalog"].clone();
    s["Startseite"]["properties"]["gesamt"] = count();
    s["Startseite"]["required"]
        .as_array_mut()
        .unwrap()
        .push(json!("gesamt"));
    s["Startseite"]["properties"]["muenzen"]["maxItems"] = json!(32);
    s["Startbilder"] = complete(json!({
        "versionen":{"type":"object","additionalProperties":version(),"maxProperties":4},
        "bilder":{"type":"object","maxProperties":8,"propertyNames":schema("Miniaturkennung"),
            "additionalProperties":{"type":"string","contentEncoding":"base64","contentMediaType":"image/jpeg"}}
    }));
    s["Einzelansicht"]["properties"]["muenzen"]["minItems"] = json!(1);
    s["Einzelansicht"]["properties"]["muenzen"]["maxItems"] = json!(1);
}

fn list_schemas(s: &mut Value) {
    let name = json!({"type":"string","minLength":1,"maxLength":100,"pattern":r"^[^\x00-\x1f\x7f-\x9f]+$"});
    let coins = array(schema("Muenznummer"));
    s["Listenkennung"] = complete(json!({"id":schema("Uuid")}));
    s["Eintrag"] = complete(
        json!({"id":schema("Uuid"),"muenze":schema("Muenznummer"),"version":version(),"gefunden":boolean()}),
    );
    s["Checkliste"] = complete(
        json!({"id":schema("Uuid"),"name":name,"version":version(),"eintraege":array(schema("Eintrag"))}),
    );
    s["Checklisten"] = complete(json!({"listen":array(schema("Checkliste"))}));
    s["NeueCheckliste"] = complete(json!({"name":name,"muenzen":coins}));
    s["ListenAenderung"] = json!({"oneOf":[
        complete(json!({"name":name,"version":version()})),
        complete(json!({"muenzen":coins}))
    ]});
    s["Fundstatus"] = complete(json!({"version":version(),"gefunden":boolean()}));
}

fn report_schemas(s: &mut Value) {
    let hits = json!({"type":"array","maxItems":32,"items":schema("Muenze")});
    s["Treffer"] = complete(json!({
        "seite":integer(1,u32::MAX),"gesamt":count(),"unsicher":count(),"sicher":hits,"moeglich":hits
    }));
    s["Treffer"]["description"] =
        json!("gesamt zählt die sicheren Treffer aller Seiten, unsicher alle möglichen Treffer.");
    let year = nullable(integer(1, 3000));
    s["Merkmale"] = complete(json!({
        "nennwert":text(),"serie":text(),"typ":schema("Kennung"),"nennwertSicher":boolean(),
        "serieSicher":boolean(),"typSicher":boolean(),"jahr":year,"jahrStatus":schema("Jahrstatus"),"jahrKonflikt":boolean()
    }));
    let link = complete(
        json!({"id":nullable(version()),"url":{"type":"string","format":"uri"},"label":text()}),
    );
    s["Serienhinweis"] = complete(json!({"text":text(),"links":array(link)}));
    let numbers = array(schema("Muenznummer"));
    let group = complete(json!({
        "serie":{"type":"string","description":"Leerer Text bei unbekannter Prägeserie."},
        "sicher":numbers,"moeglich":numbers
    }));
    s["Praegeserien"] = complete(json!({"serien":array(group)}));
    let rule = object(
        json!({"years":array(version()),"title":text(),"detail":text(),"secondary":boolean()}),
        &["years", "title", "detail"],
    );
    let quote =
        complete(json!({"rate":number(),"terms":text(),"url":{"type":"string","format":"uri"}}));
    s["Vergleichstyp"] = object(
        json!({
            "ats":number(),"grams":number(),"first":version(),"last":version(),"gaps":array(version()),
            "silver":boolean(),"quote":quote,"note":text(),"rules":array(rule),
            "ss":{"type":"object","additionalProperties":number()}
        }),
        &["ats", "grams", "first", "last", "note", "rules"],
    );
    let comparison = complete(json!({
        "typ":schema("Kennung"),"serie":schema("Serienhinweis"),"vergleich":nullable(schema("Vergleichstyp"))
    }));
    s["Werte"] = complete(json!({
        "stand":text(),"bankUrl":{"type":"string","format":"uri"},"fxUrl":{"type":"string","format":"uri"},
        "ausgaben":array(comparison)
    }));
    s["Werthinweis"] = object(
        json!({
            "type":schema("Vergleichstyp"),"hint":text(),"detail":text(),"priority":integer(0,2),
            "bank":nullable(text()),"metal":nullable(text()),"ss":number(),"conflict":boolean(),
            "certain":boolean(),"alternatives":boolean()
        }),
        &[
            "type",
            "hint",
            "detail",
            "priority",
            "bank",
            "metal",
            "conflict",
            "certain",
            "alternatives",
        ],
    );
    let details = json!({
        "id":schema("Muenznummer"),"titel":text(),"serie":schema("Serienhinweis"),
        "merkmale":schema("Merkmale"),"stand":text()
    });
    s["Bewertung"] = complete(extend(
        details.clone(),
        json!({
            "bewertung":nullable(schema("Werthinweis")),"katalogpreis":nullable(number()),
            "angebot":{"type":["number","null"],"description":"Euro je Stück bei angegebenem Kilopreis und passendem Typ, sonst null."},
            "wertMin":nullable(number()),"wertMax":nullable(number()),"quelle":text(),"wertStand":text()
        }),
    ));
    s["Berichtsstueck"] = complete(extend(
        extend(details, sides()),
        json!({
            "jahr":year,"jahrStatus":schema("Jahrstatus"),"land":text(),"frage":text(),
            "erhaltung":text(),"beobachtung":text(),"paarung":text()
        }),
    ));
    s["Berichtsstueck"]["properties"]["standort"] = text();
    s["Bericht"] = complete(json!({"stuecke":array(schema("Berichtsstueck"))}));
}

fn intake_schemas(s: &mut Value) {
    let total = nullable(integer(1, 1000));
    s["Fotosatz"] = complete(json!({
        "vorn":schema("Kennung"),"hinten":nullable(schema("Kennung")),"modus":schema("Modus")
    }));
    s["Fotosatz"]["description"] = json!(
        "Bildkennungen und Wendeart der ausgewerteten Gesamtaufnahme. Unverändert aus der Ergebnisvorlage übernehmen."
    );
    s["Kontrollzahl"] = complete(json!({"bisher":total,"anzahl":total}));
    s["Serie"] = complete(json!({
        "id":schema("Uuid"),"album":nullable(schema("Kennung")),"name":nullable(text()),"art":nullable(schema("Art")),
        "bereich":nullable(schema("Kennung")),"blatt":nullable(slot()),"modus":schema("Modus"),
        "notiz":text(),"anzahl":total,"erstellt":text(),"status":choices(&["offen","erfasst"]),
        "bestand":count(),"fotos":array(schema("Foto")),"belege":array(schema("Beleg")),
        "nachtrag":boolean(),"fotosatz":schema("Fotosatz")
    }));
    s["Aufnahme"] = complete(json!({"serie":schema("Serie")}));
    s["Aufnahmen"] =
        complete(json!({"serien":array(schema("Serie")),"alben":array(schema("Behaelter"))}));
    s["Aufnahmeformular"] = object(
        json!({
            "album":schema("Kennung"),"name":nonblank(120),"art":schema("Art"),"blatt":slot(),
            "modus":schema("Modus"),"notiz":string(2000),"anzahl":{"oneOf":[integer(1,1000),{"const":""}]},
            "wiederaufnahme":schema("Uuid"),"version":integer(0,u32::MAX),
            "vorn":schema("Bilddatei"),"hinten":schema("Bilddatei"),
            "detail":{"type":"array","maxItems":4,"items":schema("Bilddatei")}
        }),
        &["modus"],
    );
    s["Aufnahmeformular"]["description"] = json!(
        "Für lose Stücke album, name, art und blatt weglassen. Bei Wiederaufnahme die Kennung der abgeschlossenen Serie und die aktuelle Entwurfsversion angeben. Ohne neue Fotos die Wendeart beibehalten. Textfelder einzeln bis 8192 UTF-8-Bytes."
    );
    s["Aufnahmeformular"]["dependentRequired"] = json!({
        "album":["name","art"],"name":["album"],"art":["album"],"blatt":["album"],
        "wiederaufnahme":["version"],"detail":["vorn"],"hinten":["vorn"]
    });
    s["Aufnahmeformular"]["anyOf"] = json!([{"required":["vorn"]},{"required":["wiederaufnahme"]}]);
    s["Aufnahmeformular"]["if"] = json!({"properties":{"modus":{"const":"einseitig"}}});
    s["Aufnahmeformular"]["then"] = json!({"not":{"required":["hinten"]}});
    s["Aufnahmeformular"]["else"] = json!({"dependentRequired":{"vorn":["hinten"]}});

    let image = extend(
        position(),
        json!({
            "vorn":schema("Bildlage"),"hinten":nullable(schema("Bildlage")),"ort":nullable(schema("Ort"))
        }),
    );
    s["Entwurfsstueck"] = object(
        extend(
            extend(image, editable()),
            json!({
                "bestand":nullable(schema("Muenznummer")),"version":version()
            }),
        ),
        &[],
    );
    s["Entwurfsstueck"]["description"] = json!(
        "Zwischenstände dürfen unvollständig sein. Zum Prüfen stets vorn und bei beidseitiger Aufnahme hinten markieren. Ohne bestand entsteht ein neues Stück mit typ. Mit bestand und version nur Bildlage und optional ort angeben. Bei bestand = null ist die Zuordnung noch offen. Ohne ort bleibt bei bekannten Stücken der Ort erhalten, bei neuen gilt der Aufnahmeort. ort = null bedeutet lose."
    );
    s["Ergebnis"] = object(
        json!({
            "serie":schema("Uuid"),"fotosatz":schema("Fotosatz"),"ausgaben":schema("NeueAusgaben"),
            "muenzen":{"type":"array","items":schema("Entwurfsstueck"),"maxItems":1000}
        }),
        &["serie", "muenzen"],
    );
    let current = json!({"serie":schema("Uuid"),"version":version()});
    s["Entwurfsstand"] = complete(current.clone());
    s["EntwurfPruefen"] = complete(current.clone());
    s["EntwurfPruefen"]["description"] = json!(
        "Gespeicherte Version und dieselbe Serie wie im Pfad verwenden. Jede Prüfung ersetzt die vorherige Vorschau."
    );
    s["Vorschaukennung"] = json!({"type":"string","pattern":"^[0-9a-f]{32}[.][0-9a-f]{64}$"});
    s["Freigabe"] = complete(extend(
        current.clone(),
        json!({"vorschau":schema("Vorschaukennung")}),
    ));
    s["Freigabe"]["description"] = json!(
        "Dieselbe Serie wie im Pfad, geprüfte Version und unveränderte Kennung der Vorschau senden. Eine Wiederholung liefert denselben Beleg."
    );
    let draft = json!({"serie":schema("Uuid"),"version":count(),"ergebnis":schema("Ergebnis"),"notiz":string(8000)});
    s["EntwurfSpeichern"] = object(draft.clone(), &["serie", "version", "ergebnis"]);
    s["EntwurfSpeichern"]["description"] = json!(
        "Mit Version 0 beginnen. Beide Serienkennungen müssen mit dem Pfad übereinstimmen. ergebnis.fotosatz ist ab dem ersten Nachtrag Pflicht. Fehlende Notiz unverändert lassen, zum Löschen eine leere Zeichenfolge angeben. Ergebnis und Notiz zusammen bis 4 000 000 Bytes als kompaktes JSON."
    );
    let assigned = array(complete(extend(
        position(),
        json!({"id":schema("Muenznummer")}),
    )));
    s["Entwurf"] = object(
        extend(
            draft,
            json!({
                "serie":schema("Serie"),"ausgaben":schema("Ausgaben"),"vorschau":nullable(text()),
                "beleg":schema("Beleg"),"vorhanden":assigned,"bildbelegung":assigned,
                "abgleich":array(complete(extend(position(),json!({
                    "id":schema("Muenznummer"),"version":version(),"album":nullable(schema("Kennung")),
                    "bereich":nullable(schema("Kennung")),"blatt":nullable(slot())
                }))))
            }),
        ),
        &["serie", "version", "ergebnis", "notiz"],
    );
    s["Entwurf"]["description"] = json!(
        "vorhanden zählt die für den Nachtrag berücksichtigten Stücke mit ihren heutigen Plätzen. bildbelegung zeigt die Markierungen auf dem aktuellen Vorderseitenfoto. abgleich enthält die heutigen Standorte und Versionen aller jemals in dieser Serie fotografierten Stücke, auch der losen."
    );
    let seats = array(complete(
        json!({"reihe":slot(),"fach":slot(),"anzahl":count()}),
    ));
    let assignments = |id: Value| {
        array(object(
            json!({"id":id,"neu":boolean(),"ort":nullable(schema("Ort")),
                "aufnahmeziel":complete(json!({"album":schema("Kennung"),"blatt":slot()}))}),
            &["id", "neu", "ort"],
        ))
    };
    let stats = json!({"anzahl":count(),"bekannt":count(),"neu":count(),"plaetze":seats,"vorhanden":assigned,"fotosatz":schema("Fotosatz")});
    s["Vorschau"] = object(
        extend(
            extend(stats.clone(), current),
            json!({
                "vorschau":schema("Vorschaukennung"),"zuordnungen":assignments(nullable(schema("Muenznummer")))
            }),
        ),
        &[
            "serie",
            "version",
            "vorschau",
            "fotosatz",
            "anzahl",
            "bekannt",
            "neu",
            "plaetze",
            "zuordnungen",
        ],
    );
    s["Vorschau"]["description"] = json!(
        "Neue Stücke erhalten erst bei der Übernahme eine Inventarnummer. Ihre id ist hier null."
    );
    s["Beleg"] = object(
        extend(
            stats,
            json!({
                "id":schema("Kennung"),"serie":schema("Uuid"),"erstellt":text(),"unvollstaendig":boolean(),
                "nummern":array(schema("Muenznummer")),"sicherung":text(),"zuordnungen":assignments(schema("Muenznummer"))
            }),
        ),
        &["id", "serie", "erstellt"],
    );
    s["Beleg"]["description"] = json!(
        "Migrierte Belege können unvollständig sein. nummern enthält die neu vergebenen Inventarnummern."
    );
    s["Beleg"]["if"] =
        json!({"required":["unvollstaendig"],"properties":{"unvollstaendig":{"const":true}}});
    s["Beleg"]["else"] =
        json!({"required":["anzahl","bekannt","neu","plaetze","nummern","zuordnungen"]});
    s["Belege"] = array(schema("Beleg"));
}

fn reorder_schemas(s: &mut Value) {
    let seat = json!({"id":schema("Muenznummer"),"version":version(),"fach":slot()});
    s["Zielfach"] = object(
        extend(
            seat.clone(),
            json!({
                "felder":object(editable(),&[]),"vorn":schema("Bildlage"),"hinten":schema("Bildlage")
            }),
        ),
        &["id", "version", "fach"],
    );
    s["Zielfach"]["dependentRequired"] = json!({"vorn":["hinten"],"hinten":["vorn"]});
    s["Auftrag"] = object(
        json!({
            "serie":schema("Uuid"),"album":schema("Kennung"),"bereich":schema("Kennung"),"reihe":slot(),
            "plaetze":{"type":"array","minItems":1,"maxItems":1000,"items":schema("Zielfach")},
            "ausgaben":schema("NeueAusgaben"),"vorschau":schema("Sha256")
        }),
        &["reihe", "plaetze"],
    );
    s["Auftrag"]["oneOf"] =
        json!([{"required":["serie"]},{"required":["album"]},{"required":["bereich"]}]);
    s["Auftrag"]["description"] = json!(
        "Eine abgeschlossene Serie, einen Behälter oder einen Bereich wählen. Die Zielfächer müssen genau den bisherigen Fächern der Einzelstücke entsprechen. Ohne Fotos nur 2 bis 1000 geänderte Plätze ohne Korrekturen und Ausgaben senden. Mit Fotos für jedes der 1 bis 12 Stücke beide Bildlagen angeben. Zuerst ohne vorschau prüfen, dann mit der zurückgegebenen vorschau unverändert erneut senden. Eine identische Wiederholung der Freigabe liefert den gespeicherten Beleg."
    );
    let pictures = json!({"type":"array","minItems":1,"maxItems":12,"items":schema("Bilddatei")});
    s["Umsortierung"] = object(
        json!({
            "auftrag":schema("Auftrag"),"vorn":pictures,"hinten":pictures
        }),
        &["auftrag"],
    );
    s["Umsortierung"]["description"] = json!(
        "auftrag als JSON bis 1 MiB. Bei Bildpaaren die Felder strikt abwechselnd als vorn, hinten in der Reihenfolge von plaetze senden."
    );
    s["Umsortierung"]["dependentRequired"] = json!({"vorn":["hinten"],"hinten":["vorn"]});
    s["Umsortierung"]["if"] = json!({"required":["vorn"]});
    s["Umsortierung"]["then"] = json!({"properties":{"auftrag":{"properties":{
        "plaetze":{"maxItems":12,"items":{"required":["vorn","hinten"]}}
    }}}});
    s["Umsortierung"]["else"] = json!({"properties":{"auftrag":{"properties":{
        "ausgaben":{"maxProperties":0},
        "plaetze":{"minItems":2,"items":{"properties":{"felder":{"maxProperties":0},"vorn":false,"hinten":false}}}
    }}}});
    let image = complete(
        json!({"sha256":schema("Sha256"),"bereich":schema("Bildlage"),"breite":version(),"hoehe":version()}),
    );
    s["Fachwechsel"] = object(
        extend(
            seat,
            json!({
                "von":slot(),"vorn":image,"hinten":image,"typ":schema("Kennung"),
                "jahr":nullable(integer(1,3000)),"jahrStatus":schema("Jahrstatus"),"typSicher":boolean()
            }),
        ),
        &["id", "version", "von", "fach"],
    );
    s["Tauschergebnis"] = object(
        json!({
            "serie":nullable(schema("Uuid")),"reihe":slot(),"plaetze":array(schema("Fachwechsel")),
            "vorschau":schema("Sha256"),"sicherung":text()
        }),
        &["serie", "reihe", "plaetze", "vorschau"],
    );
}

fn admin_schemas(s: &mut Value) {
    s["Integritaet"] = complete(json!({
        "muenzen":count(),"bilder":count(),"offen":count(),"integritaet":text(),"verweise":count()
    }));
    s["Sicherung"] = complete(json!({"sicherung":text()}));
    s["Importfoto"] = object(
        json!({
            "pfad":text(),"quelldatei":text(),"sha256":schema("Sha256"),
            "breite":integer(32,16384),"hoehe":integer(32,16384)
        }),
        &["pfad", "sha256", "breite", "hoehe"],
    );
    s["Importstueck"] = object(
        extend(
            extend(editable(), position()),
            json!({
                "id":schema("Muenznummer"),"album":schema("Kennung"),"blatt":slot(),
                "fotoVorn":{"type":"string","pattern":"^[1-9][0-9]{0,4}v$"},
                "fotoHinten":{"type":"string","pattern":"^[1-9][0-9]{0,4}r$"},
                "vorn":schema("Bildlage"),"hinten":schema("Bildlage")
            }),
        ),
        &[
            "id",
            "typ",
            "album",
            "blatt",
            "fotoVorn",
            "fotoHinten",
            "vorn",
            "hinten",
        ],
    );
    s["Importindex"] = complete(json!({
        "album":complete(json!({"id":schema("Kennung"),"land":text(),"name":nonblank(120),"stand":text()})),
        "muenzen":array(schema("Importstueck")),"ausgaben":schema("NeueAusgaben"),"fotos":index("Importfoto")
    }));
    s["Importindex"]["description"] = json!(
        "Je Blatt zwei Einträge in fotos mit der Blattnummer gefolgt von v oder r. Der Einband ist optional und hat den Schlüssel einband. Der letzte Pfadbestandteil muss dem Upload-Dateinamen entsprechen."
    );
    s["Importformular"] = object(
        json!({
            "index":schema("Importindex"),"fotos":{"type":"array","maxItems":1000,"items":schema("Bilddatei")},
            "vorschau":schema("Sha256")
        }),
        &["index", "fotos"],
    );
    s["Importformular"]["description"] = json!(
        "index als JSON bis 4 MiB und alle Bilder mit eindeutigen Dateinamen senden. Zunächst ohne vorschau prüfen, danach dieselben Daten mit der zurückgegebenen vorschau übermitteln. Eine identische Wiederholung der Freigabe liefert das gespeicherte Ergebnis."
    );
    let result = complete(json!({"anzahl":count()}));
    s["Importergebnis"] = json!({"oneOf":[
        complete(json!({"ergebnis":result,"vorschau":schema("Sha256")})),
        complete(json!({"ergebnis":result,"sicherung":text()}))
    ]});
}
