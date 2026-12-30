// SPDX-License-Identifier: AGPL-3.0-or-later
import { generateWorkbook, type OdsCellOptions, type OdsWorksheetOptions } from '@office-open/ods';
import { bilder } from './ods-bilder.js';
import { readCatalog, record } from './api.js';
import { istHistorie } from './stueckfotos.js';
import { bewertung, conflict, type Coin } from './export.js';
import { asOf, seriesInfo, seriesYears, seriesFor } from './werte.js';
import type { Haendlerliste } from './haendler.js';

type Wert = string | number | null | undefined | OdsCellOptions;
type Zeile = Record<string, Wert>;

function zelle(wert: Wert, kopf = false): OdsCellOptions {
  if (wert && typeof wert === 'object') return wert;
  // Freitext immer als Wert setzen, auch bei einem führenden Gleichheitszeichen.
  const value =
    typeof wert === 'string'
      ? wert.toWellFormed().replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
      : wert;
  return {
    value,
    style: {
      font: { size: 10, bold: kopf, color: { rgb: kopf ? 'FFFFFF' : '302B29' } },
      fill: kopf ? { type: 'solid', foregroundColor: { rgb: '732537' } } : undefined,
      alignment: { wrapText: true, vertical: 'center' },
    },
  };
}

function blatt(name: string, zeilen: Zeile[], mitBildern = false): OdsWorksheetOptions {
  const keys = Array.from(new Set(zeilen.flatMap((z) => Object.keys(z))));
  const columns = keys.map((k, i) => {
    if (mitBildern && ['Vorderseite', 'Rückseite', 'Zusatzbild'].includes(k))
      return { min: i + 1, max: i + 1, width: 155 };
    let breite = k.length;
    for (const z of zeilen) breite = Math.max(breite, String(z[k] ?? '').length);
    return { min: i + 1, max: i + 1, width: Math.max(90, Math.min(390, breite * 8 + 24)) };
  });
  return {
    name,
    columns,
    rows: [
      { height: 24, cells: keys.map((k) => zelle(k, true)) },
      ...zeilen.map((z) => ({ height: mitBildern ? 112 : undefined, cells: keys.map((k) => zelle(z[k])) })),
    ],
  };
}

async function datei(worksheets: OdsWorksheetOptions[]) {
  const bytes = await generateWorkbook({ worksheets });
  return new Blob([new Uint8Array(bytes)], { type: 'application/vnd.oasis.opendocument.spreadsheet' });
}

// Derselbe reduzierte Datensatz wie im PDF. Kein Zugriff auf das Archiv.
export function uebersicht(liste: Haendlerliste) {
  const sheets: OdsWorksheetOptions[] = [];
  if (liste.gruppen.length)
    sheets.push(
      blatt(
        'Münzliste',
        liste.gruppen.flatMap((g) =>
          g.positionen.map((p) => ({
            Land: g.land,
            Material: g.material,
            Nennwert: g.nominal,
            Jahr: p.jahr,
            Anzahl: p.anzahl,
            Münztyp: g.ausgabe,
            Prägestätte: p.ort,
            Prägequalität: p.art,
            Erhaltung: p.erhaltung,
            'Prägeserie und Typangaben': g.details.join(' · '),
          })),
        ),
      ),
    );
  if (liste.offen.length)
    sheets.push(
      blatt(
        'Unbestimmt',
        liste.offen.map((c) => ({
          Anzahl: 1,
          'Noch nicht eindeutig bestimmt': c.beschreibung,
          Beobachtung: c.beobachtung?.trim(),
        })),
      ),
    );
  return datei(sheets);
}

