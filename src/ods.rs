// SPDX-License-Identifier: AGPL-3.0-or-later
//! Vollständige Tabellen mit eingebetteten Fotos direkt aus dem Archiv.
use super::{App, reports, slot};
use crate::{
    Error, Result, check,
    db::{
        self,
        repository::{self, ImageKind},
    },
    photo, store,
};
use axum::{
    Json,
    body::{Body, Bytes},
    extract::State,
    http::header,
    response::{IntoResponse, Response},
};
use futures_util::{StreamExt, stream};
use image::{Rgb, RgbImage, imageops};
use rusqlite::Connection;
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashMap},
    fmt::Write as _,
    io::{self, BufWriter, Write},
};
use tokio::sync::mpsc;
use zip::{CompressionMethod, ZipWriter, write::SimpleFileOptions};

pub(super) const MIME: &str = "application/vnd.oasis.opendocument.spreadsheet";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Auswahl {
    muenzen: Vec<Stueck>,
    hoch: bool,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Stueck {
    id: String,
    version: u64,
}

#[derive(Deserialize)]
struct Blatt {
    name: String,
    spalten: Vec<String>,
    zeilen: Vec<Vec<Value>>,
}

fn tabellen(db: &Connection, auswahl: Vec<Stueck>) -> Result<Vec<Blatt>> {
    check(!auswahl.is_empty(), "Keine Münzen gewählt.")?;
    let mut daten = store::collection(db)?;
    daten["zusatzfotos"] = crate::zusatzfotos::histories(db)?;
    let mut bestand = HashMap::new();
    for coin in daten["muenzen"].as_array_mut().unwrap().drain(..) {
        bestand.insert(coin["id"].as_str().unwrap().to_owned(), coin);
    }
    let konflikt = || {
        Error::new(
            409,
            "Bestand geändert. Bitte neu laden und die Auswahl prüfen.",
        )
    };
    let mut gewaehlt = Vec::with_capacity(auswahl.len());
    let mut nummern = std::collections::HashSet::new();
    for stueck in auswahl {
        store::coin_number(&stueck.id)?;
        check(
            stueck.version > 0 && nummern.insert(stueck.id.clone()),
            "Ungültige oder doppelte Auswahl.",
        )?;
        let coin = bestand.remove(&stueck.id).ok_or_else(konflikt)?;
        if coin["version"] != stueck.version {
            return Err(konflikt());
        }
        gewaehlt.push(coin);
    }
    daten["muenzen"] = Value::Array(gewaehlt);
    let input = json!({"daten":daten,"format":"ods"}).to_string();
    Ok(serde_json::from_str(&reports::evaluate(input)?)?)
}

// Begrenzter Puffer. Ein abgebrochener Download beendet auch die Bilderzeugung.
struct Ausgabe(mpsc::Sender<Bytes>);
impl Write for Ausgabe {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.0
            .blocking_send(Bytes::copy_from_slice(buf))
            .map_err(|_| io::ErrorKind::BrokenPipe)?;
        Ok(buf.len())
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

pub(super) async fn export(State(app): State<App>, Json(a): Json<Auswahl>) -> Result<Response> {
    let permit = slot(&app.processing).await?;
    let sheets = app.read(move |db| tabellen(db, a.muenzen)).await?;
    let (tx, rx) = mpsc::channel(4);
    let task = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        // Fotos sind unveränderlich. Keine lange Lesetransaktion beim Übertragen.
        let db = db::inspect(&app.db)?;
        schreiben(&db, sheets, a.hoch, tx)
    });
    let chunks = stream::unfold(rx, |mut rx| async move {
        rx.recv().await.map(|b| (Ok::<_, Error>(b), rx))
    });
    // Bei Fehlern den Stream abbrechen, niemals eine Teildatei als Erfolg melden.
    let ende = stream::once(async move {
        task.await
            .map_err(|_| Error::new(500, "Export abgebrochen."))??;
        Ok::<_, Error>(Bytes::new())
    });
    Ok((
        [
            (header::CONTENT_TYPE, MIME),
            (
                header::CONTENT_DISPOSITION,
                "attachment; filename=Muenzliste-Komplett.ods",
            ),
            (header::HeaderName::from_static("x-accel-buffering"), "no"),
        ],
        Body::from_stream(chunks.chain(ende)),
    )
        .into_response())
}

struct Bild {
    pfad: String,
    region: Option<Vec<f64>>,
}
type Quellen = BTreeMap<String, Vec<Bild>>;

