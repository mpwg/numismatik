<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
# Numismatik

Privates Münzarchiv zum Selbsthosten. Du kannst deine Sammlung nach Alben und Prägeserien durchsuchen, Münzen vergleichen und offene Bestimmungen prüfen. Am Smartphone lassen sich direkt am Stück neue Fotos ergänzen. Eine SQLite-Datei hält den gemeinsamen Bestand einschließlich AVIF-Fotos, Vorschauen, Zuordnungen und früheren Bearbeitungsständen. Das Projekt enthält keine Sammlung.

[Mit Docker starten](#lokal-mit-docker) · [Eine Münze neu fotografieren](#eine-münze-neu-fotografieren-und-prüfen) · [Eine Serie erfassen](#eine-aufnahmeserie-erfassen) · [Codex einrichten](#aus-codex-steuern) · [Archiv sichern](#administration-und-sicherung)

## Münzsammlung

Das Logo öffnet die **Übersicht**. Am Desktop findest du die Hauptbereiche und Werkzeuge in der Seitenleiste, am Smartphone unter **Menü**.

| Unterseite | Hier findest du |
| --- | --- |
| **Übersicht** `/` | Bestand mit Suche und Filtern, zuletzt erfasste Münzen und offene Aufgaben. Auch `/muenzen` öffnet diese Übersicht. |
| **Alben** `/alben` | Alben, Blattminiaturen und die Münzen in jedem Fach. |
| **Serien** `/serien` | Die Prägeserien der Sammlung und die zugehörigen Stücke. |
| **Zu prüfen** `/pruefliste` | Offene Bestimmungen und vorgemerkte Fotos. Jede betroffene Münze zählt einmal, auch bei mehreren Prüfgründen. |
| **Export** `/export` | Münzliste als PDF, ODS mit oder ohne Bilder und CSV-Münzindex. |

**Vom Stück zum Album.** Öffne eine Münze, etwa `/muenzen/M0042`. Je nach Zuordnung gelangst du zu ihrer Serie, zum ganzen Album mit Blattminiaturen (`/alben?album=A1`) oder direkt auf ihr Blatt (`/alben?bereich=B7&muenze=M0042`). Dort ist das Stück markiert. Du kannst jede Münze einzeln öffnen, auch bei mehreren Stücken im selben Fach, und zur Serie oder zum Album wechseln. Fehlt bei einem losen Stück der Albumbezug, bleibt die Münze über die Suche erreichbar.

**Vom Blatt zur Münze.** Das digitale Blatt ergibt sich aus der aktuellen Belegung. Auf kleinen Bildschirmen zeigt eine Fachübersicht die Reihen breiter Blätter. Wähle eine Reihe, um die Münzen darin zu sehen. Lücken zwischen bekannten Fächern bedeuten „Nicht erfasst“. Ob das Fach leer ist, bleibt offen. Stücke ohne Fachangabe stehen separat. Die Originalfotos dokumentieren die Anordnung zum Aufnahmezeitpunkt, auch wenn eine Münze inzwischen umgezogen ist.

Unter **Werkzeuge** liegen Aufnahmen, Checklisten, Begutachtung und Aufbewahrung. Die Begutachtung enthält deine eigene Auswahl samt Fragen und bleibt unabhängig von **Zu prüfen**. **Neue Aufnahme** beginnt eine Aufnahmeserie. **Foto aufnehmen** ergänzt eine bestehende Münze. Für beides brauchst du mindestens die Rolle **Bearbeiten**. Die **Verwaltung** mit Sicherungen, Integritätsprüfung und Erstimport ist der Rolle **Verwalten** vorbehalten.

## Auswertungen

Unter `/auswertungen` stehen fünf Berichte für den gesamten erfassten Bestand. Wähle eine Kennzahl, um die zugehörigen Münzen zu öffnen. Die Spalte rechts zeigt den Parameter für einen Direktlink wie `/auswertungen?bereich=bestand`.

| Bericht | Was wird gezählt oder verglichen? | `bereich` |
| --- | --- | --- |
| **Bestand** | Münzen nach Land, Nennwert, Jahrzehnt und Aufbewahrung, einschließlich loser Stücke und unklarer Angaben. | `bestand` |
| **Mehrfachstücke** | Mehrere Exemplare mit gesichertem Typ und gleichem abgelesenem Jahrgang. Unsichere Zuordnungen stehen separat. Unterschiede in der Prägung lassen sich am Stück prüfen. | `mehrfach` |
| **Serien & Jahrgänge** | Bestätigte Jahrgänge je Prägeserie. Ein Jahr zählt je Serie einmal. Aus dem Bestand allein lässt sich keine vollständige Liste fehlender Jahrgänge ableiten. | `jahrgaenge` |
| **Wert & Quellen** | Die Summe belegter Einzelspannen mit Quelle und Datum. Stücke ohne belegten Wert und Katalogrichtwerte werden gesondert ausgewiesen. | `wert` |
| **Erfassungsqualität** | Vollständige Hauptbildpaare, bestätigte Typen, abgelesene Jahrgänge sowie fehlende Angaben und neue Fotos zur Auswertung. | `qualitaet` |

## Lokal mit Docker

Bei einer ausdrücklich ausgelösten Freigabe veröffentlicht GitHub Actions das Projekt-Image für Linux auf AMD64 und ARM64 in der GitHub Container Registry. Der folgende Aufruf liest die offizielle Repository-Adresse aus `Cargo.toml` und verwendet das fertige Image.

```sh
export NUMISMATIK_IMAGE="ghcr.io/$(sed -n 's|^repository = "https://github.com/\([^"]*\)"$|\1|p' Cargo.toml):latest"
docker compose pull archive
docker compose up -d --no-build archive
```

Bei einer Freigabe erhält das Image die Tags `latest`, die Programmversion aus `Cargo.toml` und `sha-<vollständiger Git-Commit>`. Für einen eigenen lokalen Build die Variable entfernen und das Image aus dem Checkout erstellen.

```sh
unset NUMISMATIK_IMAGE
docker compose up --build -d
```

Öffne [localhost](http://127.0.0.1:8080). Der lokale Compose-Dienst bindet ausschließlich an die Loopback-Adresse und speichert die Daten in einem separaten Docker-Volume. Die Sammlung ist beim ersten Start leer. Zum Anhalten dient `docker compose down`. Die Option `-v` würde auch die Daten löschen.

### Private Daten getrennt halten

Im Container liegt das Archiv unter `/data`. Bei einem lokalen Aufruf ist `~/Numismatik-Privat` voreingestellt. Mit `ARCHIVE_DIR` kannst du ein anderes externes Verzeichnis wählen. Quellcode und private Daten gehören in getrennte Verzeichnisbäume. Der Dienst weist überlappende Archiv- und Quellordner zurück.

Bewahre Originalfotos, Datenbanken, Sicherungen, Exporte, Auswertungen und lokale Betriebsdateien auch vorübergehend nur außerhalb des Checkouts auf. Die Ausschlusslisten [für Git](.gitignore) und [für den Docker-Build](.dockerignore) erfassen typische private Dateien und Verzeichnisse. Prüfe vor dem Veröffentlichen trotzdem die vollständige Dateiliste und die Änderungen. Ein unbekannter Dateiname oder eine bereits versionierte Datei kann eine Ausschlussregel umgehen.

**Betrieb im Netzwerk** benötigt einen authentifizierenden Reverse-Proxy. Die Anwendung hat keine eigene Anmeldung. Im Container wird ein gemeinsamer Bestand bearbeitet. Für einen privaten Server den Portabschnitt vollständig entfernen, nur den authentifizierenden Proxy über ein internes Netzwerk anbinden und die Umgebungsvariablen `TRUSTED_PROXY` auf dessen feste Quell-IP und `PUBLIC_ORIGIN` auf die exakte externe HTTPS-Adresse setzen. Alle Routen einschließlich der API und der Bilder schützen. Den Host-Header erhalten. Der Dienst vergleicht die TCP-Quelle mit dem konfigurierten Proxy. Eine private Verbindung zum Server und restriktive Gruppenfreigabe einrichten. Keine öffentliche Portfreigabe. Daten auf einem lokalen Dateisystem mit SQLite-Sperren und separater Sicherung ablegen.

## Anmeldung und Rechte mit Authentik

Ohne die beiden Proxy-Variablen gilt der lokale Einzelplatzbetrieb mit der Rolle **Verwalten** und einem lokalen Hostnamen. Jeder Client, der den Prozess erreichen und einen solchen Host-Header setzen kann, hätte Vollzugriff. Deshalb diesen Modus nur auf einem vertrauenswürdigen Rechner mit isoliertem Netzwerk einsetzen.

Im Netzwerk gilt für Webansichten, Fotos, Downloads und alle API-Versionen derselbe Ablauf.

1. In Authentik einen Proxy-Provider für die Anwendung mit Zugriffspolitik und eigenen Gruppen einrichten. Eine [Scope-Zuordnung für zusätzliche Header](https://docs.goauthentik.io/add-secure-apps/providers/proxy/custom_headers/) im Provider aktivieren. Aus den administrativ verwalteten Gruppen den Header `X-Archiv-Rolle` mit `lesen`, `bearbeiten` oder `verwalten` bilden. Ohne Zuordnung bleibt er leer. Bei mehreren Rollen im selben Feld, getrennt durch `|`, gilt die höchste bekannte Rolle. Benutzer dürfen die Zuordnung nicht selbst ändern.
2. Am Proxy vom Client gelieferte Identitäts- und Rollenheader vor der Authentifizierung entfernen. Bei [Caddy mit Forward Auth](https://docs.goauthentik.io/add-secure-apps/providers/proxy/server_caddy/) die Reihenfolge mit `route` festlegen und nach erfolgreicher Prüfung `copy_headers X-Authentik-Uid X-Archiv-Rolle` verwenden. Nur diese bestätigten Werte weiterreichen. Zugangsdaten vor dem Archiv entfernen. Den Outpost-Pfad nach der Anleitung direkt an den Outpost leiten.
3. Für Seiten nach der Anmeldung den ursprünglichen Pfad samt Query auf demselben erlaubten HTTPS-Ursprung wiederherstellen. Anfragen an `/api/*` bei fehlender Sitzung mit HTTP 401 beantworten. Login-HTML und automatische Wiederholung von Schreibzugriffen vermeiden.
4. Für externe Programme einen eigenen, möglichst gering berechtigten Dienstzugang einrichten. Der Proxy prüft das für seinen Provider ausgestellte [OAuth-Bearer-Token](https://docs.goauthentik.io/add-secure-apps/providers/proxy/header_authentication/). Ein Authentik-Verwaltungstoken eignet sich dafür nicht. Weder Tokens noch Cookies oder Rollen in Links schreiben.

Vor einer Umstellung in der Zielumgebung mit separaten Testkonten prüfen, ob `GET /api/v1/sitzung` die erwartete Rolle zeigt und ob ein Direktlink nach der Anmeldung einschließlich Suchparametern wieder erscheint. Fehlende UID muss 401, fehlende Rolle oder unzulässiger Zugriff 403 ergeben. Eingeschleuste Header dürfen keinen Zugriff gewähren. Mit dem Dienstkonto zusätzlich erlaubte und verbotene Aufrufe sowie den Ablauf der Berechtigung testen. Erst nach einer erfolgreichen Wiederherstellungsprobe umschalten.

## Direktlinks und REST-API

Der Link **REST-API** im Katalog öffnet `/api/v1/openapi.json`. Die OpenAPI-3.1-Beschreibung enthält Eingaben, Antworten, Fehler und je Operation die Mindestrolle in `x-required-role`. Die Tabelle verwendet API-Pfade relativ zu `/api/v1`. Bearbeiten umfasst Lesen, Verwalten umfasst beide Rollen.

| Bedienweg und Seite | API | Mindestrolle | Prüfung |
| --- | --- | --- | --- |
| Übersicht `/`, digitale Alben `/alben`, Auswertungen `/auswertungen`, Zu prüfen `/pruefliste` | `GET /katalog` | Lesen | Belegung, Filter, Kennzahlen |
| Export `/export` | `POST /export.ods` mit `X-Numismatik: 1` | Lesen | Vollständige ODS mit Bildern, Auswahl per Nummer und Version |
| Vergleich, Münzen, Fotos und Blätter unter `/vergleich`, `/muenzen`, `/fotos`, `/blaetter` | `GET /start`, `/startbilder`, `/katalog`, `/bestand`, `/muenzen`, `/export.csv` | Lesen | Navigation, Suche, CSV |
| Prägeserien `/serien`, Wert und Quellen `/werte`, Händlerangebot im Münzdetail | `GET /serien?q=…`, `/werte`, `/muenzen/{id}/bewertung?kilopreis=…` | Lesen | Auswertung, Werte |
| Exemplar `/muenzen/M0042`, Aufnahmen und Bildlagen | `GET /muenzen/{id}`, `/muenzen/{id}/ansicht` | Lesen | Direktlink, Containerwechsel |
| Fotohistorie und Prüfaufträge am Stück | `GET /muenzen/{id}/zusatzfotos` | Lesen | Bildzuordnung, offene Prüfungen |
| Zusatzaufnahme speichern, Prüfung vormerken oder abschließen | `POST /muenzen/{id}/zusatzfotos`, `PATCH /muenzen/{id}/zusatzfotos/{eintrag}` | Bearbeiten | Vorschau, Stückversion |
| Vorder- und Rückseite gemeinsam als Hauptbilder wählen | `POST /muenzen/{id}/hauptbilder` | Bearbeiten | Vollständiges Paar, Stückversion |
| Exemplar bearbeiten, Frage und Begutachtungsauswahl ändern | `PATCH /muenzen/{id}` | Bearbeiten | Korrektur, Versionskonflikt |
| Begutachtung `/begutachtung`, Drucken und CSV | `GET /begutachtung`, `/export.csv?begutachtung=1` | Lesen | Auswertung, CSV |
| Checklisten `/checklisten` und `/checklisten/{id}` | `GET /checklisten` und `/checklisten/{id}` | Lesen | Checklisten, Navigation |
| Liste anlegen, ergänzen, umbenennen, abhaken oder löschen | `POST /checklisten`, `PATCH` und `DELETE` auf `/checklisten/{id}` und `/checklisten/{id}/{eintrag}` | Bearbeiten | Checklisten, konkurrierende Änderungen |
| Bilder und Ausschnitte | `GET /fotos/{id}/ansicht`, `/miniaturen/{id}` | Lesen | Fotos, Direktlinks |
| Aufbewahrung `/aufbewahrung`, `/aufbewahrung/{id}` und `/bereiche/{id}` | `GET /aufbewahrung`, `/bereiche`, jeweils auch mit `/{id}` und `/{id}/ansicht` | Lesen | Orte, Migration |
| Behälter und Bereiche anlegen, benennen, Einband auswählen, Bereiche verschieben | `POST /aufbewahrung`, `/bereiche`, jeweils `PATCH` mit `/{id}` | Bearbeiten | Ortswechsel, Konflikt |
| Beim Exemplar **Umlagern**, in der Reihe **Fächer tauschen oder Fotos ersetzen** | `POST /muenzen/{id}/ort`, `/umsortieren` | Bearbeiten | Belegung, Bildtausch |
| Foto `/fotos/{id}`, Ausschnitt wählen | `GET /fotos/{id}`, `/vorschau/{id}`, `/fotos/{id}/ausschnitt` | Lesen | Bildabruf, Formular |
| Eingang `/aufnahmen`, Serie `/aufnahmen/{id}`, Entwurf mit `/entwurf`, Paket laden | `GET /aufnahmen`, `/aufnahmen/{id}`, dazu `/entwurf` und `/export` | Lesen | Aufnahme, Export |
| `/aufnahmen/neu`, Wiederöffnung und Kontrollzahl | `POST /aufnahmen`, `PATCH /aufnahmen/{id}` | Bearbeiten | Upload, Nachtrag |
| Entwurf speichern, prüfen und übernehmen | `POST /aufnahmen/{id}/entwurf`, `/pruefen` und `/uebernehmen` unter derselben Serie | Bearbeiten | Gemischte Aufnahme, Wiederholung |
| Belege an der Serie und `/belege/{id}` | `GET /belege` und `/belege/{id}` | Lesen | Nachtrag, Containerwechsel |
| `/verwaltung` mit Integrität, Sicherungen und Erstimport | `GET /verwaltung/integritaet`, `POST /verwaltung/sicherungen`, `POST /verwaltung/erstimport` | Verwalten | Rechte, Sicherung, Import |

Im Katalog übernimmt die URL den aktuellen Suchtext, die Filter, Sortierung und Seite, etwa `/muenzen?q=5S+1960&sortierung=platz&seite=2`. Der Link zeigt die Abfrage im jeweils aktuellen Bestand. Suchtexte können in Verlauf, kopierten Links und Proxyprotokollen auftauchen. Querys von der Protokollierung ausnehmen. Münzlinks enthalten nur die Inventarnummer. Zurück führt im selben Tab zur vorherigen Liste. Die lokale Eingabe im Wertrechner bleibt flüchtig. Der Begutachtungsbericht liefert strukturierte Daten mit Bildreferenzen, ohne Preisfelder und standardmäßig ohne Standort. Mit `standort=1` kommt der aktuelle Ort dazu. Das PDF entsteht im Druckdialog des Browsers.

Bei Änderungen `X-Numismatik: 1` und den passenden Inhaltstyp senden. Erst die aktuelle Version lesen. Bei HTTP 409 den neuen Stand abgleichen und eine Vorschau erneut prüfen. Beispiel für eine Umlagerung mit der im Beispiel gelesenen Version 3.

```http
POST /api/v1/muenzen/M0042/ort HTTP/1.1
Content-Type: application/json
X-Numismatik: 1

{"version":3,"ort":{"bereich":"B7","reihe":1,"fach":4}}
```

`ort: null` bedeutet lose Aufbewahrung, `{"album":"DOSE"}` direkt im Behälter. Das Feld `album` bezeichnet aus Kompatibilitätsgründen jede Behälterart. `bereich` steht für ein bestimmtes Blatt oder eine Einlage. Beim Umnummerieren oder Verschieben bleiben dessen Kennung, URL und Inhalt zusammen. Reihe und Fach werden nur gemeinsam vergeben und haben keine eigene URL. Mehrfachbelegung verlangt unterschiedliche Lagen. Fotos und frühere Belege zeigen die damalige Zuordnung.

Die bisherigen Einstiege `/`, `/index.html` und `/aufnahme/` bleiben erreichbar. Für bestehende Clients bleiben die unversionierten Pfade unter `/api/bestand`, `/api/listen`, `/api/muenzen`, `/api/fotos`, `/api/vorschau` und `/api/serien` mit derselben Rollenprüfung erhalten. Alte `/api/serien` sind Fotoaufnahmen und heißen jetzt `/api/v1/aufnahmen`. Das neue `/api/v1/serien` enthält Prägeserien. Die Weboberfläche verwendet ausschließlich v1. Der lokale Befehl für das einmalige Upgrade sehr alter Datenbanken und die Offline-Wiederherstellung bleiben Betriebsaufgaben.

Für Zusatzfotos enthält das Formular (`multipart/form-data`) die Stückversion `version` und ein Bild in `vorn`, `hinten`, `rand` oder `detail`. Für ein Paar beide Felder `vorn` und `hinten` zusammen senden. Optional enthält `auftraege` eine JSON-Liste der Prüffragen. Die Antwort liefert die aktuelle Stückversion und die Fotohistorie. Eine Änderung der Vormerkung verwendet die Eintragskennung und die JSON-Felder `version`, `offen` und `auftraege`. Die Hauptbildwahl benötigt `version`, `fotoVorn` und `fotoHinten`. Im Katalog gibt `neueFotos` die Zahl offener Fotoeinträge des Stücks an.

## HTTP/3 am HTTPS-Einstieg

Der private Reverse-Proxy übernimmt TLS und HTTP/3 für den Browser. Bei [Caddy](https://caddyserver.com/docs/json/apps/http/servers/protocols/) benötigt HTTP/3 einen erreichbaren UDP-Port für QUIC. TCP für HTTP/2 beibehalten. Nur innerhalb des freigegebenen privaten Netzes bereitstellen. Die Verbindung vom Proxy zum Archiv bleibt intern. Dafür sind weder öffentliche Portfreigaben am Archiv noch Änderungen an den Rollen erforderlich. Mit einem HTTP/3-fähigen curl lässt sich der Zugang ohne Übermittlung von Anmeldedaten prüfen.

```sh
curl --http3-only --silent --show-error --output /dev/null \
  --write-out 'HTTP %{http_version} Status %{response_code}\n' \
  "$PUBLIC_ORIGIN/api/v1/sitzung"
```

Hinter einem Anmeldeproxy mit der beschriebenen API-Konfiguration ist ohne Sitzung HTTP 3 mit Status 401 zu erwarten.

## Ladezeiten und Bildgrößen

Beim Öffnen des Münzbestands lädt die Seite die Sitzung und bis zu 32 Treffer in der normalen Sortierung. Die ersten Stücke lassen sich sofort öffnen. Der vollständige Suchindex und die Bilder folgen parallel. Erst bei vollständigem Index sind Filter und Sammelaktionen freigegeben. Die Browser-Zeitmarken `start-bereit` und `katalog-bereit` unterscheiden beide Zeitpunkte.

Der Dienst hält die zuletzt berechneten Antworten für `/api/v1/start`, `/api/v1/startbilder`, `/api/v1/katalog` und `/api/v1/bestand` im Arbeitsspeicher. Für jede Ansicht sind höchstens 32 MiB einschließlich komprimierter Fassung vorgesehen. Der Server prüft pro Abruf die Datenbankdatei und die SQLite-Änderungskennung auf derselben lesenden Verbindung. Nach einem Neustart oder einer Änderung wird die Ansicht neu berechnet. Ändert sich der Stand während einer Berechnung, wird das Ergebnis für den nächsten Abruf verworfen. Die ersten vier Stücke können kleine Bilder mit Versionsabgleich aus der Blattvorschau oder den vorberechneten Miniaturen beziehen.

Die Bildhistorie folgt beim Öffnen eines Stücks. Der vollständige Bestand mit Aufnahmeserien bleibt unter `/api/v1/bestand` verfügbar. Zusatzaufnahmen liefert `/api/v1/muenzen/{id}/zusatzfotos`. Die Such- und Sortierregeln im Browser und in der API verwenden dieselben TypeScript-Module. Bei der Seitensuche ergänzt der Dienst die Bildhistorie im selben Lesestand nur für die angezeigten Treffer.

Textantworten ab 512 Byte können mit gzip übertragen werden. Nur Programmdateien unter einer vom Inhalt abhängigen URL dürfen im privaten Browsercache bleiben. HTML, Archivdaten und Fotos werden mit `private, no-store` ausgeliefert. Im Netzwerkfenster des Browsers zeigt `Server-Timing` die Zeit bis zur API-Antwort. Upload, Bildverarbeitung und Auswertung sind getrennt begrenzt. Für den Empfang von Uploads gelten drei Minuten und insgesamt 120 MiB.

Die Liste lädt Bilder erst in der Nähe des sichtbaren Bereichs. Mit `numismatik miniaturen` lassen sich quadratische JPEG-Ausschnitte von 256 Pixeln im privaten Datenordner vorberechnen. Der Befehl erzeugt `miniaturen.cache` und übernimmt beim nächsten Aufruf die noch passenden Ausschnitte. Nach neuen Bildern oder geänderten Bildlagen erneut ausführen. Bis dahin verwendet das Archiv automatisch die Blattvorschau. Die Kennzeichen `miniVorn` und `miniHinten` im Katalog zeigen die Verfügbarkeit an, beispielsweise für `/api/v1/miniaturen/M0042-vorn`. Der Server prüft die aktuelle Bildzuordnung bei jedem Abruf. In der Fotoansicht bleibt die volle Auflösung verfügbar. Den Cache wie private Fotos behandeln. Er ist unabhängig von der Sicherung und kann bei gestopptem Dienst entfernt und neu erzeugt werden.

## Eine Münze neu fotografieren und prüfen

1. Öffne die Münze und wähle in der **Fotohistorie** die Aktion **Foto aufnehmen**. Wähle Detail, Vorderseite, Rückseite, Rand oder Bildpaar. Nutze **Kamera** oder **Datei wählen**. Bei Paaren fotografiere die Münze mittig und formatfüllend, da das Archiv für die Hauptbilder den mittigen Ausschnitt verwendet.
2. Prüfe die Vorschau. Optional kannst du Jahrgang, Prägestätte, Erhaltung, Besonderheiten oder eine vollständige Neubestimmung vormerken. **Speichern und später prüfen** legt die Bilder im privaten Archiv ab. Die Inventarnummer, der Standort, die Stückzahl und die bisherigen Hauptbilder bleiben erhalten. Es startet keine Übertragung an einen KI-Dienst.
3. Öffne in der Übersicht **Neue Fotos zur Auswertung** (`/pruefliste?grund=fotos`). Mit **Prüfauftrag ändern** kannst du die Fragen anpassen. **Manuell prüfen** öffnet die bisherigen Angaben zum Bearbeiten. Speichere die Korrekturen und wähle **Als geprüft markieren**, wenn die Fragen zu dieser Aufnahme geklärt sind. Andere offene Prüfgründe bleiben erhalten. Über **Erneut prüfen** kannst du eine Aufnahme wieder vormerken.

**Als Hauptbilder verwenden** steht nur bei vollständigen Bildpaaren derselben Aufnahme dieses Stücks zur Verfügung. Auch ein früheres vollständiges Paar kann wieder ausgewählt werden. Einzelbilder bleiben zur Prüfung erhalten. Durch die Wahl der Hauptbilder ändert sich die Vormerkung nicht.

### Prüfung im Chat

Öffne **Im Chat prüfen** bei der vorgemerkten Aufnahme. Du kannst einen Auftrag kopieren oder später selbst eine Frage stellen.

- **Codex mit Archivzugang** kann die ausgewählten Bilder aus dem Archiv lesen. Auch ein Sammelauftrag ist möglich, etwa „Prüfe bei allen vorgemerkten Fotos die Jahreszahl und kennzeichne unsichere Lesungen.“
- **ChatGPT ohne Archivzugang** benötigt die ausgewählten Bilder und deine Frage. Die Downloadlinks im Auftrag liefern die einzelnen Bilder. Ein ganzes Aufnahmepaket kann weitere Stücke und Standorte enthalten. Kopiere anschließend die Einschätzung zusammen mit der Inventarnummer in den Codex-Chat.

Codex zeigt dir die Inventarnummer, die verwendeten Bilder und die bisherigen und vorgeschlagenen Angaben samt Begründung. Gib im Chat nur die gewünschten Änderungen frei, etwa „Übernimm nur den Jahrgang 1966 als abgelesen.“ Codex schreibt die freigegebenen Angaben direkt ins Archiv und meldet, was offen bleibt. Eine zweite Freigabe in der Web-App entfällt. Bei einer zwischenzeitlichen Änderung ist ein neuer Vergleich mit erneuter Freigabe nötig.

## Eine Aufnahmeserie erfassen

Für eine neue Serie oder ein ganzes Blatt gilt der folgende Ablauf. Beim Verlassen einer neuen Aufnahme oder eines Entwurfs warnt das Archiv vor ungespeicherten Änderungen. Wenn du den Wechsel abbrichst, bleiben Eingaben und ausgewählte Fotos erhalten.

1. **Aufnahmen → Neue Aufnahme** öffnen. Wendeart und bei Bedarf Behälter und Blatt eintragen. Für lose Stücke kann beides entfallen. Im Album bestimmen die leeren und belegten Fächer der Vorderansicht die Nummerierung. Auf einem Tablett jede Münze einzeln am selben Platz wenden. Geschlossene Verpackungen geschlossen lassen.
2. Fotos in guter Auflösung hinzufügen. Einzelbilder in JPEG, PNG, WebP, HEIC und AVIF sind möglich. Eine Serie umfasst eine oder zwei Ansichten und bis zu vier Detailbildern. Grenzen sind 30 MiB je Bild, 55 Megapixel, 16 384 Pixel je Kante und 120 MiB je Anfrage einschließlich Formular. Optional die Stückzahl zur Gegenkontrolle notieren. Bei offenen Serien lässt sich die Kontrollzahl ändern oder entfernen. Fotos werden aufrecht ausgerichtet und verlustbehaftet als AVIF gespeichert, in voller Auflösung mit Qualität 82 und als Vorschau mit Qualität 62. Das gilt auch für AVIF-Eingaben. Mehrere Münzen auf demselben Foto teilen sich das Bild. Der Katalog speichert den SHA-256-Wert der Eingabedatei zur Dublettenprüfung. Originale für spätere Detailprüfungen separat sichern.
3. Über **Aufnahmen** das Paket der offenen Serie herunterladen. Es enthält die ausgerichteten AVIF-Ansichten in voller Auflösung, `serie.json` und das Gerüst `ergebnis.json`. Nur privat weiterverarbeiten. Die Zuordnung kann mit Bildassistenz oder von Hand erfolgen. Es läuft kein externer Erkennungsdienst im Hintergrund.
4. Eine Ergebnisdatei mit der echten Serienkennung aus dem Paket erstellen und unter **Entwurf bearbeiten** einlesen. Alternativ einen gemeinsamen Entwurf mit Codex bearbeiten. Die Stücke lassen sich einzeln korrigieren. Im Formular lassen sich neue Typen anlegen und bekannte Münzen über ihre Inventarnummer zuordnen. Weitere Felder sind im JSON-Editor verfügbar. Unfertige Stände mit **Entwurf speichern** sichern und später fortsetzen. Mit **Speichern und prüfen** die Vorschau erstellen und erst nach Abgleich der Fächer übernehmen. Eine Übernahme vergibt nur für neue physische Stücke eine Inventarnummer. Bekannte Exemplare bekommen einen zusätzlichen Bildbezug. Neue Typen brauchen jeweils einen eindeutigen Schlüssel. Bestehende Typen lassen sich über ihren Schlüssel wiederverwenden.
5. Unter **Zu prüfen** offene Bestimmungen ansehen. Unter **Bearbeiten** lassen sich auch der Münztyp aus den erfassten Ausgaben, die Bestimmungssicherheit und der Hinweis zur Gegenansicht korrigieren. Ein abgelesenes Jahr, ein vermutetes Jahr und eine offene Angabe bleiben unterscheidbar. Katalogrichtwerte für einen Referenzzustand und belegte Wertspannen je Exemplar getrennt führen. In **Begutachtung** Fragen anpassen und den Auszug als PDF oder CSV speichern. Vor Weitergabe eigene Freitexte, Pfade in Kopfzeilen und Standortoption kontrollieren.

## Münzen finden

Die Suche nach `5S 1960` findet 5 Schilling mit dem erfassten Jahrgang 1960. `10S`, `10 S` und `10 Schilling` finden Zehner über mehrere Münztypen und Materialien hinweg. Zusätzliche Begriffe wie ein Motiv oder `Fach 3` grenzen die Suche ein. Eine Jahreszahl in einer Notiz oder einem Prägezeitraum zählt nicht als abgelesenes Jahr. In einem Album, auf dem Blatt und in den Serien kannst du auf **Zu prüfen** einschränken.

**Ausgaben und Jahrgänge** zeigt die Treffer nach Münztyp. Ein Jahrgang öffnet die Fundorte. Bei einer gezielten Suche erscheinen mögliche Treffer gesondert, etwa ein Fünfer mit unlesbarem Jahr. **Im ganzen Bestand suchen** öffnet die Standorte ohne die aktiven Ansichts- und Albumfilter. Beim Schließen bleibt die vorherige Suche erhalten.

Unter **Serien** lassen sich die erfassten Prägeserien durchsuchen und aufklappen. In den Münzdetails zeigt **Im gesamten Bestand** die Stückzahlen für Nennwert, Münztyp und Prägeserie. Die offene Münze zählt jeweils mit. Die Gruppen können sich überschneiden. Das Archiv unterscheidet mehrere Exemplare über ihre Inventarnummern. Die Jahreszahlen in den Prüfhinweisen unter **Wert & Quellen** und in den Münzdetails öffnen die Treffer für den betreffenden Münztyp.

Für die Zuordnung verwendet das Archiv die Angaben zum Münztyp und die hinterlegten öffentlichen Typdaten. Ein numerischer Nennwert ohne erkennbare Währung genügt nicht. Bei unbekannter Serie oder unklarem Nennwert hilft die Suche nach Motiv, Inventarnummer oder Standort. Die Übersicht umfasst nur den erfassten Bestand.

**Standorte anzeigen** gruppiert die Treffer nach Behälter und Blatt. Öffne ein Blatt und wähle eine Markierung oder eine Zeile aus, um Bild und Stück einander zuzuordnen. Nach dem Umsortieren gilt der Standort in der Zeile. Fotos zeigen die Lage zum Aufnahmezeitpunkt. Reihe und Fach werden von vorn gezählt, einschließlich leerer Fächer.

### Gemeinsame Checklisten

1. **Zur Liste hinzufügen** übernimmt die bestätigten Treffer aller Ergebnisseiten oder das geöffnete Stück. Wähle eine vorhandene Liste oder gib einen neuen Namen ein. Mögliche Treffer kannst du gesondert einbeziehen.
2. Öffne **Checklisten** auf dem gewünschten Gerät. Wähle die Liste aus und hake gefundene Stücke ab. **Nur offene** blendet erledigte Einträge aus. Deaktiviere den Filter, um Haken zurückzunehmen.
3. Auch nach einer neuen Suche bleiben die Einträge bestehen. Beim Ergänzen behält jedes Stück seinen bisherigen Haken. Dieselbe Münze kann in mehreren Listen unabhängig abgehakt werden. Das Entfernen eines Eintrags oder einer Liste verändert weder den Bestand noch die Auswahl zur Begutachtung.

Alle Archivrollen dürfen Listen lesen. Änderungen erfordern mindestens die Rolle Bearbeiten. Beim Öffnen und bei der Rückkehr zum Tab lädt die Anwendung den aktuellen Stand. Bei einer zwischenzeitlichen Änderung am selben Eintrag den Stand neu laden und prüfen. Listen und Haken sind Teil der SQLite-Sicherung. Ein Haken dokumentiert keine Entnahme und keinen Verkauf.

### Münzliste

Öffne **Export** in der Navigation oder wähle **Treffer exportieren** in der Übersicht. Bei einer gefilterten Suche sind die bestätigten Treffer aller Seiten vorausgewählt. **Zurück zur Suche** bringt dich mit deinen Filtern auf dieselbe Ergebnisseite zurück. Mögliche Treffer bleiben außen vor. Mit **Gesamte Sammlung** nimmst du alle Stücke unabhängig von den Filtern auf.

Die Liste gruppiert nach Land, Material, Nennwert und Jahrgang. Gleiche Stücke erscheinen zum Beispiel als **4x 10S, 1963**. Jede Ausgabe erhält einen Abschnitt mit den verfügbaren Angaben zu Prägeserie, Prägezeitraum, Motiv, Numista-Nummer, Sollgewicht, Durchmesser und Rand. Prägestätten und Prägequalitäten erhalten eigene Zeilen. Unterschiedliche Erhaltungsgrade stehen mit Stückzahlen in der jeweiligen Zeile. Unbestimmte Münzen stehen mit den verfügbaren Angaben am Ende. Eine Münze mit unleserlichem Jahr passt zur Suche nach `10S`, bei `10S 1963` bleibt sie außen vor.

Unter **Ausgabe** stehen vier Varianten zur Wahl.

- **PDF · Übersicht** erstellt die kompakte Münzliste für die Weitergabe.
- **ODS · Übersicht** übernimmt dieselben Angaben in eine Tabelle. Anzahl und Jahr sind Zahlen. Unbestimmte Münzen erhalten ein eigenes Tabellenblatt.
- **ODS · Komplett** ist für die eigene Auswertung gedacht. Die drei Tabellenblätter **Münzen**, **Werte** und **Aufnahmen** lassen sich über die Inventarnummer zuordnen. Die Datei enthält auch Standorte, Werte, unveränderte Originalnotizen und eingebettete Bilder. Der Export übernimmt die Münzausschnitte der Aufnahmeserien sowie Zusatzfotos, einschließlich Randbildern und Bildpaaren. Die eingebetteten JPEGs haben bis zu 256 Pixel Kantenlänge. **Hohe Bildauflösung** verwendet die Originalaufnahmen und erhöht die Grenze auf 1024 Pixel. Fehlt bei einer alten Blattaufnahme die Bildposition, steht dort „Ausschnitt fehlt“. Ganze Albumblätter bleiben im Archiv.
- **CSV · Münzindex** enthält pro Münze eine Zeile mit Standorten, Werten und Originalnotizen ohne Bilder.

Für **ODS · Komplett** übermittelt der Browser die Stücknummern, Versionen und die gewünschte Bildauflösung in einer Anfrage. Der Server prüft die Auswahl und erstellt die Datei. Er verarbeitet jedes Quellbild einmal und überträgt die Tabelle fortlaufend, ohne eine Exportkopie im Archiv abzulegen. Lass die Exportseite bis zum Download geöffnet. Mit **Abbrechen** kannst du die Übertragung beenden. Beide Übersichten entstehen im Browser.

Prüfe die Freitexte vor der Weitergabe. Beobachtungen im Schlussabschnitt kannst du für beide Übersichten kürzen oder löschen. Die Änderungen bleiben beim Wechsel des Umfangs erhalten und verfallen beim Verlassen der Exportseite. Die Sammlung bleibt unverändert.

Beide Übersichten lassen Bilder, Inventarnummern, Standorte, Preise, interne Bewertungen und Archivlinks weg. Die Münzliste ist unabhängig von der Auswahl unter **Begutachtung**.

## Jahrgänge und Wertvergleich

Der Filter **Prüfhinweis** zeigt unter **Zuerst ansehen** mögliche Varianten, auffällige Jahrgänge, Materialfragen und widersprüchliche Datierungen. **Bei guter Erhaltung** bündelt schwächere Hinweise, etwa auf frühe Sonderqualitäten. Auch vermutete Zuordnungen erscheinen als mögliche Treffer. **Wert & Quellen** nennt unabhängig vom einzelnen Stück alle hinterlegten Hinweise zu jedem erkannten Typ. Die Auswahl ist unvollständig. Fehlende Hinweise schließen einen Mehrwert nicht aus.

Die Serienzeile zeigt die Prägeserie des Münztyps und verlinkt [Numista](https://de.numista.com/). Jahresbereiche beziehen sich auf die Jahrgänge des Typs und können Lücken enthalten. Bei einer unsicheren Zuordnung steht „Mögliche Serie“. Vergleichslinks bei offener Legierung haben keinen Einfluss auf die Bewertung. Fehlt eine passende Typnummer, führt der Link zur deutschen Startseite. Die Links enthalten keine Suchbegriffe aus dem Archiv.

Für neue Ausgaben unter `ausgaben` die belegte Prägeserie optional als `praegeserie` (bis 200 Zeichen) und die Numista-Nummer als `katalog` angeben. Ohne eigene Serienangabe verwendet die Anwendung die hinterlegten öffentlichen Typdaten oder zeigt das Motiv zur weiteren Bestimmung. Das Feld `serie` der Ergebnisdatei bezeichnet weiterhin die Fotoaufnahme.

Die Zuordnung der Wertangaben verwendet die öffentliche Numista-Nummer im numerischen Feld `katalog`. Unterstützt werden österreichische Groschen und Schilling der zweiten Republik einschließlich der silbernen Fünfer und Zehner. Quellen, Stichtag und ausgewählte Referenzwerte stehen in [werte.ts](public/werte.ts). Browser und API verwenden dieselben lokalen Berechnungsregeln. Es werden keine Preise automatisch aktualisiert und keine Bestandsdaten an Händler übertragen.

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

### Bekannte und neue Exemplare auf einem Foto

Für jedes bekannte Exemplar im Formular die Inventarnummer wählen. Die Vorschau zeigt Zuordnung und Ortswechsel. Im Ergebnis-JSON stehen für ein bekanntes Exemplar etwa `{"bestand":"M0042","version":3,"vorn":[40,40,52,0]}` bei einer einseitigen Aufnahme. Ohne `ort` bleibt es an seinem bisherigen Platz. Bei einem neuen Exemplar das Feld `bestand` weglassen und `typ` setzen. Ohne abweichendes Ziel gilt dann der Aufnahmeort. `bestand: null` hält einen ungeklärten Eintrag im Entwurf und verhindert die Übernahme. Bildkoordinaten, Lage auf dem Foto und heutiger Aufbewahrungsort sind getrennte Angaben.

## Einband auswählen

Das Einbandfoto bei einer Aufnahme als Detail hochladen. Nach der Übernahme unter **Aufbewahrung** den Behälter öffnen, **Einband auswählen** und die Auswahl speichern. Ein früherer Einband bleibt auswählbar. **Kein Einband** hebt die Zuordnung auf. Alle Fotos bleiben mit ihren ursprünglichen Aufnahmen verbunden.

Die Rolle **Bearbeiten** kann mit `PATCH /api/v1/aufbewahrung/{id}` die aktuelle Behälterversion und die Bildkennung senden, etwa `{"version":1,"einband":"bild1"}`. Zulässig sind ein ursprünglicher Einband oder ein Detailfoto einer erfassten Serie desselben Behälters. `einband: null` entfernt die Zuordnung. Ohne das Feld bleibt die Auswahl erhalten. Name und Einband können gemeinsam geändert werden. Eine veraltete Version führt zu HTTP 409.

## Eine abgeschlossene Serie ergänzen

Unter **Aufnahmen** bei der erfassten Serie **Wieder öffnen** wählen. Die optionale Kontrollzahl umfasst alle Stücke auf dem Blatt einschließlich der bereits erfassten. Die Bildfelder können leer bleiben. Bei neuen Gesamtaufnahmen die Wendeart passend zu diesen Bildern wählen. Das Archiv sichert den bisherigen Stand und behält alle alten Fotos. Vorhandene Stücke bleiben mit ihren bisherigen Ausschnitten, Inventarnummern und Korrekturen im Katalog.

**Bei jedem Nachtrag ein aktuelles Paket laden.** Die Vorlage enthält den `fotosatz`. Nach einem Bildwechsel sind frühere Ergebnisdateien für diesen Nachtrag ungültig. Die Bestandszuordnung anhand der aktuellen Bilder prüfen. Nach dem Verschieben eines Blatts neue Gesamtfotos in einer eigenen Serie am aktuellen Ort erfassen. Ergänzungen auf den früheren Bildern sind weiterhin möglich.

Der neue Entwurf enthält nur Ergänzungen. Der Editor zeigt frühere Bildplätze, heute belegte Plätze und bekannte Stücke getrennt. Im Entwurf dienen `bildbelegung` und `abgleich` dem Vergleich mit dem Bestand. In der Vorschau umfasst `anzahl` das ganze Blatt, `neu` zählt die Ergänzungen. Der neue Beleg nennt unter `nummern` nur die neu vergebenen Inventarnummern. Zum erneuten Abschließen ohne zusätzliche Stücke den leeren Nachtrag prüfen und übernehmen. Jede erfolgreiche Übernahme hat einen eigenen Beleg. Eine identische Wiederholung liefert den damaligen Beleg, auch nach einem Nachtrag. Bei neuen Fotos die tatsächliche Belegung nach eventuellen Umlagerungen abgleichen.

## Aus Codex steuern

Der Befehl `numismatik mcp` startet einen MCP-Server über die Standardein- und -ausgabe. Er benötigt eine vorhandene Datenbank und keinen zusätzlichen Port. Die Webanmeldung und ihre Rollen gelten für diesen Zugang nicht. Nur vertrauenswürdigen Clients bereitstellen.

- `numismatik mcp --read-only` benötigt ein Archiv mit aktuellem Schema. Es bietet nur `verbindung`, `status`, `suchen`, `muenze`, `foto`, `serie` und `fotopruefungen` an. Auch damit lassen sich Bestandsdaten und Fotos der gesamten Sammlung abrufen. Eine Migration oder Freigabe von Änderungen ist ausgeschlossen.
- `numismatik mcp` hat mit den Rechten des Archivbenutzers Lese- und Schreibzugriff auf die Sammlung. Beim Start kann dieser Modus ein älteres Schema aktualisieren. Die Übernahme freigegebener Fotoauswertungen benötigt diesen Zugang.

Für eine lokale Installation mit dem Standardbestand kannst du nach dem Build und dem ersten Start der App den Schreibzugang so registrieren. Für reinen Lesezugriff hänge `--read-only` an den Befehl an.

```sh
codex mcp add numismatik -- "$PWD/target/release/numismatik" mcp
```

Alternativ für einen privaten Server einen eigenen SSH-Schlüssel mit erzwungenem Befehl verwenden. Der Server darf für diesen Schlüssel ausschließlich die beiden festen Aufrufe `mcp` und `import` als Argument von Numismatik ausführen. Weiterleitungen, interaktive Shell und TTY sperren. Im Container beispielsweise `docker exec -i CONTAINER numismatik mcp` ohne TTY nutzen. Den Hostalias `numismatik-codex` mit eigener Identität, geprüftem Hostschlüssel, `IdentitiesOnly yes` und `BatchMode yes` in einer **privaten** Datei `~/.ssh/numismatik.conf` anlegen. Nur eine der beiden Varianten registrieren.

```sh
codex mcp add numismatik -- /usr/bin/ssh -T -F "$HOME/.ssh/numismatik.conf" numismatik-codex mcp
```

Den Ordner [numismatik](numismatik/SKILL.md) samt Importhelfer als Skill unter `~/.codex/skills/numismatik` installieren. Der Helfer setzt Python 3 und den beschriebenen SSH-Zugang voraus. Er überträgt ausgewählte Bilddateien blattweise in die Bildverarbeitung des Servers. Die Originaldateien bleiben unverändert. Ohne SSH die Fotos in der Web-App hochladen.

In einem neuen Chat zunächst mit `verbindung` den Zugriff ohne Bestandsdaten testen. Dann etwa „Zeige offene Serien“, „Prüfe die vermuteten Jahrgänge“ oder „Nimm die geprüften Stücke in den Bestand auf“ beauftragen. Aufgerufene Bestandsdaten, Bildvorschauen und Ausschnitte gelangen zur Auswertung in den Modellkontext. Die App startet keine eigenständige Hintergrundanalyse. Zum Trennen `codex mcp remove numismatik` ausführen und die zugehörige SSH-Freigabe entfernen.

### Fotoauswertung mit MCP

1. `fotopruefungen` liefert die vorgemerkten Aufnahmen mit Inventarnummer, Stückversion und offenen Prüffragen. Mit `id` lässt sich die Abfrage auf ein Stück beschränken. Für mehrere Seiten dienen `offset` und `limit` (standardmäßig 32, höchstens 100). Die Bildkennungen aus `aufnahme.bilder` mit `foto` öffnen und die bisherigen Angaben mit `muenze` abgleichen.
2. Für jedes Stück `fotopruefung` zunächst ohne `vorschau` aufrufen. Der Auftrag enthält `id`, `version`, die vorgeschlagenen `felder` und unter `aufnahmen` die Eintragskennung `id` und die zugehörigen `bilder`. Nur tatsächlich geklärte Fragen unter `erledigt` angeben. `abschliessen` ist erst erlaubt, wenn keine Fragen zur Aufnahme übrig bleiben.
3. Die Vorschau im Chat besprechen. Nach ausdrücklicher Freigabe denselben Auftrag mit der zurückgegebenen `vorschau` senden. Bei einer Teilfreigabe den Auftrag auf die freigegebenen Änderungen begrenzen und die passende Vorschau neu berechnen. Bei geändertem Bestand die aktuelle Fassung erneut vergleichen und freigeben lassen. Das Archiv überprüft Version und Bildzuordnung, sichert den Bestand und speichert Änderungen und Vormerkungen gemeinsam.

### Belegte Fächer tauschen

Mit dem MCP-Werkzeug `umsortieren` kann Codex zwei oder mehr einzeln belegte Fächer derselben Reihe in einer abgeschlossenen Serie tauschen. Inventarnummer und Fotos bleiben beim Stück. Für neue Nahaufnahmen nimmt `import.py` pro Stück ein `--paar VORN HINTEN` entgegen. Damit lassen sich auch nur die Bilder eines einzelnen Stücks ersetzen. Bisherige Fotos bleiben im Archiv.

Der [Ablauf im Skill](numismatik/SKILL.md#belegte-fächer-tauschen) verlangt eine Vorschau. Die Bestätigung gilt nur für dieselben Stückversionen, Zielfächer, Angaben und Bilddateien. Vor der gemeinsamen Änderung wird eine Sicherung angelegt. Die aktuelle Belegung steht unter `vorhanden` in der Serie, der ursprüngliche Aufnahmebeleg bleibt erhalten.

**Verbindungsabbruch bei der Freigabe.** Für eine Fotoauswertung, einen Fachtausch, Fotoersatz oder Erstimport bewahrt das Archiv einen Beleg auf. Eine erneute Bestätigung mit derselben Vorschau und genau denselben Eingaben und Bildern liefert das bisherige Ergebnis. Eine neue Vorschau zu anderen Eingaben ist ein eigener Vorgang.

## Administration und Sicherung

Version **0.9.0** verwendet **SQLite-Schema 9**. Die Migration ergänzt die Zuordnung von Zusatzfotos und Prüfaufträgen zu den Stücken. Aufnahmeserien, bisherige Hauptbilder und Inventarnummern bleiben erhalten. Vor dem Umstieg eine Online-Sicherung mit der bisherigen Version erstellen und die Umstellung auf einer separaten Kopie testen.

Für Schema 3 bis 8 erstellt das Archiv vor der automatischen Migration eine geschützte Vollkopie. Dafür freien Platz in Größe des Archivs einplanen. Die Migration prüft Fremdschlüssel und Integrität vor dem Abschluss. Für eine Rückkehr die ursprüngliche Sicherung in einem getrennten Datenverzeichnis mit der bisherigen Programmversion öffnen. Für Schema 1 und 2 gilt das unten beschriebene Verfahren mit `upgrade`.

Die folgenden Befehle sind innerhalb des Containers verfügbar, z. B. über `docker compose exec -T archive numismatik status`. Binäre Ausgaben und Sicherungen ausschließlich außerhalb des Projekts speichern.

| Aufruf nach `numismatik` | Ergebnis |
| --- | --- |
| `init` | Archiv initialisieren und bei gesetzter `ARCHIVE_ID` dessen Kennung hinterlegen |
| `status` | Stückzahl, SQLite, Verweise, Bilddateien und Zuordnungen lesend prüfen |
| `status --bilder` | Zusätzlich das erste und letzte Bild samt Vorschau stichprobenartig dekodieren |
| `miniaturen` | Private Listenausschnitte erstellen oder aktualisieren |
| `mcp --read-only` | Nur lesende Werkzeuge für ein vorhandenes aktuelles Archiv ohne automatische Migration |
| `sicherungen` | Aufbewahrung einschließlich der geplanten neuen Kopie simulieren |
| `sicherungen --bereinigen` | Neue Sicherung erstellen, prüfen und anschließend eigene ältere Stände nach der Aufbewahrungsregel entfernen |
| `list` | Serien samt Foto-Metadaten als JSON |
| `export ID` | Privates Aufnahmepaket auf der Standardausgabe |
| `draft ID` | Serie und aktuellen Entwurf mit Version lesen |
| `save -` | Zwischenstand mit `serie`, `version`, `notiz` und `ergebnis` speichern |
| `preview -` | Mit `serie` und `version` den gespeicherten Stand prüfen und Vorschaukennung erhalten |
| `accept -` | Mit `serie`, `version` und `vorschau` sichern und übernehmen |
| `dump` | Bestandsindex ohne Bilddateien |
| `backup /data/kopie.sqlite3` | Konsistente Online-Sicherung mit Integritätsprüfung in eine neue Datei |

Seit Version 0.3 erwarten `preview` und `accept` die oben genannten JSON-Felder statt einer losen Ergebnisdatei. Beim ersten Speichern gilt Version 0. Das Feld `ergebnis` enthält die vollständige Ergebnisdatei aus dem Beispiel. Jede Speicherung liefert die neue Version. Änderungen an Entwurf oder Kontrollzahl verwerfen die Vorschau. Bei Konflikten den Stand neu laden und eigene Korrekturen abgleichen. Eine identische Wiederholung der Übernahme gibt den gespeicherten Beleg zurück.

Vor jeder Serienübernahme entsteht automatisch eine vollständige, geprüfte Kopie `sicherung-<Kennung>.sqlite3` neben der Datenbank. Auch das Hinzufügen von Zusatzfotos, das Ändern der Vormerkung oder der Hauptbilder und das Übernehmen einer Fotoauswertung lösen vor der Änderung eine Sicherung aus. Bei einem Sicherungsfehler unterbleibt die Änderung. Freien Platz überwachen und ältere Sicherungen nach eigener Aufbewahrungsregel auslagern. Es gibt keine automatische Löschung.

**Aufbewahrung auf ausdrücklichen Aufruf.** `numismatik sicherungen` zeigt zunächst die Auswahl. Erst `numismatik sicherungen --bereinigen` legt eine neue geprüfte Kopie an und bereinigt den Ordner. Erhalten bleiben die drei neuesten gültigen Stände, je ein Stand der letzten sieben Kalendertage und der letzten vier Kalenderwochen einschließlich des laufenden Tages und der laufenden Woche (UTC, Wochenbeginn Montag). Überschneidungen zählen einmal. Die Zuordnung wird anhand eines privaten Prüfbelegs neben der Kopie kontrolliert. Frühere Kopien ohne Beleg, fremde, veränderte oder verschobene Dateien sowie Migrationssicherungen bleiben unangetastet.

**Startschutz für den Dauerbetrieb.** Eine eigene unverwechselbare `ARCHIVE_ID` für das Volume festlegen und beim ersten `numismatik init` sowie bei `serve` übergeben. Erlaubt sind 1 bis 96 Buchstaben aus dem ASCII-Zeichensatz, Ziffern, Punkte, Unterstriche und Bindestriche. `init` schreibt die Datei `archive.id` im Datenverzeichnis. Bei abweichender Kennung oder fehlender Datenbank verweigert `serve` dann den Start. Ohne diese Option bleibt die bisherige Erstinitialisierung möglich.

Die Sicherung auf ein unabhängiges Medium kopieren und regelmäßig zurückspielen. Für den Wiederanlauf den Dienst stoppen, das bisherige Datenverzeichnis erhalten und eine geprüfte Sicherung in ein neues leeres Datenvolume als `archiv.sqlite3` einspielen. Schreibrechte für den Containerbenutzer setzen. Bei eingerichtetem Startschutz die wiederhergestellte Datenbank mit `numismatik init` und der vorgesehenen `ARCHIVE_ID` dem neuen Volume zuordnen. Mit `numismatik status --bilder` prüfen, anschließend den Dienst starten und Bestand, Bilder, Listen und Belege kontrollieren. Keine offene Datenbank ohne ihre WAL-Dateien kopieren.

### Besonderheiten beim Umstieg von Schema 3 bis 7

Schema 8 ergänzt die Belege für bestätigte Aufträge. Schema 7 speichert die Bildkennung des Einbands am Behälter und übernimmt vorhandene Einbände automatisch. Für Datenbanken vor Schema 6 ergänzt die Migration fehlende Checklisten und Entwurfstabellen und trennt Bereiche, aktuelle Belegung, Bildzuordnungen und Übernahmebelege. Vorhandene Entwürfe aus diesen Datenbanken erneut prüfen. Bereits überschriebene Belege lassen sich nicht wiederherstellen. Aus alten Daten abgeleitete Belege sind mit `unvollstaendig` gekennzeichnet.

### Umstieg von Datenbankversion 1 oder 2

Den alten Dienst stoppen und den vollständigen Bestand einschließlich eventueller WAL-Dateien sichern. Mit der neuen Programmversion und `ARCHIVE_DIR` auf dem vorhandenen Datenordner zunächst `numismatik backup /pfad/zur/kopie/archiv.sqlite3` in ein neues, leeres Verzeichnis ausführen. Dann `ARCHIVE_DIR` auf den Kopieordner setzen und dort `numismatik upgrade` sowie `numismatik status` ausführen. Das Upgrade ersetzt die eingebetteten Originale durch AVIF-Bilder. Die frühere Datenbank für eine Rückkehr und die Originalbilder separat aufbewahren. Vor dem Umschalten Nummern, Zuordnungen und Bildausschnitte kontrollieren. Für den Umstieg temporär zusätzlichen freien Speicher einplanen.

## Entwicklung

Aktuelles stabiles Rust, Cargo, Bun 1.5.0, einen C-Compiler für SQLite und QuickJS sowie `avifenc` und `avifdec` verwenden. Unter macOS genügen die Command Line Tools und `brew install libavif` neben Rust. HEIC wird dort mit `sips` gelesen. Unter Debian Trixie werden `libavif-bin`, `libheif-examples`, `libheif-plugin-libde265`, `util-linux` und `coreutils` benötigt. Zum Testen nur synthetische Daten in einem neuen externen Verzeichnis verwenden.

```sh
bun install --frozen-lockfile --ignore-scripts
bun run check
bun test
bun run build
cargo fmt --check
cargo clippy --locked --all-targets --all-features -- -D warnings
cargo test --locked --all-features
cargo build --release --locked
ARCHIVE_DIR="$(mktemp -d)" target/release/numismatik serve
```

Nach dem Release-Build vergleicht `python -B tests/contract.py` synthetische API-Antworten mit OpenAPI. Dafür werden die Python-Pakete Playwright und jsonschema benötigt. Anschließend prüft `python tests/browser.py` mit installiertem Playwright, Chromium, WebKit und pypdf die Kernabläufe an temporären Testarchiven. Der Fototest simuliert die Kamera über die Dateiauswahl und prüft Vorschau, Abbruch, Übertragungsfehler, Chat-Auftrag, manuelle Prüfung und Hauptbildwahl. Die Containerprüfung startet eine Sicherung auf einem eigenen leeren Volume.

### Datenbank und Web-Build

[src/db.rs](src/db.rs) öffnet SQLite-Verbindungen, prüft das Schema und steuert Migration und Transaktionen. HTTP und MCP trennen Lese- und Schreibaufträge. Ein Leseauftrag sieht über eine schreibgeschützte Verbindung einen konsistenten Stand. Für Änderungen reserviert SQLite mit `BEGIN IMMEDIATE` den Schreibzugriff bereits vor dem Versionsvergleich und der Sicherung. Bei einem Fehler wird die Transaktion zurückgerollt. [src/db/repository.rs](src/db/repository.rs) bündelt die Abfragen für Stücke, Aufbewahrung, Bilder und Suche auf der Verbindung des jeweiligen Auftrags.

Der Server ist in Rust geschrieben. Cargo kompiliert über `build.rs` die TypeScript-Module mit strikter Typprüfung ins Build-Verzeichnis und bettet die Browserdateien ein. Bun bündelt die gemeinsamen Such-, Export- und Wertfunktionen zusätzlich für das eingebettete QuickJS. Der Dienst verarbeitet Daten als JSON in einem Kontext ohne Dateisystem- oder Netzwerkmodule, mit Speicher- und Zeitgrenze. Der Container braucht keine separate Bun-Installation. Für die isolierte Webentwicklung erzeugt `bun run build` die Module unter `target/web`.

Immer die neueste stabile TypeScript-Version einsetzen. Vor Änderungen `bun info typescript version` prüfen, gegebenenfalls mit `bun add --dev --exact typescript@latest` aktualisieren und die Lockdatei mitführen. Als Ausgabeziel dient `ESNext`. Nach Updates in WebKit und Chromium testen.

Lizenz [AGPL-3.0-or-later](LICENSE). Die Fußzeile im Katalog und in der Fotoaufnahme zeigt die laufende Programmversion und verlinkt das öffentliche GitHub-Repository. Beide Angaben stammen aus `Cargo.toml`. Der Quellcode ist auf GitHub verfügbar. Der Archivserver bietet keinen direkten Quellcode-Download an.

### Preisvergleich

Unter **Auswertungen → Wert & Quellen** nach Prägeserie, Jahrgang, erster Erfassungsserie oder Einzelstück gruppieren. Die Suche und die Auswahl der Wertart begrenzen auch die Summen. Die Sortierung nach Betrag verwendet die Obergrenze. Jedes Stück zählt je Wertart höchstens einmal. Die drei Beträge sind Alternativen. Leere Spannen zählen nicht, ein belegter Nullwert zählt.

Unter **Bearbeiten → Preisvergleich** oder per Münzkorrektur jeweils beide Grenzen in Euro setzen oder mit zwei leeren Feldern löschen. Die Felder heißen `oenbMin/Max`, `sammlerMin/Max` und `materialMin/Max`. Für einen festen Umtauschbetrag beide Grenzen gleich setzen. `vergleichQuelle` und `vergleichStand` (JJJJ-MM-TT) gelten für die gesamte Zeile, `vergleichSerie` präzisiert die Ausgabe. Die Zahlen sind Momentaufnahmen. Bei einer Neubestimmung die Werte mitprüfen. Der normale CSV-Export enthält separate Spalten. Eigene belegte Einzelwerte bleiben unabhängig.
