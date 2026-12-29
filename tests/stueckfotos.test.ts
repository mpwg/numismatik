// SPDX-License-Identifier: AGPL-3.0-or-later
import { expect, test } from 'bun:test';
import type { Coin } from '../public/export';
import { fotoVergleich, istHistorie, prueftext, zusammenstellen } from '../public/stueckfotos';

const paar = {
  id: 'TEST-V', art: 'paar' as const, bilder: ['TEST-V', 'TEST-H'],
  erstellt: '2025-01-01 14:30:00', auftraege: ['Jahrgang', 'Erhaltung'], offen: true,
};
const historie = { id: 'M0001', version: 3, fotos: [paar] };
const vorn = new File(['A'], 'a.png', { type: 'image/png' });
const hinten = new File(['B'], 'b.heic', { type: 'image/heic' });

test('Fotoabgleich zeigt Änderungen nur bei einer neueren Fassung desselben Stücks', () => {
  const alt: Coin = {
    id: 'M0001', version: 3, typ: 'TEST', typSicher: true, land: 'AT', jahr: null, jahrStatus: 'offen',
    album: null, bereich: null, blatt: null, reihe: null, fach: null, lage: null, aufnahmen: [],
    fotoVorn: 'a', vorn: [5, 5, 10, 0], fotoHinten: null, hinten: null, paarung: 'einzeln',
    praegestaette: '', praegequalitaet: '', erhaltung: '', beobachtung: '', pruefen: '',
    einschaetzung: 'Offen', frage: '', ausgewaehlt: false,
    wertMin: null, wertMax: null, wertQuelle: '', wertStand: '',
  };
  expect(fotoVergleich(alt, alt)).toBeUndefined();
  expect(() => fotoVergleich(alt, { ...alt, version: 2 })).toThrow();
  expect(() => fotoVergleich(alt, { ...alt, id: 'M0002', version: 4 })).toThrow();
  expect(fotoVergleich(alt, { ...alt, version: 4 })).toEqual([]);
  expect(fotoVergleich(alt, {
    ...alt, version: 5, album: 'TEST', blatt: 2, beobachtung: 'Lesbar', ausgewaehlt: true,
  })).toEqual([
    { name: 'Standort', bisher: 'Lose', aktuell: 'TEST · Blatt 2' },
    { name: 'Beobachtung', bisher: '–', aktuell: 'Lesbar' },
    { name: 'Zur Begutachtung', bisher: 'Nein', aktuell: 'Ja' },
  ]);
});

test('Fotohistorie akzeptiert nur zugeordnete Bilder und bekannte, eindeutige Prüfaufträge', () => {
  expect(istHistorie(historie)).toBe(true);
  expect(istHistorie({ ...historie, fotos: [{ ...paar, art: 'rand', bilder: [paar.id], offen: false }] })).toBe(true);
  expect(istHistorie({ ...historie, fotos: [paar, paar] })).toBe(false);
  expect(istHistorie({ ...historie, version: 0 })).toBe(false);
  for (const falsch of [
    { art: 'vorn' }, { art: 'toString' }, { offen: 1 }, { id: 'FREMD' }, { bilder: [paar.id] },
    { bilder: [paar.id, paar.id] }, { auftraege: ['Unbekannt'] }, { auftraege: ['Jahrgang', 'Jahrgang'] },
  ]) expect(istHistorie({ ...historie, fotos: [{ ...paar, ...falsch }] })).toBe(false);
});

test('Einzelnes Rückseitenfoto überträgt nur die gewählte Seite und benötigt keinen Prüfauftrag', () => {
  const daten = zusammenstellen(3, 'hinten', new Map([['hinten', hinten], ['vorn', vorn]]), []);
  expect([...daten.keys()]).toEqual(['version', 'auftraege', 'hinten']);
  expect(daten.get('version')).toBe('3');
  expect(daten.get('auftraege')).toBe('[]');
  expect((daten.get('hinten') as File).name).toBe('b.heic');
});

test('Vollständiges Bildpaar ordnet beide Seiten stabil demselben Prüfauftrag zu', () => {
  const daten = zusammenstellen(2, 'paar', new Map([['hinten', hinten], ['vorn', vorn]]), paar.auftraege);
  expect([...daten.keys()]).toEqual(['version', 'auftraege', 'vorn', 'hinten']);
  expect(daten.get('auftraege')).toBe(JSON.stringify(paar.auftraege));
  expect((daten.get('vorn') as File).name).toBe('a.png');
  expect((daten.get('hinten') as File).name).toBe('b.heic');
});

test('Unvollständige Paare, leere oder ungeeignete Dateien werden vor dem Senden beanstandet', () => {
  expect(() => zusammenstellen(1, 'paar', new Map([['vorn', vorn]]), [])).toThrow('Rückseite');
  expect(() => zusammenstellen(1, 'detail', new Map([['detail', new File([], 'a.png')]]), [])).toThrow('Detail');
  const pdf = new File(['kein Bild'], 'x.pdf', { type: 'application/pdf' });
  expect(() => zusammenstellen(1, 'rand', new Map([['rand', pdf]]), [])).toThrow('JPEG');
});

test('Nur der Codex-Auftrag enthält Archivkennungen und verlangt Freigabe im Chat', () => {
  const intern = prueftext(historie.id, paar, true);
  const extern = prueftext(historie.id, paar, false);
  for (const id of [historie.id, ...paar.bilder]) {
    expect(intern).toContain(id);
    expect(extern).not.toContain(id);
  }
  expect(intern).toContain('ausdrücklich freigebe');
  expect(extern).toContain('Jahrgang, Erhaltung');
  expect(prueftext(historie.id, { ...paar, auftraege: [] }, false)).toContain('erkennbare Merkmale');
});
