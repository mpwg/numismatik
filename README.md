<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
# Numismatik

Privates Münzarchiv zum Selbsthosten. Das responsive Web-Frontend dient der Suche nach Exemplaren, dem Vergleich von Wertspannen und der Auswahl für eine Begutachtung. Eine SQLite-Datei hält den gemeinsamen Bestand einschließlich AVIF-Fotos, vorberechneten Vorschauen, Fotozuordnungen und früheren Bearbeitungsständen. Das Projekt enthält keine Sammlung.

## Lokal mit Docker

GitHub Actions veröffentlicht das Projekt-Image für Linux auf AMD64 und ARM64 in der GitHub Container Registry. Der folgende Aufruf liest die offizielle Repository-Adresse aus `Cargo.toml` und verwendet das fertige Image.

```sh
export NUMISMATIK_IMAGE="ghcr.io/$(sed -n 's|^repository = "https://github.com/\([^"]*\)"$|\1|p' Cargo.toml):latest"
docker compose pull archive
docker compose up -d --no-build archive
```

Neben `latest` gibt es die Programmversion (etwa `0.4.0`) und `sha-<vollständiger Git-Commit>`. Für einen eigenen lokalen Build die Variable entfernen und das Image aus dem Checkout erstellen.

```sh
unset NUMISMATIK_IMAGE
docker compose up --build -d
```