fn bild(source: &RgbImage, original: (u32, u32), region: Option<&[f64]>, limit: u32) -> RgbImage {
    let Some(r) = region else {
        let max = source.width().max(source.height());
        if max <= limit {
            return source.clone();
        }
        return imageops::thumbnail(
            source,
            (source.width() * limit / max).max(1),
            (source.height() * limit / max).max(1),
        );
    };
    let (x, y, d) = (r[0], r[1], r[2]);
    let (sin, cos) = r.get(3).copied().unwrap_or_default().to_radians().sin_cos();
    let size = (d.ceil() as u32).clamp(1, limit);
    let offset = |i: u32| ((f64::from(i) + 0.5) / f64::from(size) - 0.5) * d;
    let weiss = Rgb([255; 3]);
    RgbImage::from_fn(size, size, |i, j| {
        let (u, v) = (offset(i), offset(j));
        if u * u + v * v > d * d / 4.0 {
            return weiss;
        }
        // Rückwärtsabbildung ins Original, auch bei gedrehten und randnahen Münzen.
        let px = (x + cos * u + sin * v) / f64::from(original.0);
        let py = (y - sin * u + cos * v) / f64::from(original.1);
        imageops::sample_bilinear(source, px as f32, py as f32).unwrap_or(weiss)
    })
}

fn quelle(
    db: &Connection,
    id: &str,
    bilder: &[Bild],
    hoch: bool,
) -> Result<(RgbImage, (u32, u32))> {
    let mut raw = repository::image(
        db,
        id,
        if hoch {
            ImageKind::Full
        } else {
            ImageKind::Preview
        },
    )?;
    let max = raw.width.max(raw.height);
    // Für die 132 Pixel breiten Bildrahmen bei zu kleiner Vorschau das Original verwenden.
    if !hoch
        && max > photo::PREVIEW_SIZE
        && bilder.iter().any(|b| {
            b.region
                .as_ref()
                .is_some_and(|r| r[2] * f64::from(photo::PREVIEW_SIZE) < 132. * f64::from(max))
        })
    {
        raw = repository::image(db, id, ImageKind::Full)?;
    }
    let image = photo::decode_container(&raw.avif)?.into_rgb8();
    Ok((image, (raw.width, raw.height)))
}

