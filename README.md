<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
# Numismatik

Privates Münzarchiv zum Selbsthosten. Das responsive Web-Frontend dient der Suche nach Exemplaren, dem Vergleich von Wertspannen und der Auswahl für eine Begutachtung. Eine SQLite-Datei hält den gemeinsamen Bestand einschließlich Originalbildern, vorberechneten Vorschauen, Fotozuordnungen und früheren Bearbeitungsständen. Das Projekt enthält keine Sammlung.

## Lokal mit Docker

```sh
docker compose up --build -d
```

Öffne [localhost](http://127.0.0.1:8080). Der lokale Compose-Dienst bindet ausschließlich an die Loopback-Adresse und speichert die Daten in einem separaten Docker-Volume. Die Sammlung ist beim ersten Start leer. Zum Anhalten dient `docker compose down`. Die Option `-v` würde auch die Daten löschen.

**Betrieb im Netzwerk** benötigt einen authentifizierenden Reverse-Proxy. Die Anwendung hat keine eigene Anmeldung. Im Container wird ein gemeinsamer Bestand bearbeitet. Für einen privaten Server den Portabschnitt vollständig entfernen, nur den authentifizierenden Proxy über ein internes Netzwerk anbinden und die Umgebungsvariablen `TRUSTED_PROXY` auf dessen feste Quell-IP und `PUBLIC_ORIGIN` auf die exakte externe HTTPS-Adresse setzen. Alle Routen einschließlich der API und der Bilder schützen. Den Host-Header erhalten. Der Dienst vergleicht die TCP-Quelle mit dem konfigurierten Proxy. Eine private Verbindung zum Server und restriktive Gruppenfreigabe einrichten. Keine öffentliche Portfreigabe. Daten auf einem lokalen Dateisystem mit SQLite-Sperren und separater Sicherung ablegen.

## Bilder erfassen und auswerten

1. **Aufnahme** öffnen. Behälter, Blatt und Wendeart eintragen. Im Album bestimmen die leeren und belegten Fächer der Vorderansicht die Nummerierung. Auf einem Tablett jede Münze einzeln am selben Platz wenden. Geschlossene Verpackungen geschlossen lassen.
2. Fotos in guter Auflösung hinzufügen. JPEG, PNG, WebP und HEIC sind möglich. Eine Serie umfasst ein Blatt mit einer oder zwei Ansichten und bis zu vier Detailbildern. Optional die Stückzahl zur Gegenkontrolle notieren. Das Original bleibt unverändert. Ansichten werden gemäß Bildorientierung erzeugt. Doppelter Upload desselben Originals oder Blatts wird blockiert.
3. Über **Aufnahmen** das Paket der offenen Serie herunterladen. Es enthält die Originale mit möglichen Standort-Metadaten, aufrecht ausgerichtete JPEG-Ansichten, `serie.json` und das Gerüst `ergebnis.json`. Nur privat weiterverarbeiten. Die Zuordnung kann mit Bildassistenz oder von Hand erfolgen. Es läuft kein externer Erkennungsdienst im Hintergrund.
4. Eine Ergebnisdatei mit der echten Serienkennung aus dem Paket erstellen und über **Ergebnis einlesen** prüfen. Erst nach Abgleich der Fächer freigeben. Die Übernahme erfolgt in einer Transaktion und vergibt dauerhafte Inventarnummern. Neue Typen brauchen jeweils einen eindeutigen Schlüssel. Bestehende Typen lassen sich über ihren Schlüssel wiederverwenden.
5. In **Vergleich** und **Prüfliste** die Funde vergleichen. Ein abgelesenes Jahr, ein vermutetes Jahr und eine offene Angabe bleiben unterscheidbar. Katalogrichtwerte für einen Referenzzustand und belegte Wertspannen je Exemplar getrennt führen. In **Begutachtung** Fragen anpassen und den Auszug als PDF oder CSV speichern. Vor Weitergabe eigene Freitexte, Pfade in Kopfzeilen und Standortoption kontrollieren.

### Beispiel für eine Ergebnisdatei

Die folgenden Angaben sind frei erfunden. Koordinaten beziehen sich auf die ausgerichteten JPEG-Bilder aus dem Paket. Pro Bild wird ein Array aus Mittelpunkt X, Mittelpunkt Y, Ausschnittbreite in Pixeln und Drehwinkel im Uhrzeigersinn erwartet. Der Ursprung liegt links oben. Die Koordinaten der Rückseite beziehen sich auf das tatsächliche Rückseitenfoto. Bei einseitiger Erfassung entfällt `hinten`. Mehrere Stücke in einem Fach benötigen unterschiedliche Lageangaben.

```json
{
  "serie": "KennungAusDemPaket",
  "ausgaben": {
    "Muster": {
      "name": "1 Musterstück",
      "motiv": "Stern",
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

## Administration und Sicherung

Die folgenden Befehle sind innerhalb des Containers verfügbar, z. B. über `docker compose exec -T archive python -m app.cli status`. Binäre Ausgaben und Sicherungen ausschließlich außerhalb des Projekts speichern.

| Aufruf nach `python -m app.cli` | Ergebnis |
| --- | --- |
| `status` | Stückzahl und Integritätsprüfung |
| `list` | Serien samt Foto-Metadaten als JSON |
| `export ID` | Privates Aufnahmepaket auf der Standardausgabe |
| `preview -` | Ergebnis-JSON von der Standardeingabe prüfen und zurückrollen |
| `accept -` | Geprüfte Serie einmal übernehmen |
| `dump` | Bestandsindex ohne Bilddateien |
| `backup /data/kopie.sqlite3` | Konsistente Online-Sicherung mit Integritätsprüfung in eine neue Datei |

Die Sicherung auf ein unabhängiges Medium kopieren und regelmäßig zurückspielen. Für den Wiederanlauf den Dienst stoppen, das bisherige Datenverzeichnis erhalten und eine geprüfte Sicherung in ein neues leeres Datenvolume als `archiv.sqlite3` einspielen. Schreibrechte für den Containerbenutzer setzen. Anschließend Dienst starten und Bestand, Bilder und Integrität prüfen. Keine offene Datenbank ohne ihre WAL-Dateien kopieren.

## Entwicklung

Python 3.15 und uv verwenden. Die Voreinstellung für den Datenordner ist ein separater Ordner `Numismatik-Privat` im Benutzerverzeichnis. `ARCHIVE_DIR` kann auf ein anderes externes Verzeichnis verweisen. Die Anwendung verweigert Datenpfade im Quellordner. Zum Testen nur synthetische Daten verwenden.

```sh
uv sync --locked
uv run ruff check app tests
uv run pytest -q
uv run flask --app app.web:create_app run --host 127.0.0.1
```

Lizenz [AGPL-3.0-or-later](LICENSE). Der laufende Dienst bietet unter `/quelle.tar.gz` den Quellcode seiner Version mit Bauanleitung und Abhängigkeitsdateien an.
