// SPDX-License-Identifier: AGPL-3.0-or-later
import { expect, test } from 'bun:test';
import { statistik } from '../public/statistik';
import type { Coin, CoinType, Collection } from '../public/export';

const probe: Coin = {
  id: 'M0001', version: 1, typ: 'A', typSicher: true, land: 'AT', jahr: 1960, jahrStatus: 'abgelesen',
  album: null, bereich: null, blatt: null, reihe: null, fach: null, lage: null, aufnahmen: [],
  fotoVorn: 'a', vorn: [5, 5, 10, 0], fotoHinten: 'b', hinten: [5, 5, 10, 0],
  praegestaette: '', praegequalitaet: 'offen', erhaltung: 'Offen', beobachtung: '', pruefen: '',
  einschaetzung: 'Offen', frage: '', ausgewaehlt: false, paarung: 'einzeln',
  wertMin: null, wertMax: null, wertQuelle: '', wertStand: '',
};
const typ: CoinType = {
  name: '5 Schilling', katalog: 741, vergleich: { 1960: '3,50' }, material: 'Silber',
  motiv: '', masse: '', durchmesser: '', rand: '', grund: '',
};

function beispiel(...stuecke: Partial<Coin>[]) {
  const daten: Collection = {
    muenzen: stuecke.map((c, i) => ({ ...probe, id: 'M' + (i + 1), ...c })),
    ausgaben: { A: typ, B: { ...typ, katalog: 742 }, C: { ...typ, name: 'Offen', katalog: null } },
    alben: {}, bereiche: {}, fotos: {},
  };
  return statistik(daten);
}

test('Jede Inventarnummer zählt pro Verteilung einmal, auch bei mehreren Aufnahmen und offenen Angaben', () => {
  const s = beispiel(
    { album: 'lose', aufnahmen: [{ ...probe, serie: 'Foto' }] },
    { jahrStatus: 'vermutet', land: '', typ: 'C' },
    { typ: 'B', jahr: 1978 },
  );
  for (const section of s.bestand) {
    expect(section.gruppen.flatMap((g) => g.coins.map((c) => c.id)).sort()).toEqual(['M1', 'M2', 'M3']);
  }
  expect(s.bestand[1].gruppen.map((g) => g.coins.length)).toEqual([2, 1]);
  expect(s.bestand[2].gruppen.map((g) => g.name)).toEqual(['1960er-Jahre', '1970er-Jahre', 'Jahrgang unsicher']);
  expect(s.bestand[3].gruppen.map((g) => g.coins.length)).toEqual([1, 2]);
});

test('Mehrfachstücke und Prägeserien trennen Vermutungen und widersprüchliche Datierungen', () => {
  const s = beispiel(
    {}, { praegestaette: 'Z' }, { jahrStatus: 'vermutet' }, { typSicher: false },
    { jahr: 1978 }, { jahr: 1978, typ: 'B' }, { jahr: null, jahrStatus: 'offen' },
  );
  expect(s.mehrfach).toHaveLength(1);
  expect(s.mehrfach[0].coins.map((c) => c.id)).toEqual(['M1', 'M2']);
  expect(s.unsicher.coins.map((c) => c.id)).toEqual(['M3', 'M4', 'M5', 'M7']);
  expect(s.serien[0].name).toBe('Zweiter Schilling');
  expect(s.serien[0].jahre.map((g) => [g.name, g.coins.length])).toEqual([
    ['1960', 2], ['1978', 1], ['Jahrgang unsicher', 3],
  ]);
  expect(s.serien[0].coins).toHaveLength(6);
  expect(s.ohneSerie.coins.map((c) => c.id)).toEqual(['M4']);
});

test('Nur belegte Einzelspannen fließen in die Summe ein. Der Katalog bleibt separat', () => {
  const beleg = { wertQuelle: 'Muster', wertStand: '2025-03-15' };
  const s = beispiel(
    { ...beleg, wertMin: 0.1, wertMax: 1.99 }, { ...beleg, wertMin: 0.2, wertMax: 3.2 },
    { ...beleg, wertMin: 0, wertMax: 0 }, {}, { wertMin: 50, wertMax: 100 },
    { jahrStatus: 'vermutet' },
  );
  expect(s.summe).toEqual([0.3, 5.19]);
  expect(s.bewertet.coins.map((c) => c.id)).toEqual(['M2', 'M1', 'M3']);
  expect(s.unbewertet.coins).toHaveLength(3);
  expect(s.katalog.coins).toHaveLength(5);
  expect(beispiel({}).summe).toBeNull();
  expect(beispiel().summe).toBeNull();
});

test('Die 40. Münze hat ein neues Detailfoto, aber kein vollständiges Hauptbildpaar', () => {
  const s = beispiel(...Array.from({ length: 39 }, () => ({})), {
    fotoHinten: null, hinten: null, neueFotos: 2, typSicher: false,
  });
  const ids = (key: string) => s.qualitaet.find((g) => g.key === key)?.coins.map((c) => c.id);
  expect(ids('bildpaar')).toHaveLength(39);
  expect(ids('bildpaar-fehlt')).toEqual(['M40']);
  expect(ids('typ-unsicher')).toEqual(['M40']);
  expect(ids('neue-fotos')).toEqual(['M40']);
});

import { summen, vergleichBetrag } from '../public/vergleich';

test('Preisvergleich zählt Nullwerte, trennt Quellen und lässt Lücken aus', () => {
  expect(summen([
    { ...probe, oenbMin: 1, oenbMax: 1, sammlerMin: 2, sammlerMax: 3 },
    { ...probe, materialMin: 0, materialMax: 0.002, sammlerMin: 1, sammlerMax: 2 },
    { ...probe, wertMin: 8, wertMax: 11 },
  ])).toEqual([
    { n: 1, min: 1, max: 1 },
    { n: 2, min: 3, max: 5 },
    { n: 1, min: 0, max: 0.002 },
  ]);
});

test('Euroanzeige behält vier Stellen und rundet erst bei der Ausgabe', () => {
  expect(vergleichBetrag(0, 0)).toBe('€\u00a00,0000');
  expect(vergleichBetrag(0.1, 21.12349)).toBe('€\u00a00,1000 – €\u00a021,1235');
  expect(vergleichBetrag(1, 1.00001)).toBe('€\u00a01,0000');
});
