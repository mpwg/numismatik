// SPDX-License-Identifier: AGPL-3.0-or-later
// Dieser Einstieg wird nur für die eingebettete Auswertung im Rust-Dienst gebündelt.
import { csv, frage, katalogpreis, standort, suchen, titel, type Collection, type Coin } from './export.js';
import { asOf, assess, seriesInfo } from './werte.js';
import { merkmale } from './suche.js';

export function auswertung(text: string): string {
  const {
    daten,
    filter,
    format,
  }: {
    daten: Collection;
    filter: Record<string, string>;
    format: 'liste' | 'csv' | 'bericht' | 'bewertung';
  } = JSON.parse(text);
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
  if (format === 'bewertung') {
    const c = daten.muenzen[0];
    const t = daten.ausgaben[c.typ];
    return JSON.stringify({
      ...details(c),
      bewertung: assess(c, t?.katalog),
      katalogpreis: katalogpreis(c, t),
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
