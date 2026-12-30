// SPDX-License-Identifier: AGPL-3.0-or-later
use std::{env, process::Command};

fn main() {
    for file in [
        "public",
        "tsconfig.json",
        "package.json",
        "bun.lock",
        "node_modules/typescript/package.json",
    ] {
        println!("cargo:rerun-if-changed={file}");
    }
    let status = Command::new("bun")
        .args([
            "node_modules/typescript/bin/tsc",
            "--project",
            "tsconfig.json",
            "--outDir",
        ])
        .arg(env::var_os("OUT_DIR").expect("Cargo-Ausgabeverzeichnis fehlt"))
        .status()
        .expect("Bun fehlt. Bitte Bun installieren und bun install --frozen-lockfile ausführen.");
    assert!(
        status.success(),
        "TypeScript-Build fehlgeschlagen. Abhängigkeiten mit bun install --frozen-lockfile installieren und bun run check ausführen."
    );

    let out = env::var_os("OUT_DIR").expect("Cargo-Ausgabeverzeichnis fehlt");
    // Jede Seite erhält ein eigenständiges Modul. Dessen Dateifingerabdruck
    // wechselt damit auch bei Änderungen an transitiven Importen.
    let status = Command::new("bun")
        .args([
            "build",
            "public/archiv.ts",
            "public/haendler-pdf.ts",
            "public/ods.ts",
            "public/start.ts",
            "public/orte.ts",
            "public/aufnahme/aufnahme.ts",
            "--root=public",
            "--target=browser",
            "--format=esm",
            "--minify",
            "--outdir",
        ])
        .arg(std::path::Path::new(&out).join("pages"))
        .status()
        .expect("Bun fehlt.");
    assert!(
        status.success(),
        "Seitenmodule konnten nicht gebaut werden."
    );
    let status = Command::new("bun")
        .args([
            "build",
            "public/auswertung.ts",
            "--target=browser",
            "--format=cjs",
            "--outfile",
        ])
        .arg(std::path::Path::new(&out).join("auswertung.cjs"))
        .status()
        .expect("Bun fehlt.");
    assert!(
        status.success(),
        "Auswertungsmodul konnte nicht gebaut werden."
    );
}
