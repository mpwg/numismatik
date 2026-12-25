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
}
