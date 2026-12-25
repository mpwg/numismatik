// SPDX-License-Identifier: AGPL-3.0-or-later
//! Ein Längenpräfix (u32, Netzwerkreihenfolge), JSON und die Bilddaten in Reihenfolge.
use crate::{Error, Result, check, connect, photo, store};
use rusqlite::TransactionBehavior;
use serde::Deserialize;
use serde_json::{Value, json};
use std::io::{self, Read, Write};
use std::path::Path;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Manifest {
    serie: Value,
    bilder: Vec<(String, usize)>,
}

pub fn import(mut input: impl Read, path: &Path) -> Result<Value> {
    let mut length = [0; 4];
    input.read_exact(&mut length)?;
    let len = u32::from_be_bytes(length) as usize;
    check(len <= 16384, "Manifest zu groß.")?;
    let mut bytes = vec![0; len];
    input.read_exact(&mut bytes)?;
    let Manifest { serie, bilder } = serde_json::from_slice(&bytes)?;
    check(
        (1..=6).contains(&bilder.len()),
        "Eine bis sechs Aufnahmen erwartet.",
    )?;
    let mut total = len + 4;
    let mut pictures = Vec::new();
    for (side, size) in bilder {
        check(
            matches!(side.as_str(), "vorn" | "hinten" | "detail")
                && (1..=photo::MAX_BYTES).contains(&size),
            "Bildseite oder Größe ungültig.",
        )?;
        total += size;
        check(total <= 120 * 1024 * 1024, "Bildserie zu groß.")?;
        let mut buf = vec![0; size];
        input.read_exact(&mut buf)?;
        pictures.push((side, photo::picture(buf, "")?));
    }
    if input.read(&mut [0])? != 0 {
        return Err(Error::bad("Zusätzliche Daten."));
    }
    let mut db = connect(path)?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let id = store::new_batch(&tx, &serie, &pictures)?;
    tx.commit()?;
    Ok(json!({"serie":id}))
}
pub fn receive(path: &Path) -> Result<()> {
    let result = import(io::stdin().lock(), path)?;
    writeln!(io::stdout().lock(), "{result}")?;
    Ok(())
}