Öffne [localhost](http://127.0.0.1:8080). Der lokale Compose-Dienst bindet ausschließlich an die Loopback-Adresse und speichert die Daten in einem separaten Docker-Volume. Die Sammlung ist beim ersten Start leer. Zum Anhalten dient `docker compose down`. Die Option `-v` würde auch die Daten löschen.

**Betrieb im Netzwerk** benötigt einen authentifizierenden Reverse-Proxy. Die Anwendung hat keine eigene Anmeldung. Im Container wird ein gemeinsamer Bestand bearbeitet. Für einen privaten Server den Portabschnitt vollständig entfernen, nur den authentifizierenden Proxy über ein internes Netzwerk anbinden und die Umgebungsvariablen `TRUSTED_PROXY` auf dessen feste Quell-IP und `PUBLIC_ORIGIN` auf die exakte externe HTTPS-Adresse setzen. Alle Routen einschließlich der API und der Bilder schützen. Den Host-Header erhalten. Der Dienst vergleicht die TCP-Quelle mit dem konfigurierten Proxy. Eine private Verbindung zum Server und restriktive Gruppenfreigabe einrichten. Keine öffentliche Portfreigabe. Daten auf einem lokalen Dateisystem mit SQLite-Sperren und separater Sicherung ablegen.

## Bilder erfassen und auswerten

1. **Aufnahme** öffnen. Behälter, Blatt und Wendeart eintragen. Im Album bestimmen die leeren und belegten Fächer der Vorderansicht die Nummerierung. Auf einem Tablett jede Münze einzeln am selben Platz wenden. Geschlossene Verpackungen geschlossen lassen.
2. Fotos in guter Auflösung hinzufügen. Einzelbilder in JPEG, PNG, WebP, HEIC und AVIF sind möglich. Eine Serie umfasst ein Blatt mit einer oder zwei Ansichten und bis zu vier Detailbildern. Grenzen sind 30 MiB je Bild, 55 Megapixel, 16 384 Pixel je Kante und 120 MiB je Anfrage einschließlich Formular. Optional die Stückzahl zur Gegenkontrolle notieren. Bei offenen Serien lässt sich die Kontrollzahl ändern oder entfernen. Fotos werden aufrecht ausgerichtet und verlustbehaftet als AVIF gespeichert, in voller Auflösung mit Qualität 82 und als Vorschau mit Qualität 62. Das gilt auch für AVIF-Eingaben. Mehrere Münzen auf demselben Foto teilen sich das Bild. Der Katalog speichert den SHA-256-Wert der Eingabedatei zur Dublettenprüfung. Originale für spätere Detailprüfungen separat sichern.
3. Über **Aufnahmen** das Paket der offenen Serie herunterladen. Es enthält die ausgerichteten AVIF-Ansichten in voller Auflösung, `serie.json` und das Gerüst `ergebnis.json`. Nur privat weiterverarbeiten. Die Zuordnung kann mit Bildassistenz oder von Hand erfolgen. Es läuft kein externer Erkennungsdienst im Hintergrund.
4. Eine Ergebnisdatei mit der echten Serienkennung aus dem Paket erstellen und unter **Entwurf bearbeiten** einlesen. Alternativ einen gemeinsamen Entwurf mit Codex bearbeiten. Die Stücke lassen sich einzeln korrigieren. Weitere Felder und neue Typen sind im JSON-Editor verfügbar. Unfertige Stände mit **Entwurf speichern** sichern und später fortsetzen. Mit **Speichern und prüfen** die Vorschau erstellen und erst nach Abgleich der Fächer übernehmen. Die Übernahme erfolgt in einer Transaktion und vergibt dauerhafte Inventarnummern. Neue Typen brauchen jeweils einen eindeutigen Schlüssel. Bestehende Typen lassen sich über ihren Schlüssel wiederverwenden.
5. In **Vergleich** und **Prüfliste** die Funde vergleichen. Unter **Bearbeiten** lassen sich auch der Münztyp aus den erfassten Ausgaben, die Bestimmungssicherheit und der Hinweis zur Gegenansicht korrigieren. Ein abgelesenes Jahr, ein vermutetes Jahr und eine offene Angabe bleiben unterscheidbar. Katalogrichtwerte für einen Referenzzustand und belegte Wertspannen je Exemplar getrennt führen. In **Begutachtung** Fragen anpassen und den Auszug als PDF oder CSV speichern. Vor Weitergabe eigene Freitexte, Pfade in Kopfzeilen und Standortoption kontrollieren.

## Münzen finden

Im **Vergleich** und unter **Fotos** sucht `5S 1960` nach 5 Schilling mit dem erfassten Jahrgang 1960. `10S`, `10 S` und `10 Schilling` finden Zehner über mehrere Münztypen und Materialien hinweg. Zusätzliche Begriffe wie ein Motiv oder `Fach 3` grenzen die Suche ein. Eine Jahreszahl in einer Notiz oder einem Prägezeitraum zählt nicht als abgelesenes Jahr.

**Ausgaben und Jahrgänge** zeigt die Treffer nach Münztyp. Ein Jahrgang öffnet die Fundorte. Bei einer gezielten Suche erscheinen mögliche Treffer gesondert, etwa ein Fünfer mit unlesbarem Jahr. **Im ganzen Bestand suchen** öffnet die Standorte ohne die aktiven Ansichts- und Albumfilter. Beim Schließen bleibt die vorherige Suche erhalten.

Unter **Serien** lassen sich die erfassten Prägeserien durchsuchen und aufklappen. In den Münzdetails zeigt **Im gesamten Bestand** die Stückzahlen für Nennwert, Münztyp und Prägeserie. Die offene Münze zählt jeweils mit. Die Gruppen können sich überschneiden. Das Archiv unterscheidet mehrere Exemplare über ihre Inventarnummern. Die Jahreszahlen in den Prüfhinweisen unter **Wert & Quellen** und in den Münzdetails öffnen die Treffer für den betreffenden Münztyp.

Für die Zuordnung verwendet das Archiv die Angaben zum Münztyp und die hinterlegten öffentlichen Typdaten. Ein numerischer Nennwert ohne erkennbare Währung genügt nicht. Bei unbekannter Serie oder unklarem Nennwert hilft die Suche nach Motiv, Inventarnummer oder Standort. Die Übersicht umfasst nur den erfassten Bestand.

**Standorte anzeigen** gruppiert die Treffer nach Behälter und Blatt. Öffne ein Blatt und wähle eine Markierung oder eine Zeile aus, um Bild und Stück einander zuzuordnen. Nach dem Umsortieren gilt der Standort in der Zeile. Fotos zeigen die Lage zum Aufnahmezeitpunkt. Reihe und Fach werden von vorn gezählt, einschließlich leerer Fächer.

### Gemeinsame Checklisten

1. **Zur Liste hinzufügen** übernimmt die bestätigten Treffer aller Ergebnisseiten oder das geöffnete Stück. Wähle eine vorhandene Liste oder gib einen neuen Namen ein. Mögliche Treffer kannst du gesondert einbeziehen.
2. Öffne **Checklisten** auf dem gewünschten Gerät. Wähle die Liste aus und hake gefundene Stücke ab. **Nur offene** blendet erledigte Einträge aus. Deaktiviere den Filter, um Haken zurückzunehmen.
3. Auch nach einer neuen Suche bleiben die Einträge bestehen. Beim Ergänzen behält jedes Stück seinen bisherigen Haken. Dieselbe Münze kann in mehreren Listen unabhängig abgehakt werden. Das Entfernen eines Eintrags oder einer Liste verändert weder den Bestand noch die Auswahl zur Begutachtung.

Alle Personen mit Archivzugang können die Listen sehen und bearbeiten. Beim Öffnen und bei der Rückkehr zum Tab lädt die Anwendung den aktuellen Stand. Bei einer zwischenzeitlichen Änderung am selben Eintrag den Stand neu laden und prüfen. Listen und Haken sind Teil der SQLite-Sicherung. Ein Haken dokumentiert keine Entnahme und keinen Verkauf.

## Jahrgänge und Wertvergleich

Der Filter **Prüfhinweis** zeigt unter **Zuerst ansehen** mögliche Varianten, auffällige Jahrgänge, Materialfragen und widersprüchliche Datierungen. **Bei guter Erhaltung** bündelt schwächere Hinweise, etwa auf frühe Sonderqualitäten. Auch vermutete Zuordnungen erscheinen als mögliche Treffer. **Wert & Quellen** nennt unabhängig vom einzelnen Stück alle hinterlegten Hinweise zu jedem erkannten Typ. Die Auswahl ist unvollständig. Fehlende Hinweise schließen einen Mehrwert nicht aus.

Die Serienzeile zeigt die Prägeserie des Münztyps und verlinkt [Numista](https://de.numista.com/). Jahresbereiche beziehen sich auf die Jahrgänge des Typs und können Lücken enthalten. Bei einer unsicheren Zuordnung steht „Mögliche Serie“. Vergleichslinks bei offener Legierung haben keinen Einfluss auf die Bewertung. Fehlt eine passende Typnummer, führt der Link zur deutschen Startseite. Die Links enthalten keine Suchbegriffe aus dem Archiv.

Für neue Ausgaben unter `ausgaben` die belegte Prägeserie optional als `praegeserie` (bis 200 Zeichen) und die Numista-Nummer als `katalog` angeben. Ohne eigene Serienangabe verwendet die Anwendung die hinterlegten öffentlichen Typdaten oder zeigt das Motiv zur weiteren Bestimmung. Das Feld `serie` der Ergebnisdatei bezeichnet weiterhin die Fotoaufnahme.

Die Zuordnung der Wertangaben verwendet die öffentliche Numista-Nummer im numerischen Feld `katalog`. Unterstützt werden österreichische Groschen und Schilling der zweiten Republik einschließlich der silbernen Fünfer und Zehner. Quellen, Stichtag und ausgewählte Referenzwerte stehen in [werte.ts](public/werte.ts). Die Auswertung läuft lokal im Browser. Es werden keine Preise automatisch aktualisiert und keine Bestandsdaten an Händler übertragen.

Die Details trennen den rechnerischen OeNB-Anteil, ein bedingtes Ankaufsbeispiel oder die Schwelle zum Umtausch und den Sammlerwert. Im Rechner gilt der eingegebene Preis je Kilogramm der gesamten Legierung. Die Eingabe gilt nur für die aktuelle Detailansicht. Eine Katalogangabe für „sehr schön“ setzt sichere Typ- und Jahresangaben voraus. Vorhandene Jahrgangspreise unter `vergleich` gehen ergänzenden Richtwerten vor. Die eigene belegte Spanne hat beim Sortieren weiterhin Vorrang.

### Beispiel für eine Ergebnisdatei

Die folgenden Angaben sind frei erfunden. Koordinaten beziehen sich auf die ausgerichteten AVIF-Bilder aus dem Paket. Pro Bild wird ein Array aus Mittelpunkt X, Mittelpunkt Y, Ausschnittbreite in Pixeln und Drehwinkel im Uhrzeigersinn erwartet. Der Ursprung liegt links oben. Die Koordinaten der Rückseite beziehen sich auf das tatsächliche Rückseitenfoto. Bei einseitiger Erfassung entfällt `hinten`. Mehrere Stücke in einem Fach benötigen unterschiedliche Lageangaben.

```json
{
  "serie": "KennungAusDemPaket",
  "ausgaben": {
    "Muster": {
      "name": "1 Musterstück",
      "motiv": "Stern",
      "praegeserie": "Sternserie 2000–2010",
      "material": "offen",
      "grund": "Motiv und Nennwert sichtbar."
    }
  },
  "muenzen": [{
    "reihe": 1, "fach": 2, "lage": "einzeln", "typ": "Muster",
    "land": "Beispielland", "typSicher": true,
    "vorn": [260, 340, 210, 0], "hinten": [740, 330, 210, -30],
    "jahr": null, "jahrStatus": "offen", "paarung": "Einzelplatz",
    "erhaltung": "Relief erkennbar", "praegequalitaet": "offen",
    "beobachtung": "Reflex auf der Hülle", "einschaetzung": "Offen",
    "pruefen": "Jahrgang am Original ablesen."
  }]
}
```

Weitere Jahrstatus sind `abgelesen` und `vermutet`. Einschätzungen lauten `Keine Besonderheit`, `Interessant`, `Potenziell wertvoll` oder `Offen`. Wenn sich die Münzen beim Umblättern verschieben, die Paarung ausdrücklich als unsicher kennzeichnen. Bewertung, Echtheitsprüfung und Identifikation von Varianten erfordern gegebenenfalls das Original.

## Eine abgeschlossene Serie ergänzen

Unter **Aufnahme → Eingang** bei der erfassten Serie **Wieder öffnen** wählen. Die optionale Kontrollzahl umfasst alle Stücke auf dem Blatt einschließlich der bereits erfassten. Die Bildfelder können leer bleiben. Bei neuen Gesamtaufnahmen die Wendeart passend zu diesen Bildern wählen. Das Archiv sichert den bisherigen Stand und behält alle alten Fotos. Vorhandene Stücke bleiben mit ihren bisherigen Ausschnitten, Inventarnummern und Korrekturen im Katalog.

Der neue Entwurf enthält nur Ergänzungen. Die belegten Plätze stehen im Editor und im Feld `vorhanden` der Entwurfsabfrage. In der Vorschau umfasst `anzahl` das ganze Blatt, `neu` zählt die Ergänzungen. Der neue Beleg nennt unter `nummern` nur die neu vergebenen Inventarnummern. Zum erneuten Abschließen ohne zusätzliche Stücke den leeren Nachtrag prüfen und übernehmen. Frühere Freigaben sind ungültig.

## Aus Codex steuern

Der Befehl `numismatik mcp` startet einen MCP-Server über die Standardein- und -ausgabe. Er benötigt eine vorhandene Datenbank. Die Web-App muss für diese Verbindung keinen zusätzlichen Port öffnen. MCP läuft mit den Rechten des Archivbenutzers und hat vollen Lese- und Schreibzugriff auf die Sammlung. Nur vertrauenswürdigen Clients bereitstellen. Die Webanmeldung schützt diesen separaten Zugang nicht.

Für eine lokale Installation mit dem Standardbestand genügt nach dem Build und dem ersten Start der App:

```sh
codex mcp add numismatik -- "$PWD/target/release/numismatik" mcp
```

Alternativ für einen privaten Server einen eigenen SSH-Schlüssel mit erzwungenem Befehl verwenden. Der Server darf für diesen Schlüssel ausschließlich die beiden festen Aufrufe `mcp` und `import` als Argument von Numismatik ausführen. Weiterleitungen, interaktive Shell und TTY sperren. Im Container beispielsweise `docker exec -i CONTAINER numismatik mcp` ohne TTY nutzen. Den Hostalias `numismatik-codex` mit eigener Identität, geprüftem Hostschlüssel, `IdentitiesOnly yes` und `BatchMode yes` in einer **privaten** Datei `~/.ssh/numismatik.conf` anlegen. Nur eine der beiden Varianten registrieren.

```sh
codex mcp add numismatik -- /usr/bin/ssh -T -F "$HOME/.ssh/numismatik.conf" numismatik-codex mcp
```

Den Ordner [numismatik](numismatik/SKILL.md) samt Importhelfer als Skill unter `~/.codex/skills/numismatik` installieren. Der Helfer setzt Python 3 und den beschriebenen SSH-Zugang voraus. Er überträgt ausgewählte Bilddateien blattweise in die Bildverarbeitung des Servers. Die Originaldateien bleiben unverändert. Ohne SSH die Fotos in der Web-App hochladen.

In einem neuen Chat zunächst mit `verbindung` den Zugriff ohne Bestandsdaten testen. Dann etwa „Zeige offene Serien“, „Prüfe die vermuteten Jahrgänge“ oder „Nimm die geprüften Stücke in den Bestand auf“ beauftragen. Aufgerufene Bestandsdaten, Bildvorschauen und Ausschnitte gelangen zur Auswertung in den Modellkontext. Die App startet keine eigenständige Hintergrundanalyse. Zum Trennen `codex mcp remove numismatik` ausführen und die zugehörige SSH-Freigabe entfernen.

### Belegte Fächer tauschen

Mit dem MCP-Werkzeug `umsortieren` kann Codex zwei oder mehr einzeln belegte Fächer derselben Reihe in einer abgeschlossenen Serie tauschen. Inventarnummer und Fotos bleiben beim Stück. Für neue Nahaufnahmen nimmt `import.py` pro Stück ein `--paar VORN HINTEN` entgegen. Damit lassen sich auch nur die Bilder eines einzelnen Stücks ersetzen. Bisherige Fotos bleiben im Archiv.

Der [Ablauf im Skill](numismatik/SKILL.md#belegte-fächer-tauschen) verlangt eine Vorschau. Die Bestätigung gilt nur für dieselben Stückversionen, Zielfächer, Angaben und Bilddateien. Vor der gemeinsamen Änderung wird eine Sicherung angelegt. Die aktuelle Belegung steht unter `vorhanden` in der Serie, der ursprüngliche Aufnahmebeleg bleibt erhalten.

## Administration und Sicherung

Die folgenden Befehle sind innerhalb des Containers verfügbar, z. B. über `docker compose exec -T archive numismatik status`. Binäre Ausgaben und Sicherungen ausschließlich außerhalb des Projekts speichern.

| Aufruf nach `numismatik` | Ergebnis |
| --- | --- |
| `status` | Stückzahl und Integritätsprüfung |
| `list` | Serien samt Foto-Metadaten als JSON |
| `export ID` | Privates Aufnahmepaket auf der Standardausgabe |
| `draft ID` | Serie und aktuellen Entwurf mit Version lesen |
| `save -` | Zwischenstand mit `serie`, `version`, `notiz` und `ergebnis` speichern |
| `preview -` | Mit `serie` und `version` den gespeicherten Stand prüfen und Vorschaukennung erhalten |
| `accept -` | Mit `serie`, `version` und `vorschau` sichern und übernehmen |
| `dump` | Bestandsindex ohne Bilddateien |
| `backup /data/kopie.sqlite3` | Konsistente Online-Sicherung mit Integritätsprüfung in eine neue Datei |

Seit Version 0.3 erwarten `preview` und `accept` die oben genannten JSON-Felder statt einer losen Ergebnisdatei. Beim ersten Speichern gilt Version 0. Das Feld `ergebnis` enthält die vollständige Ergebnisdatei aus dem Beispiel. Jede Speicherung liefert die neue Version. Änderungen an Entwurf oder Kontrollzahl verwerfen die Vorschau. Bei Konflikten den Stand neu laden und eigene Korrekturen abgleichen. Eine identische Wiederholung der Übernahme gibt den gespeicherten Beleg zurück.

Vor jeder Serienübernahme entsteht automatisch eine vollständige, geprüfte Kopie `sicherung-<Kennung>.sqlite3` neben der Datenbank. Bei einem Fehler bleibt die Serie offen. Freien Platz überwachen und ältere Sicherungen nach eigener Aufbewahrungsregel auslagern. Es gibt keine automatische Löschung.

Die Sicherung auf ein unabhängiges Medium kopieren und regelmäßig zurückspielen. Für den Wiederanlauf den Dienst stoppen, das bisherige Datenverzeichnis erhalten und eine geprüfte Sicherung in ein neues leeres Datenvolume als `archiv.sqlite3` einspielen. Schreibrechte für den Containerbenutzer setzen. Anschließend Dienst starten und Bestand, Bilder und Integrität prüfen. Keine offene Datenbank ohne ihre WAL-Dateien kopieren.

### Umstieg von Datenbankversion 3 oder 4

Zuerst mit dem bisherigen Programm eine Online-Sicherung anlegen und auf einer separaten Kopie testen. Beim ersten Öffnen mit der neuen Version sichert das Archiv den bisherigen Stand automatisch in einer geprüften Datei neben der Datenbank. Dafür muss Platz für eine vollständige Kopie vorhanden sein. Das Archiv ergänzt die Tabellen für Checklisten und bei Version 3 auch die Entwurfstabelle. Nach erfolgreicher Umstellung gilt Datenbankversion 5. Für eine Rückkehr den Dienst stoppen, den neuen Bestand separat erhalten und die vorherige Sicherung mit dem bisherigen Programm aus einem leeren Datenverzeichnis starten.

### Umstieg von Datenbankversion 1 oder 2

Den alten Dienst stoppen und den vollständigen Bestand einschließlich eventueller WAL-Dateien sichern. Mit der neuen Programmversion und `ARCHIVE_DIR` auf dem vorhandenen Datenordner zunächst `numismatik backup /pfad/zur/kopie/archiv.sqlite3` in ein neues, leeres Verzeichnis ausführen. Dann `ARCHIVE_DIR` auf den Kopieordner setzen und dort `numismatik upgrade` sowie `numismatik status` ausführen. Das Upgrade ersetzt die eingebetteten Originale durch AVIF-Bilder. Die frühere Datenbank für eine Rückkehr und die Originalbilder separat aufbewahren. Vor dem Umschalten Nummern, Zuordnungen und Bildausschnitte kontrollieren. Für den Umstieg temporär zusätzlichen freien Speicher einplanen.

## Entwicklung

Aktuelles stabiles Rust, Cargo, Bun, einen C-Compiler für SQLite sowie `avifenc` und `avifdec` verwenden. Unter macOS genügen die Command Line Tools und `brew install libavif` neben Rust. HEIC wird dort mit `sips` gelesen. Unter Debian Trixie werden `libavif-bin`, `libheif-examples`, `libheif-plugin-libde265`, `util-linux` und `coreutils` benötigt. Die Voreinstellung für den Datenordner ist ein separater Ordner `Numismatik-Privat` im Benutzerverzeichnis. `ARCHIVE_DIR` kann auf ein anderes externes Verzeichnis verweisen. Die Anwendung verweigert Datenpfade im Quellordner. Zum Testen nur synthetische Daten verwenden.

```sh
bun install --frozen-lockfile --ignore-scripts
bun run check
bun test
cargo fmt --check
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked
cargo build --release --locked
target/release/numismatik serve
```

Der Server ist in Rust geschrieben. Cargo kompiliert über `build.rs` die TypeScript-Module mit strikter Typprüfung ins Build-Verzeichnis und bettet die Browserdateien ein. Im laufenden Container wird keine JavaScript-Laufzeit benötigt. Für die isolierte Webentwicklung erzeugt `bun run build` die Module unter `target/web`.

Immer die neueste stabile TypeScript-Version einsetzen. Vor Änderungen `bun info typescript version` prüfen, gegebenenfalls mit `bun add --dev --exact typescript@latest` aktualisieren und die Lockdatei mitführen. Als Ausgabeziel dient `ESNext`. Nach Updates in WebKit und Chromium testen.

Lizenz [AGPL-3.0-or-later](LICENSE). Die Fußzeile im Katalog und in der Fotoaufnahme zeigt die laufende Programmversion und verlinkt das öffentliche GitHub-Repository. Beide Angaben stammen aus `Cargo.toml`. Der Quellcode ist auf GitHub verfügbar. Der Archivserver bietet keinen direkten Quellcode-Download an.