fn schreiben(
    db: &Connection,
    sheets: Vec<Blatt>,
    hoch: bool,
    tx: mpsc::Sender<Bytes>,
) -> Result<()> {
    let mut quellen = Quellen::new();
    let xml = inhalt(db, sheets, &mut quellen)?;
    let mut zip = ZipWriter::new_stream(BufWriter::with_capacity(65536, Ausgabe(tx.clone())));
    let stored = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
    let deflate = SimpleFileOptions::default()
        .compression_method(CompressionMethod::Deflated)
        .compression_level(Some(2));
    let fehler = |_| Error::new(500, "ODS konnte nicht geschrieben werden.");
    zip.start_file("mimetype", stored).map_err(fehler)?;
    zip.write_all(MIME.as_bytes())?;
    zip.start_file("content.xml", deflate).map_err(fehler)?;
    zip.write_all(xml.as_bytes())?;
    drop(xml);
    let mut manifest = format!(
        r#"<?xml version="1.0" encoding="UTF-8"?><manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.3"><manifest:file-entry manifest:full-path="/" manifest:version="1.3" manifest:media-type="{MIME}"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/>"#
    );
    for teil in ["styles", "meta"] {
        zip.start_file(format!("{teil}.xml"), deflate)
            .map_err(fehler)?;
        write!(
            zip,
            r#"<?xml version="1.0" encoding="UTF-8"?><office:document-{teil} xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" office:version="1.3"><office:{teil}/></office:document-{teil}>"#
        )?;
        write!(manifest, r#"<manifest:file-entry manifest:full-path="{teil}.xml" manifest:media-type="text/xml"/>"#).unwrap();
    }
    for (id, bilder) in quellen {
        check(!tx.is_closed(), "Download beendet.")?;
        let (source, original) = quelle(db, &id, &bilder, hoch)?;
        for b in bilder {
            let foto = bild(
                &source,
                original,
                b.region.as_deref(),
                if hoch { 1024 } else { 256 },
            );
            zip.start_file(&b.pfad, stored).map_err(fehler)?;
            image::codecs::jpeg::JpegEncoder::new_with_quality(&mut zip, 90)
                .encode_image(&foto)
                .map_err(|_| Error::new(500, "Foto konnte nicht gespeichert werden."))?;
            write!(manifest,r#"<manifest:file-entry manifest:full-path="{}" manifest:media-type="image/jpeg"/>"#,b.pfad).unwrap();
        }
    }
    manifest.push_str("</manifest:manifest>");
    zip.start_file("META-INF/manifest.xml", deflate)
        .map_err(fehler)?;
    zip.write_all(manifest.as_bytes())?;
    zip.finish().map_err(fehler)?.flush()?;
    Ok(())
}

fn text(xml: &mut String, wert: &str) {
    // Freitext wird auch bei führendem Gleichheitszeichen niemals als Formel interpretiert.
    xml.push_str(r#" office:value-type="string"><text:p>"#);
    for c in wert.chars() {
        match c {
            '&' => xml.push_str("&amp;"),
            '<' => xml.push_str("&lt;"),
            '>' => xml.push_str("&gt;"),
            '\n' => xml.push_str("<text:line-break/>"),
            '\t' => xml.push_str("<text:tab/>"),
            '\0'..='\u{1f}' | '\u{fffe}' | '\u{ffff}' => {}
            _ => xml.push(c),
        }
    }
    xml.push_str("</text:p></table:table-cell>");
}

fn inhalt(db: &Connection, sheets: Vec<Blatt>, quellen: &mut Quellen) -> Result<String> {
    let mut xml = String::from(include_str!("ods-kopf.xml"));
    let mut nummer = 0;
    for Blatt {
        name,
        spalten,
        zeilen,
    } in sheets
    {
        // Namen und Spalten stammen ausschließlich aus der eingebetteten Tabellendefinition.
        write!(xml, r#"<table:table table:name="{name}">"#).unwrap();
        for (i, key) in spalten.iter().enumerate() {
            let breite = if matches!(key.as_str(), "Vorderseite" | "Rückseite" | "Zusatzbild") {
                "Bild"
            } else {
                let laenge = zeilen
                    .iter()
                    .filter_map(|r| r[i].as_str())
                    .map(|v| v.chars().count())
                    .max()
                    .unwrap_or(0)
                    .max(key.chars().count());
                match laenge {
                    0..=10 => "Kurz",
                    11..=24 => "Mittel",
                    _ => "Lang",
                }
            };
            write!(xml, r#"<table:table-column table:style-name="{breite}"/>"#).unwrap();
        }
        xml.push_str(r#"<table:table-header-rows><table:table-row table:style-name="Titel">"#);
        for key in spalten {
            xml.push_str(r#"<table:table-cell table:style-name="Kopf""#);
            text(&mut xml, &key);
        }
        xml.push_str("</table:table-row></table:table-header-rows>");
        for row in zeilen {
            xml.push_str(if name == "Aufnahmen" {
                r#"<table:table-row table:style-name="Foto">"#
            } else {
                "<table:table-row>"
            });
            for wert in row {
                xml.push_str(r#"<table:table-cell table:style-name="Zelle""#);
                match wert {
                    Value::Null=>xml.push_str("/>"),
                    Value::Number(n)=>write!(xml,r#" office:value-type="float" office:value="{n}"><text:p>{n}</text:p></table:table-cell>"#).unwrap(),
                    Value::String(s)=>text(&mut xml,&s),
                    Value::Object(mut obj)=>{
                        let id=obj["foto"].as_str().ok_or_else(|| Error::bad("Bildkennung fehlt."))?.to_owned();
                        let region:Option<Vec<f64>>=obj.remove("region").map(serde_json::from_value).transpose()?;
                        let (w,h)=if let Some(r)=&region {
                            check(r.len()>=3 && r[2]>0.,"Bildposition fehlt.")?;
                            (132.,132.)
                        }else{
                            let (w,h):(f64,f64)=db.query_row("SELECT width,height FROM pictures WHERE id=?",[&id],|r|Ok((r.get(0)?,r.get(1)?)))?;
                            (132.*w/w.max(h),132.*h/w.max(h))
                        };
                        nummer+=1;
                        let pfad=format!("Pictures/bild-{nummer}.jpg");
                        write!(xml,r#"><draw:frame svg:x="0cm" svg:y="0cm" svg:width="{:.4}cm" svg:height="{:.4}cm"><draw:image xlink:href="{pfad}" xlink:type="simple" xlink:show="embed" xlink:actuate="onLoad"/></draw:frame></table:table-cell>"#,w*2.54/96.,h*2.54/96.).unwrap();
                        quellen.entry(id).or_default().push(Bild{pfad,region});
                    }
                    _=>return Err(Error::bad("Unbekannter Zellinhalt."))
                }
            }
            xml.push_str("</table:table-row>");
        }
        xml.push_str("</table:table>");
    }
    xml.push_str("</office:spreadsheet></office:body></office:document-content>");
    Ok(xml)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn drehung_und_kreis_bei_halber_quellgroesse() {
        let vorlage = RgbImage::from_fn(64, 64, |x, _| {
            if x < 32 {
                Rgb([200, 0, 0])
            } else {
                Rgb([0, 0, 200])
            }
        });
        let foto = bild(&vorlage, (128, 128), Some(&[64., 64., 80., 90.]), 256);
        assert_eq!(foto.dimensions(), (80, 80));
        assert_eq!(foto[(40, 15)], Rgb([200, 0, 0]));
        assert_eq!(foto[(40, 65)], Rgb([0, 0, 200]));
        assert_eq!(foto[(0, 0)], Rgb([255; 3]));
    }
    #[test]
    fn aufloesung_begrenzt_auch_zusatzfotos_ohne_verzerrung() {
        let vorlage = RgbImage::new(1200, 600);
        for limit in [256, 1024] {
            let foto = bild(&vorlage, vorlage.dimensions(), None, limit);
            assert_eq!(foto.dimensions(), (limit, limit / 2));
        }
    }
    #[test]
    fn ausgabe_bemerkt_abbruch() {
        let (tx, rx) = mpsc::channel(1);
        drop(rx);
        assert_eq!(
            Ausgabe(tx).write_all(b"Test").unwrap_err().kind(),
            io::ErrorKind::BrokenPipe
        );
    }
}
