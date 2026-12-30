<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
# Arbeitsweise

Quellcode und private Daten müssen in getrennten Verzeichnisbäumen liegen. Niemals echte Bilder, Sammlungen, Sicherungen oder lokale Betriebsdateien im Checkout anlegen, auch nicht vorübergehend oder als ignorierte Datei. Externe Datenordner verwenden. Dieselbe Trennung gilt im Container.

- Dieses Repository ist öffentlich. Abgeschlossene, getestete Schritte regelmäßig lokal committen und nach Prüfung an den konfigurierten GitHub-Ursprung pushen. Nur den Arbeitsbranch übertragen. Keine Tags, Spiegelungen oder erzwungenen Pushes.
- Private Daten dürfen nie in Git, Build-Kontext, Logausgaben oder die angebotene Quelltextdatei gelangen. Ausschließlich generische Konfiguration, synthetische Tests und öffentliche Programmdateien verwenden. Vor jedem Push die zu übertragende Historie, Diffs, Commit-Metadaten und Dateiliste prüfen. Keine echten Standorte, Sammlungsdaten, Fotos, Datenbankdateien, Adressen, Betriebsdetails oder Zugangsdaten veröffentlichen. Anonymisierte Git-Identität beibehalten. Die lokale Betriebsumgebung und ihr Repository sind separat.
- Git und Docker verwenden Ausschlusslisten. Neue private Dateitypen und Betriebsverzeichnisse in beiden Listen ausschließen. Vor dem Veröffentlichen auch neue Dateien und den Quelltextdownload prüfen. SPDX-Kennung AGPL-3.0-or-later in eigenen Quelldateien verwenden.
- Aktuelle stabile Abhängigkeiten prüfen, auch Hauptversionen. Lockdatei aktualisieren. Formatierung, Tests und Build nach Änderungen prüfen. Einschränkungen benennen.
- Bei der Fotoerfassung im privaten Bestand Serienkennung, Bildlage, Fachzählung und Jahrgangssicherheit abgleichen. Nur neue physische Stücke erfassen. Vor Übernahme eine Vorschau und Sicherung anlegen. Auswertungen und Sicherungen gehören ausschließlich in private Datenverzeichnisse.
- Bei Webänderungen Modern Web Guidance berücksichtigen. Formulare, Bilddarstellung und Tastaturbedienung auf Desktop und Mobilgeräten prüfen.
- Bun als Paketmanager und für den Web-Build verwenden. Die Weboberfläche ausschließlich in streng typisiertem TypeScript pflegen. Vor jeder Änderung die neueste stabile TypeScript-Version mit `bun info typescript version` prüfen, einschließlich neuer Hauptversionen. Bei Abweichung `bun add --dev --exact typescript@latest` ausführen und die Lockdatei mitführen. Keine Vorabversionen. `target`, `module` und ECMAScript-Bibliothek auf `ESNext` belassen. Browserunterstützung in WebKit und Chromium prüfen. Generiertes JavaScript gehört nur in das Build-Verzeichnis.

## Architektur und Prüfung

- Rust mit Axum und SQLite, striktes TypeScript mit Bun, selbst gehosteter Docker-Dienst. Änderungen am HTTP-Vertrag gemeinsam in Router, `src/openapi.rs`, Rollenprüfung, Browser und Tests pflegen. Die Weboberfläche greift ausschließlich über `/api/v1` auf das Archiv zu.
- Such- und Wertregeln werden in Browser und eingebettetem QuickJS ausgeführt. Die gemeinsamen TypeScript-Module müssen ohne DOM, Netzwerk und Dateisystem auswertbar bleiben.
- Lokal mit `bun install --frozen-lockfile --ignore-scripts`, `bun run check`, `bun test`, `bun run build`, `cargo fmt --check`, `cargo clippy --locked --all-targets --all-features -- -D warnings`, `cargo test --locked --all-features` und `cargo build --locked --release` prüfen. Für manuelle Tests `ARCHIVE_DIR` immer auf ein neues externes Verzeichnis setzen.
- Die Programmversion bereits im jeweiligen Pull Request nach SemVer gegenüber dem aktuellen Zielbranch erhöhen. `Cargo.toml` und `Cargo.lock` gemeinsam aktualisieren. Bei weiteren Commits desselben PR die Erhöhung vom Zielbranch aus prüfen. Beim späteren Release die geprüfte Version übernehmen.
- Containerprüfungen im Pull Request testen beide Linux-Architekturen und die Wiederverwendung des Volumes. Die Veröffentlichung eines Images ist ein eigener, ausdrücklich beauftragter Vorgang.

## Betrieb auf Unraid

- Auf Unraid muss Numismatik immer mit einem offiziellen Image aus einem veröffentlichten GitHub-Release dieses Projekts laufen. Verwende ausschließlich das in der GitHub-Freigabe ausgewiesene Image aus der GitHub Container Registry (GHCR). Gleiche vor einem Update oder Rollback den Image-Digest mit der veröffentlichten Freigabe ab. Lokale Builds und unveröffentlichte Test-Images sind für den Betrieb auf Unraid ausgeschlossen.
