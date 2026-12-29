// SPDX-License-Identifier: AGPL-3.0-or-later
//! Gemeinsame Lesezugriffe der HTTP- und MCP-Schnittstellen. Alle Abfragen
//! verwenden die Verbindung und damit die konsistente Sicht des Auftrags.
use crate::{Error, Result, orte, store};
use rusqlite::{Connection, OptionalExtension};
use serde::Serialize;
use serde_json::Value;

pub(crate) fn health(db: &Connection) -> Result<()> {
    db.query_one(
        "SELECT EXISTS(SELECT 1 FROM batches), (SELECT version FROM drafts LIMIT 1)",
        [],
        |_| Ok(()),
    )?;
    Ok(())
}

#[derive(Serialize)]
pub(crate) struct Specimen {
    muenze: Value,
    ausgabe: Value,
}

pub(crate) fn specimen(db: &Connection, id: &str) -> Result<Specimen> {
    let muenze = orte::coin(db, id)?;
    let kind = muenze["typ"]
        .as_str()
        .ok_or_else(|| Error::bad("Typ fehlt."))?;
    let ausgabe = store::issue(db, kind)?;
    Ok(Specimen { muenze, ausgabe })
}

#[derive(Serialize)]
pub(crate) struct Places {
    alben: Value,
    bereiche: Value,
    summen: Vec<AlbumCount>,
}

#[derive(Serialize)]
struct AlbumCount {
    album: Option<String>,
    anzahl: i64,
}

pub(crate) fn places(db: &Connection) -> Result<Places> {
    let mut counts = db.prepare(
        "SELECT coalesce(c.box,a.box),count(*) FROM coins c
         LEFT JOIN areas a ON a.id=c.area GROUP BY coalesce(c.box,a.box)",
    )?;
    let summen = counts
        .query_map([], |row| {
            Ok(AlbumCount {
                album: row.get(0)?,
                anzahl: row.get(1)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    Ok(Places {
        alben: store::boxes(db)?,
        bereiche: orte::areas(db)?,
        summen,
    })
}

#[derive(Clone, Copy)]
pub(crate) enum ImageKind {
    Full,
    Preview,
}

pub(crate) struct ArchiveImage {
    /// Auch bei einer Vorschau die Abmessungen des ganzen Bilds zurückgeben.
    pub width: u32,
    pub height: u32,
    pub avif: Vec<u8>,
}

pub(crate) fn image(db: &Connection, id: &str, kind: ImageKind) -> Result<ArchiveImage> {
    let sql = match kind {
        ImageKind::Full => {
            "SELECT p.width,p.height,f.avif FROM pictures p JOIN files f ON p.id=f.id WHERE p.id=?"
        }
        ImageKind::Preview => {
            "SELECT p.width,p.height,f.avif FROM pictures p JOIN previews f ON p.id=f.id WHERE p.id=?"
        }
    };
    db.query_row(sql, [id], |row| {
        Ok(ArchiveImage {
            width: row.get(0)?,
            height: row.get(1)?,
            avif: row.get(2)?,
        })
    })
    .optional()?
    .ok_or_else(|| Error::new(404, "Bild fehlt."))
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum SearchArea {
    Coins,
    Batches,
    Areas,
    Albums,
    Issues,
}

impl SearchArea {
    // Erste Spalte als Treffer zurückgeben. Weitere Spalten dienen allein der
    // Volltextsuche, damit die Ergebnisliste auch für große Archive klein bleibt.
    fn query(self) -> &'static str {
        match self {
            Self::Coins =>
                "SELECT json_object('id',printf('M%04d',m.num),'version',m.version,
                 'album',coalesce(m.box,a.box),'blatt',a.sheet,'bereichId',m.area,'serie',m.batch,
                 'reihe',m.row_no,'fach',m.pocket,'lage',m.position,
                 'typ',m.type_id,'name',t.details->>'name','jahr',m.details->>'jahr',
                 'jahrStatus',m.details->>'jahrStatus','land',m.details->>'land',
                 'einschaetzung',m.details->>'einschaetzung','ausgewaehlt',m.details->'ausgewaehlt',
                 'wertMin',m.details->>'wertMin','wertMax',m.details->>'wertMax'),m.details,t.details
                 FROM coins m JOIN types t ON m.type_id=t.id LEFT JOIN areas a ON m.area=a.id ORDER BY m.num",
            Self::Batches =>
                "SELECT json_object('id',b.id,
                 'album',b.box,'blatt',b.sheet,'name',c.name,'modus',b.mode,
                 'anzahl',b.expected,'status',iif(b.finished IS NULL,'offen','erfasst'),
                 'version',coalesce(d.version,0),'bearbeitet',json_array_length(d.body,'$.ergebnis.muenzen')),
                 json_quote(b.notes) FROM batches b LEFT JOIN containers c ON b.box=c.id
                 LEFT JOIN drafts d ON d.batch=b.id ORDER BY b.finished IS NULL DESC,b.rowid DESC",
            Self::Areas =>
                "SELECT json_object('id',id,'album',box,'blatt',sheet,'name',name,'version',version)
                 FROM areas ORDER BY box,sheet",
            Self::Albums =>
                "SELECT json_object('id',id,'name',name,'version',version,'art',kind,'land',country,'einband',cover)
                 FROM containers ORDER BY id",
            Self::Issues => "SELECT json_set(details,'$.id',id) FROM types ORDER BY id",
        }
    }
}

pub(crate) struct Search<'a> {
    pub area: SearchArea,
    pub offset: u64,
    pub limit: usize,
    pub text: &'a str,
    pub filters: Vec<(&'static str, &'a Value)>,
}

#[derive(Serialize)]
pub(crate) struct SearchPage {
    offset: u64,
    gesamt: u64,
    treffer: Vec<Value>,
}

// Nur Feldwerte durchsuchen. JSON-Schlüssel wie „land“ und ein fehlender
// Wert (null) sind keine Treffer.
fn matches_text(value: &Value, query: &str) -> bool {
    match value {
        Value::Null => false,
        Value::Object(fields) => fields.values().any(|v| matches_text(v, query)),
        Value::Array(values) => values.iter().any(|v| matches_text(v, query)),
        Value::String(s) => s.to_lowercase().contains(query),
        Value::Bool(_) | Value::Number(_) => value.to_string().contains(query),
    }
}

pub(crate) fn search(db: &Connection, search: Search<'_>) -> Result<SearchPage> {
    let mut query = db.prepare(search.area.query())?;
    let columns = query.column_count();
    let mut rows = query.query([])?;
    let q = search.text.to_lowercase();
    let mut page = SearchPage {
        offset: search.offset,
        gesamt: 0,
        treffer: Vec::new(),
    };
    while let Some(row) = rows.next()? {
        let entry: Value = serde_json::from_str(&row.get::<_, String>(0)?)?;
        if search
            .filters
            .iter()
            .any(|(key, value)| entry[*key] != **value)
        {
            continue;
        }
        if !q.is_empty() && !matches_text(&entry, &q) {
            let mut found = false;
            for col in 1..columns {
                if matches_text(&serde_json::from_str(&row.get::<_, String>(col)?)?, &q) {
                    found = true;
                    break;
                }
            }
            if !found {
                continue;
            }
        }
        if page.gesamt >= search.offset && page.treffer.len() < search.limit {
            page.treffer.push(entry);
        }
        page.gesamt += 1;
    }
    Ok(page)
}

#[cfg(test)]
pub(crate) fn receipt_count(db: &Connection) -> Result<i64> {
    Ok(
        db.query_one("SELECT count(*) FROM operation_receipts", [], |row| {
            row.get(0)
        })?,
    )
}
