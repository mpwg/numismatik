// SPDX-License-Identifier: AGPL-3.0-or-later
import { expect, test } from 'bun:test';
import { albumIndex, blattplan, blattfotos } from '../public/alben';
import type { Coin, Collection, Photo } from '../public/export';

const stueck = (id: string, reihe: number | null, fach: number | null, lage = 'einzeln'): Coin => ({
  id, reihe, fach, lage: reihe == null ? null : lage, version: 1, typ: 'A', typSicher: true,
  album: 'Album', bereich: 'B4', blatt: 4, land: 'AT', jahr: 1966, jahrStatus: 'abgelesen',
  fotoVorn: 'a', vorn: [5, 5, 10, 0], fotoHinten: null, hinten: null, aufnahmen: [],
  praegestaette: '', praegequalitaet: 'offen', erhaltung: 'Offen', beobachtung: '', pruefen: '',
  einschaetzung: 'Offen', frage: '', ausgewaehlt: false, paarung: 'einzeln',
  wertMin: null, wertMax: null, wertQuelle: '', wertStand: '',
});
const blatt = (nr: number) => ({ id: 'B' + nr, blatt: nr, album: 'Album', name: 'Blatt ' + nr, version: 1 });
const foto = (id: string, nr: number, seite: Photo['seite']): Photo => ({
  id, seite, album: 'Album', blatt: nr, serie: 'Serie' + nr, breite: 50, hoehe: 50, url: '', vorschau: '',
});

test('Fächer nach Reihen, offene Lage und zwei Stücke im dritten Fach', () => {
  const plan = blattplan([
    stueck('M1', 2, 3, 'unten'), stueck('M2', 2, 1), stueck('M3', 2, 3, 'oben'),
    stueck('M4', 1, 2), stueck('M5', null, null),
  ]);
  expect(plan.ohneFach.map((c) => c.id)).toEqual(['M5']);
  expect(plan.belegt).toBe(3);
  expect(plan.reihen.map((r) => r.nr)).toEqual([1, 2]);
  expect(plan.reihen[0].faecher).toHaveLength(1);
  expect(plan.reihen[0].start).toBe(2);
  expect(plan.reihen[1].faecher.map((f) => [f.nr, f.coins.map((c) => c.id)])).toEqual([
    [1, ['M2']], [2, []], [3, ['M3', 'M1']],
  ]);
});

test('Große Nummernsprünge belegen nur den Platz für die bekannte Belegung und die Lücke', () => {
  const plan = blattplan([stueck('M1', 1, 1), stueck('M2', 99999, 99999), stueck('M3', 99999, 2)]);
  expect(plan.reihen).toHaveLength(2);
  expect(plan.reihen[1].faecher).toHaveLength(3);
  expect(plan.reihen[1].faecher[1]).toEqual({ nr: 3, bis: 99998, coins: [] });
  expect(plan.spalten).toBeLessThanOrEqual(8);
  expect(blattplan([]).reihen).toEqual([]);
});

test('Die aktuelle Blattkennung bestimmt die Zuordnung unabhängig von früheren Fotos', () => {
  const a = stueck('M1', 2, 3);
  a.aufnahmen.push({ ...a, blatt: 2, serie: 'Früher' });
  const data: Collection = {
    muenzen: [a, { ...stueck('M2', null, null), bereich: null, blatt: null }],
    alben: {}, bereiche: { B4: blatt(4), B2: blatt(2), B10: blatt(10) }, ausgaben: {}, fotos: {},
  };
  const index = albumIndex(data);
  expect(index.blaetter.get('Album')?.map((b) => b.blatt)).toEqual([2, 4, 10]);
  expect(index.jeBlatt.get('B2')).toBeUndefined();
  expect(index.jeBlatt.get('B4')).toEqual([a]);
  expect(index.jeAlbum.get('Album')).toHaveLength(2);
});

test('Detailfotos und Aufnahmen anderer Blätter sind keine Originalbilder des aktuellen Blatts', () => {
  const table = { a: foto('a', 2, 'vorn'), b: foto('b', 4, 'detail'), c: foto('c', 4, 'vorn') };
  expect(blattfotos(blatt(4), table).map((p) => p.id)).toEqual(['c']);
  expect(blattfotos(blatt(10), table)).toEqual([]);
});
