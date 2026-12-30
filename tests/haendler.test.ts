// SPDX-License-Identifier: AGPL-3.0-or-later
import { expect, test } from 'bun:test';
import { haendlerliste } from '../public/haendler';
import type { Coin, CoinType } from '../public/export';

const coin = {
  land: 'Österreich',
  typ: 'A',
  typSicher: true,
  jahr: 1963,
  jahrStatus: 'abgelesen',
  praegestaette: '',
  praegequalitaet: 'offen',
  erhaltung: 'Nicht beurteilbar',
  beobachtung: '',
  album: 'privat',
  pruefen: 'privat',
  frage: 'privat',
  wertQuelle: 'privat',
} as Coin;
const silber = { name: '10 Schilling', material: 'Silber', motiv: 'Adler' } as CoinType;
const typen = new Map([
  ['A', silber],
  ['B', { ...silber, name: '10 Schilling Sonderausgabe', motiv: 'Baum' }],
  ['C', { ...silber, name: '5 Schilling' }],
  ['D', { ...silber, material: 'Gold' }],
]);

function liste(...items: Partial<Coin>[]) {
  return haendlerliste(
    items.map((item, i) => ({ ...coin, id: 'privat' + i, ...item })),
    typen,
  );
}

test('Land, Material, Nennwert und Jahr ordnen die Gruppen unabhängig von der Archivsortierung', () => {
  const { gruppen } = liste({ jahr: 1964 }, {}, { typ: 'C' }, { typ: 'D' }, { land: 'AT-Test' });
  expect(gruppen.map((g) => g.titel)).toEqual([
    'AT-Test · Silber · 10 Schilling',
    'Österreich · Gold · 10 Schilling',
    'Österreich · Silber · 5 Schilling',
    'Österreich · Silber · 10 Schilling',
  ]);
  expect(gruppen.flatMap((g) => g.zeilen)).toEqual([
    '1x 10S, 1963',
    '1x 10S, 1963',
    '1x 5S, 1963',
    '1x 10S, 1963',
    '1x 10S, 1964',
  ]);
});

test('Nur gleichartige Stücke zusammenzählen, unabhängig vom Erhaltungsgrad', () => {
  const { gruppen } = liste(
    {},
    { erhaltung: 'Sehr schön' },
    { praegestaette: 'Wien' },
    { praegequalitaet: 'Polierte Platte' },
    { typ: 'B' },
  );
  const lines = gruppen.flatMap((g) => g.zeilen);
  expect(lines).toHaveLength(4);
  expect(lines).toContain('2x 10S, 1963 – 1x Sehr schön');
  expect(gruppen[0].details).toContain('Motiv Adler');
  expect(lines.some((line) => line.includes('Wien'))).toBe(true);
  expect(lines.some((line) => line.includes('Polierte Platte'))).toBe(true);
  expect(gruppen[1].details).toContain('Motiv Baum');
});

test('Unsichere Angaben nicht als gesicherte Stücke oder Jahrgänge ausweisen', () => {
  const typenOffen = new Map([
    ['A', { ...silber, material: 'Silber oder Kupfernickel' }],
    ['B', { ...silber, katalog: 743 }],
  ]);
  const result = haendlerliste(
    [coin, { ...coin, typ: 'B', jahr: 1800 }, { ...coin, typ: 'B', jahrStatus: 'vermutet' }],
    typenOffen,
  );
  expect(result.gruppen).toEqual([]);
  expect(result.offen).toHaveLength(3);
  expect(result.offen[1].beschreibung).toContain('1800');
  expect(result.offen[1].beschreibung).toContain('widersprüchlich');
  expect(result.offen[2].beschreibung).toContain('vermutlich 1963');
});

