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
  expect(liste({ jahr: 1964 }, {}, { typ: 'C' }, { typ: 'D' }, { land: 'AT-Test' }).gruppen).toEqual([
    { land: 'AT-Test', material: 'Silber', zeilen: ['1x 10S, 1963'] },
    { land: 'Österreich', material: 'Gold', zeilen: ['1x 10S, 1963'] },
    { land: 'Österreich', material: 'Silber', zeilen: ['1x 5S, 1963', '1x 10S, 1963', '1x 10S, 1964'] },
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
  const lines = gruppen[0].zeilen;
  expect(lines).toHaveLength(4);
  expect(lines).toContain('2x 10S, 1963 – Adler');
  expect(lines.some((line) => line.includes('Wien'))).toBe(true);
  expect(lines.some((line) => line.includes('Polierte Platte'))).toBe(true);
  expect(lines.some((line) => line.includes('Baum'))).toBe(true);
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
  const zeilen = result.gruppen[0].zeilen;
  expect(new Set(zeilen).size).toBe(2);
  expect(zeilen.join(' ')).toContain('Ausgabe B');
});

test('Leere Katalogangaben erzeugen keine Platzhalter oder erfundenen Maße', () => {
  const typ = { ...silber, material: '–', masse: '–', durchmesser: '–', rand: '–' };
  const result = haendlerliste([coin], new Map([['A', typ]]));
  expect(result.offen[0].beschreibung).not.toContain('–');
  expect(result.offen[0].beschreibung).not.toContain('Katalogangaben');
});
