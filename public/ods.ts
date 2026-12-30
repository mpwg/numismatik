// SPDX-License-Identifier: AGPL-3.0-or-later
import { generateWorkbook, type OdsCellOptions, type OdsWorksheetOptions } from '@office-open/ods';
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

function blatt(name: string, zeilen: Zeile[]): OdsWorksheetOptions {
  const keys = Array.from(new Set(zeilen.flatMap((z) => Object.keys(z))));
  const columns = keys.map((k, i) => {
    let breite = k.length;
    for (const z of zeilen) breite = Math.max(breite, String(z[k] ?? '').length);
    return { min: i + 1, max: i + 1, width: Math.max(90, Math.min(390, breite * 8 + 24)) };
  });
  return {
    name,
    columns,
    rows: [
      { height: 24, cells: keys.map((k) => zelle(k, true)) },
      ...zeilen.map((z) => ({ cells: keys.map((k) => zelle(z[k])) })),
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