test('Unbestimmte Münzen behalten die sichtbaren Merkmale, keine Archivdaten', () => {
  const original = {
    ...coin,
    typSicher: false,
    praegestaette: 'Wien',
    praegequalitaet: 'Normalprägung',
    erhaltung: 'Sehr schön',
    beobachtung: 'Kratzer',
  };
  const result = haendlerliste(
    [original],
    new Map([['A', { ...silber, masse: '7 g', durchmesser: '20 mm', rand: 'geriffelt', grund: 'privat' }]]),
  );
  expect(JSON.stringify(result)).not.toContain('privat');
  for (const part of [
    'Österreich',
    '10 Schilling',
    'Adler',
    'Silber',
    '1963',
    'Wien',
    'Normalprägung',
    'Sehr schön',
    'Katalog',
    '7 g',
    '20 mm',
    'geriffelt',
    'vermutet',
  ]) {
    expect(result.offen[0].beschreibung).toContain(part);
  }
  result.offen[0].beobachtung = '';
  expect(original.beobachtung).toBe('Kratzer');
});

test('Auch Ausgaben mit demselben Motiv bleiben unterscheidbar', () => {
  const result = haendlerliste(
    [coin, { ...coin, typ: 'B' }],
    new Map([
      ['A', { ...silber, name: '10 Schilling Ausgabe A' }],
      ['B', { ...silber, name: '10 Schilling Ausgabe B' }],
    ]),
  );
  expect(result.gruppen.map((g) => g.titel)).toEqual([
    'Österreich · Silber · 10 Schilling Ausgabe A',
    'Österreich · Silber · 10 Schilling Ausgabe B',
  ]);
  expect(result.gruppen.flatMap((g) => g.zeilen)).toEqual(['1x 10S, 1963', '1x 10S, 1963']);
});

test('Leere Katalogangaben erzeugen keine Platzhalter oder erfundenen Maße', () => {
  const typ = { ...silber, material: '–', masse: '–', durchmesser: '–', rand: '–' };
  const result = haendlerliste([coin], new Map([['A', typ]]));
  expect(result.offen[0].beschreibung).not.toContain('–');
  expect(result.offen[0].beschreibung).not.toContain('Katalogangaben');
});

test('Prägeserie und Typdaten stehen einmal pro Ausgabe für alle Jahrgänge', () => {
  const typ = { ...silber, katalog: 1941, durchmesser: '27 mm', rand: 'geriffelt', grund: 'privat' };
  const result = haendlerliste(
    [
      { ...coin, jahr: 1964, erhaltung: 'Sehr schön' },
      { ...coin, jahr: 1964, erhaltung: 'Vorzüglich' },
      { ...coin, jahr: 1965 },
    ],
    new Map([['A', typ]]),
  );
  const ausgabe = JSON.stringify(result.gruppen);
  for (const wert of [
    'Prägeserie',
    'Zweiter Schilling',
    '1957–1973',
    'Numista #1941',
    'Adler',
    '7,5 g',
    '27 mm',
    'geriffelt',
    '2x 10S, 1964',
    '1x Sehr schön',
    '1x Vorzüglich',
  ]) {
    expect(ausgabe).toContain(wert);
  }
  expect(ausgabe.match(/Zweiter Schilling/g)).toHaveLength(1);
  expect(ausgabe).not.toContain('privat');
});

test('Vermutete Zuordnung und Vergleichstypen nicht als sichere Prägeserie ausgeben', () => {
  const t = new Map([
    ['A', { ...silber, katalog: 1941 }],
    ['B', { ...silber, motiv: 'Goldhaube', material: 'offen' }],
  ]);
  const result = haendlerliste(
    [
      { ...coin, typSicher: false },
      { ...coin, typ: 'B' },
    ],
    t,
  );
  for (const c of result.offen) {
    expect(c.beschreibung).toContain('Mögliche Prägeserie');
    expect(c.beschreibung).toContain('Zweiter Schilling');
  }
  expect(result.offen[1].beschreibung).not.toContain('Numista');
});

test('Eigener Serienname bleibt neben dem bekannten Prägezeitraum erhalten', () => {
  const typ = { ...silber, katalog: 1941, praegeserie: 'Eigene Serie' };
  const result = haendlerliste([{ ...coin, jahr: 1964 }], new Map([['A', typ]]));
  const text = result.gruppen[0].details.join(' ');
  expect(text).toContain('Eigene Serie');
  expect(text).toContain('1957–1973');
  expect(text).not.toContain('Zweiter Schilling');
});