export async function komplett(auswahl: Coin[], status: (text: string) => void) {
  status('Lade Aufnahmehistorie …');
  const daten = await readCatalog('/bestand');
  if (!record(daten) || !Array.isArray(daten.zusatzfotos) || !daten.zusatzfotos.every(istHistorie))
    throw new Error('Zusatzfotos konnten nicht zugeordnet werden. Bitte neu laden.');
  const bestand = new Map(daten.muenzen.map((c) => [c.id, c]));
  const stuecke = auswahl.map((c) => {
    const aktuell = bestand.get(c.id);
    if (!aktuell || aktuell.version !== c.version) throw new Error(conflict);
    return aktuell;
  });
  const muenzen: Zeile[] = [],
    werte: Zeile[] = [];
  for (const c of stuecke) {
    const t = daten.ausgaben[c.typ];
    const { info, preis, nominal } = bewertung(c, t);
    const serie = seriesInfo(t, c.typSicher);
    const gramm = seriesFor(t.katalog)?.grams;
    const album = c.album ? daten.alben[c.album] : undefined;
    muenzen.push({
      Nummer: c.id,
      Land: c.land,
      Nennwert: nominal.nennwert,
      Jahr: c.jahr,
      Jahrstatus: c.jahrStatus,
      Münztyp: t.name,
      'Typ sicher': c.typSicher ? 'ja' : 'nein',
      Prägeserie: t.praegeserie || serie.text,
      Prägezeitraum: t.katalog ? seriesYears(t.katalog) : null,
      Motiv: t.motiv,
      Material: t.material,
      Sollgewicht: t.masse || (gramm ? gramm.toLocaleString('de-AT') + ' g' : null),
      Durchmesser: t.durchmesser,
      Rand: t.rand,
      Prägestätte: c.praegestaette,
      Prägequalität: c.praegequalitaet,
      Erhaltung: c.erhaltung,
      Beobachtung: c.beobachtung,
      Einschätzung: c.einschaetzung,
      Prüfauftrag: c.pruefen,
      Begutachtung: c.ausgewaehlt ? 'ja' : 'nein',
      Frage: c.frage,
      Gegenansicht: c.paarung,
      Behälter: c.album ?? 'Lose',
      Name: album?.name,
      Art: album?.art,
      Bereich: c.bereich,
      Bereichsname: c.bereich ? daten.bereiche[c.bereich]?.name : null,
      Blatt: c.blatt,
      Reihe: c.reihe,
      Fach: c.fach,
      Lage: c.lage,
      Typkennung: c.typ,
      Typgrund: t.grund,
      'Nennwert laut Typ': t.wert,
      Numista: t.katalog,
      Typquelle: serie.links[0].url,
      Alternativquelle: serie.links[1]?.url,
      Erstaufnahme: c.erstSerie,
      'Offene Zusatzfotos': c.neueFotos,
      Fotoaufträge: c.fotoAuftraege?.join(', '),
      Version: c.version,
    });
    werte.push({
      Nummer: c.id,
      Münztyp: t.name,
      Jahr: c.jahr,
      'Von EUR': c.wertMin,
      'Bis EUR': c.wertMax,
      Wertquelle: c.wertQuelle,
      Wertstand: c.wertStand,
      'OeNB von EUR': c.oenbMin,
      'OeNB bis EUR': c.oenbMax,
      'Sammler von EUR': c.sammlerMin,
      'Sammler bis EUR': c.sammlerMax,
      'Material von EUR': c.materialMin,
      'Material bis EUR': c.materialMax,
      Vergleichsquelle: c.vergleichQuelle,
      Vergleichsstand: c.vergleichStand,
      Vergleichsserie: c.vergleichSerie,
      'Katalog ss EUR': preis,
      'Richtwerte laut Typ (Jahr / EUR)': Object.entries(t.vergleich ?? {})
        .map(([jahr, wert]) => jahr + ' / ' + wert)
        .join(' · '),
      Werthinweis: info?.hint,
      'Worauf achten': info?.detail,
      'OeNB je Stück': info?.bank,
      'Metallankauf (Beispiel oder Schwelle)': info?.metal,
      Metallquelle: info?.type.quote?.url,
      'Recherche vom': info && asOf,
    });
  }
  const aufnahmen = await bilder(stuecke, daten.fotos, daten.zusatzfotos, status);
  return datei([blatt('Münzen', muenzen), blatt('Werte', werte), blatt('Aufnahmen', aufnahmen, true)]);
}
