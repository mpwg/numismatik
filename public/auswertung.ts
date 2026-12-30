// SPDX-License-Identifier: AGPL-3.0-or-later
// Dieser Einstieg wird nur für die eingebettete Auswertung im Rust-Dienst gebündelt.
import {
  bewertung,
  csv,
  frage,
  standort,
  suchen,
  suchindex,
  titel,
  type Collection,
  type Coin,
} from './export.js';
import { asOf, seriesInfo, seriesFor, bankUrl, fxUrl, perPiece } from './werte.js';
import { tabellen } from './ods-daten.js';
import { merkmale } from './suche.js';

export function auswertung(text: string): string {
  const {
    daten,
    filter,
    format,
  }: {
    daten: Collection & { zusatzfotos: import('./fotodaten.js').Historie[] };
    filter: Record<string, string>;
    format: 'ods' | 'liste' | 'csv' | 'bericht' | 'bewertung' | 'serien' | 'werte';
  } = JSON.parse(text);
  if (format === 'ods') return JSON.stringify(tabellen(daten));
  function details(c: Coin) {
    const t = daten.ausgaben[c.typ];
    return {
      id: c.id,
      titel: titel(c, t),
      serie: seriesInfo(t, c.typSicher),
      merkmale: merkmale(c, t),
      stand: asOf,
    };
  }
  if (format === 'werte') {
    const ausgaben = Object.entries(daten.ausgaben).map(([typ, t]) => ({
      typ,
      serie: seriesInfo(t),
      vergleich: seriesFor(t.katalog) ?? null,
    }));
    return JSON.stringify({ stand: asOf, bankUrl, fxUrl, ausgaben });
  }
  if (format === 'serien') {
    const id = (c: Coin) => c.id;
    const serien = suchindex(daten)
      .serien(filter.q || '')
      .map((g) => ({ serie: g.serie, sicher: g.sicher.map(id), moeglich: g.moeglich.map(id) }));
    return JSON.stringify({ serien });
  }
  if (format === 'bewertung') {
    const c = daten.muenzen[0];
    const t = daten.ausgaben[c.typ];
    const { info, preis } = bewertung(c, t);
    return JSON.stringify({
      ...details(c),
      bewertung: info,
      angebot:
        filter.kilopreis && info?.bank ? perPiece(info.type.grams, Number(filter.kilopreis)) : null,
      katalogpreis: preis,
      wertMin: c.wertMin,
      wertMax: c.wertMax,
      quelle: c.wertQuelle,
      wertStand: c.wertStand,
    });
  }
  const { sicher, moeglich } = suchen(daten, filter);
  const mitOrt = filter.standort === '1';
  if (format === 'csv') return csv(daten, sicher, filter.begutachtung === '1', mitOrt);
  if (format === 'bericht') {
    return JSON.stringify({
      stuecke: sicher.map((c) => ({
        ...details(c),
        jahr: c.jahr,
        jahrStatus: c.jahrStatus,
        land: c.land,
        frage: frage(c),
        erhaltung: c.erhaltung,
        beobachtung: c.beobachtung,
        paarung: c.paarung,
        standort: mitOrt ? standort(c) : undefined,
        fotoVorn: c.fotoVorn,
        vorn: c.vorn,
        fotoHinten: c.fotoHinten,
        hinten: c.hinten,
      })),
    });
  }
  const seite = Number(filter.seite || 1);
  const start = (seite - 1) * 32;
  return JSON.stringify({
    seite,
    gesamt: sicher.length,
    unsicher: moeglich.length,
    sicher: sicher.slice(start, start + 32),
    moeglich: moeglich.slice(start, start + 32),
  });
}
