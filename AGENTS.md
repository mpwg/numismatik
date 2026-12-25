<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
# Arbeitsweise

Quellcode und private Daten müssen in getrennten Verzeichnisbäumen liegen. Niemals echte Bilder, Sammlungen, Sicherungen oder lokale Betriebsdateien im Checkout anlegen, auch nicht vorübergehend oder als ignorierte Datei. Externe Datenordner verwenden. Dieselbe Trennung gilt im Container.

- Dieses Repository ist öffentlich. Abgeschlossene, getestete Schritte regelmäßig lokal committen und nach Prüfung an den konfigurierten GitHub-Ursprung pushen. Nur den Arbeitsbranch übertragen. Keine Tags, Spiegelungen oder erzwungenen Pushes.
- Private Daten dürfen nie in Git, Build-Kontext, Logausgaben oder die angebotene Quelltextdatei gelangen. Ausschließlich generische Konfiguration, synthetische Tests und öffentliche Programmdateien verwenden. Vor jedem Push die zu übertragende Historie, Diffs, Commit-Metadaten und Dateiliste prüfen. Keine echten Standorte, Sammlungsdaten, Fotos, Datenbankdateien, Adressen, Betriebsdetails oder Zugangsdaten veröffentlichen. Anonymisierte Git-Identität beibehalten. Die lokale Betriebsumgebung und ihr Repository sind separat.
- Änderungen an den öffentlichen Dateien auch in den Freigabelisten für Git, Docker und den Quelltextdownload berücksichtigen. SPDX-Kennung AGPL-3.0-or-later in eigenen Quelldateien verwenden.
- Aktuelle stabile Abhängigkeiten prüfen, auch Hauptversionen. Lockdatei aktualisieren. Formatierung, Tests und Build nach Änderungen prüfen. Einschränkungen benennen.
- Bei der Fotoerfassung im privaten Bestand Serienkennung, Bildlage, Fachzählung und Jahrgangssicherheit abgleichen. Nur neue physische Stücke erfassen. Vor Übernahme eine Vorschau und Sicherung anlegen. Auswertungen und Sicherungen gehören ausschließlich in private Datenverzeichnisse.
- Bei Webänderungen Modern Web Guidance berücksichtigen. Formulare, Bilddarstellung und Tastaturbedienung auf Desktop und Mobilgeräten prüfen.
