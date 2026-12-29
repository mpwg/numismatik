// SPDX-License-Identifier: AGPL-3.0-or-later
import { expect, test } from 'bun:test';
import {
  type KnownCoin, type Piece, changeType, coinText, identify, kindOf, legacyTarget,
  locationText, pieceText, queuePage, verifyPhotos
} from '../public/aufnahme/zuordnung';

const coin: KnownCoin = {
  id: 'M0001', version: 3, typ: 'T', jahr: 1950, jahrStatus: 'vermutet', album: 'A', bereich: 'B7',
};
const photo = {reihe: 2, fach: 3, lage: 'oben', vorn: [10, 10, 8, 0], hinten: [20, 10, 8, 0]};

test('Nur eine Erstaufnahme darf eine alte Vorlage ohne Fotosatz einlesen', () => {
  const set = {vorn:'A', hinten:'B', modus:'wenden'} as const;
  expect(() => verifyPhotos(set, undefined, false)).not.toThrow();
  expect(() => verifyPhotos(set, {...set}, true)).not.toThrow();
  for (const other of [undefined, null, {...set, vorn:'C'}, {...set, hinten:null}, {...set, modus:'umblättern'}]) {
    expect(() => verifyPhotos(set, other, true)).toThrow('Fotosatz');
  }
  expect(() => verifyPhotos(set, {...set, hinten:'C'}, false)).toThrow('Fotosatz');
});

test('Bei einer neuen Typkennung muss die Bestimmung erneut bestätigt werden', () => {
  const piece: Piece = {typ:'A', typSicher:true};
  changeType(piece, 'A');
  expect(piece.typSicher).toBe(true);
  changeType(piece, 'B');
  expect(piece.typSicher).toBe(false);
  piece.typSicher = true;
  changeType(piece, '');
  expect(piece.typSicher).toBe(false);
  expect(piece.typ).toBeUndefined();
});

test('Alte Einstiege behalten Suchparameter und führen zum passenden Ziel', () => {
  for (const path of ['/aufnahme', '/aufnahme/', '/aufnahme/index.html']) {
    const url = new URL(path + '?seite=2&q=a%20b', 'https://example.test');
    expect(legacyTarget(url)).toBe('/aufnahmen/neu?seite=2&q=a%20b');
    url.hash = 'eingang';
    expect(legacyTarget(url)).toBe('/aufnahmen?seite=2&q=a%20b');
  }
  expect(legacyTarget(new URL('https://example.test/aufnahmen/fehlt'))).toBeUndefined();
});

test('Blättern im Eingang erhält Suchparameter und behandelt leere oder verkürzte Listen', () => {
  const page = new URL('https://example.test/aufnahmen?q=test&seite=2');
  expect(queuePage(page, 17)).toEqual({
    current: 2, last: 3, offset: 8, previous: '/aufnahmen?q=test', next: '/aufnahmen?q=test&seite=3',
  });
  expect(queuePage(page, 8).offset).toBe(0);
  expect(queuePage(page, 0).next).toBeNull();
  page.searchParams.set('seite', '-7');
  expect(queuePage(page, 32).current).toBe(1);
});

test('Drei vorhandene Stücke erhalten ihre Fotos, nur zwei neue bleiben ohne Inventarnummer', () => {
  const input = {...photo, typ: 'T', ort: {album: 'A'}, jahr: 1950, jahrStatus: 'offen'};
  const pieces = ['M0001', 'M0002', 'M0003'].map(id => identify(input, 'bestand', {...coin, id}));
  pieces.push(identify({...photo, bestand: null}, 'neu'), identify({...photo, bestand: null}, 'neu'));
  expect(pieces.map(kindOf)).toEqual(['bestand', 'bestand', 'bestand', 'neu', 'neu']);
  expect(pieces[0]).toEqual({...photo, bestand: 'M0001', version: 3});
  expect(pieces[3]).toEqual(photo);
  expect(input.ort).toEqual({album: 'A'});
});

test('Eine offene Zuordnung wird nie versehentlich als neues Stück übernommen', () => {
  const draft = identify(photo, 'bestand');
  expect(kindOf(draft)).toBe('offen');
  expect(JSON.parse(JSON.stringify(draft)).bestand).toBeNull();
  expect(kindOf(identify({...photo, bestand: 'M0001'}, 'offen'))).toBe('offen');
  expect(kindOf({typ: 'T'})).toBe('neu');
});

test('Bildlage, aktueller Ort, loses Ziel und unsicheres Jahr bleiben getrennt', () => {
  const draft: Piece = {...photo, bestand: coin.id, ort: null};
  expect(pieceText(draft, 0)).toBe('1 · M0001 · Reihe 2 · Fach 3 · oben');
  expect(coinText(coin)).toBe('M0001 · T · 1950 ? · A · Bereich B7');
  expect(locationText(draft.ort ?? null)).toBe('Lose');
  expect(locationText({album: 'D'})).toBe('D');
  expect(locationText({bereich: 'B7', reihe: 1, fach: 4})).toBe('Bereich B7 · Reihe 1 · Fach 4');
});
