// SPDX-License-Identifier: AGPL-3.0-or-later
import { expect, test } from 'bun:test';
import { address, destination, paths } from '../public/navigation';
import { csv, standort, suchen, type Coin, type Collection } from '../public/export';

const ziel = (pfad: string) => destination(new URL(pfad, 'https://archiv.example'));

test('Hauptansichten und alte Einstiege haben eindeutige Ziele', () => {
  for (const [view, path] of Object.entries(paths)) expect(ziel(path)?.view).toBe(view);
  for (const path of ['/', '/index.html']) expect(ziel(path + '?q=Probe')?.params.get('q')).toBe('Probe');
  for (const path of ['/fehlt', '/muenzen/M0042/edit', '/checklisten/%', '/muenzen/M%2F0042'])
    expect(ziel(path)).toBeNull();
});

test('Nur Trefferlisten enthalten Suchparameter und Seitenzahlen', () => {
  const params = { q: 'Schilling', jahrstatus: 'abgelesen', sortierung: 'jahr', typ: '' };
  const path = address('all', params, 1);
  expect(path).toBe('/fotos?q=Schilling&jahrstatus=abgelesen&sortierung=jahr&seite=2');
  expect(ziel(path)?.page).toBe(1);
  expect(ziel(path)?.params.get('q')).toBe(params.q);
  expect(address('coins', params, 1, 'M0042')).toBe('/muenzen/M0042');
  expect(ziel('/muenzen/M0042')?.id).toBe('M0042');
  expect(address('coins', { q: '', sortierung: '' })).toBe('/muenzen');
  expect(ziel('/fotos?seite=-1')?.page).toBe(0);
  expect(ziel('/fotos?seite=1.5')?.page).toBe(0);
});

test('Namen, Filter und Kennungen mit Sonderzeichen bleiben getrennt', () => {
  const suchtext = 'Ähre + Öl & Zink? #1';
  const params = { q: suchtext, aufbewahrung: 'lose', hinweis: 'zuerst', wert: '1' };
  const url = ziel(address('compare', params))!;
  expect(Object.fromEntries(url.params)).toEqual(params);
  const liste = ziel(address('lists', { offen: '1' }, 0, 'L4'))!;
  expect(liste.id).toBe('L4');
  expect(liste.params.get('offen')).toBe('1');
  expect(ziel(address('pages', { serie: 'S+23' }))?.params.get('serie')).toBe('S+23');
});

const foto: Coin['aufnahmen'][number] = {
  album: 'A',
  blatt: 3,
  reihe: 1,
  fach: 7,
  lage: 'einzeln',
  serie: 'S1',
  fotoVorn: 'F1',
  fotoHinten: null,
  vorn: [10, 10, 5, 0],
  hinten: null,
};
const stueck: Coin = {
  ...foto,
  aufnahmen: [foto],
  bereich: 'B7',
  id: 'M0001',
  version: 1,
  typ: 'T',
  typSicher: true,
  paarung: 'sicher',
  land: 'AT',
  jahr: 1960,
  jahrStatus: 'abgelesen',
  erhaltung: 'gut',
  beobachtung: '',
  pruefen: '',
  praegequalitaet: 'offen',
  einschaetzung: 'Interessant',
  praegestaette: '',
  frage: '=1+2',
  ausgewaehlt: true,
  wertMin: null,
  wertMax: null,
  wertQuelle: '',
  wertStand: '',
};
const dose: Coin = {
  ...stueck,
  id: 'M0002',
  jahr: 1959,
  album: 'D',
  blatt: null,
  reihe: null,
  fach: null,
  lage: null,
  bereich: null,
  ausgewaehlt: false,
};
const lose: Coin = { ...dose, id: 'M0003', album: null, jahr: null, jahrStatus: 'offen' };
const daten: Collection = {
  muenzen: [stueck, lose, dose],
  ausgaben: {
    T: {
      name: '5 Schilling',
      katalog: 741,
      vergleich: {},
      material: 'Silber',
      masse: '',
      durchmesser: '',
      rand: '',
      grund: '',
      motiv: '',
    },
  },
  fotos: {},
  alben: {},
  bereiche: { B7: { id: 'B7', name: 'Einlage', album: 'A', blatt: 3, version: 1 } },
};

test('Suche trennt heutigen Platz, historische Aufnahme und unsichere Jahrgänge', () => {
  expect(suchen(daten, { bereich: 'B7' }).sicher).toEqual([stueck]);
  expect(suchen(daten, { q: 'Fach 07' }).sicher).toEqual([stueck]);
  expect(suchen(daten, { q: 'Einlage' }).sicher).toEqual([stueck]);
  expect(suchen(daten, { aufbewahrung: 'lose' }).sicher).toEqual([lose]);
  expect(suchen(daten, { aufbewahrung: 'D' }).sicher).toEqual([dose]);
  expect(suchen(daten, { aufbewahrung: 'entfernt' }).sicher).toEqual([]);
  expect(suchen(daten, { q: '5S 1960' })).toEqual({ sicher: [stueck], moeglich: [lose] });
  expect(suchen(daten, { q: 'Schilling', jahrstatus: 'abgelesen', sortierung: 'jahr' }).sicher).toEqual([
    dose,
    stueck,
  ]);
  expect(suchen(daten, { begutachtung: '1' }).sicher).toEqual([stueck]);
});

test('CSV beschreibt aktuelle Orte und Fotoherkunft getrennt und schützt die Begutachtung', () => {
  expect(standort(lose)).toBe('Lose');
  expect(standort(dose)).toBe('D');
  expect(standort(stueck)).toBe('A · Blatt 3 · Reihe 1 · Fach 7');
  const katalog = csv(daten, [lose], false, false);
  expect(katalog).toContain('"M0003";"Lose"');
  expect(katalog).toContain('"S1";"A · Blatt 3 · Reihe 1 · Fach 7"');
  expect(katalog).toContain('"\'=1+2"');
  const privat = csv(daten, [stueck], true, false);
  expect(privat).not.toContain('Blatt 3');
  expect(privat).not.toContain('Wert');
  expect(csv(daten, [stueck], true, true)).toContain('Blatt 3');
});

test('Ein Behälter mit der Kennung lose bleibt von losen Münzen unterscheidbar', () => {
  const box = { ...dose, album: 'lose' };
  const bestand = { ...daten, muenzen: [lose, box] };
  expect(suchen(bestand, { aufbewahrung: 'lose' }).sicher).toEqual([lose]);
  expect(suchen(bestand, { aufbewahrung: ':lose' }).sicher).toEqual([box]);
});
