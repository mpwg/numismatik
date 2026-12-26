// SPDX-License-Identifier: AGPL-3.0-or-later
import { expect, test } from 'bun:test';
import { merkmale, treffer, zerlegen } from '../public/suche';

const stueck = { typ: 'A', typSicher: true, land: 'Österreich', jahr: 1960, jahrStatus: 'abgelesen' };
const silber = { katalog: 741, name: '5 Schilling (Silber)' };

test('Schilling als Zahl mit Kürzel oder ausgeschrieben, einzeln und mit Freitext', () => {
  for (const q of ['10S', '10 s', '10 Schilling', '10 SCHILLING', '10 ATS']) {
    expect(zerlegen(q)).toEqual({ filter: { nennwert: '10 Schilling' }, rest: '' });
  }
  expect(zerlegen('Adler 5S, 1960 Fach 07')).toEqual({
    filter: { nennwert: '5 Schilling', jahr: 1960 },
    rest: 'Adler Fach 07',
  });
  expect(zerlegen('1960  5 Schilling')).toEqual(zerlegen('5s 1960'));
  expect(zerlegen('1960')).toEqual({ filter: { jahr: 1960 }, rest: '' });
});

test('Nummern, Positionen, Teilwörter und Brüche bleiben Freitext', () => {
  for (const q of [
    'Fach 10',
    'Blatt 1960',
    'Numista 1941',
    '#1941',
    'A-1960',
    '001960',
    '10 Silber',
    '10Stück',
    'A10S',
    '10S1',
    '1/5 Schilling',
    '0,5S',
  ]) {
    expect(zerlegen(q)).toEqual({ filter: {}, rest: q });
  }
});

test('Nominal hat eine Einheit und wird weder aus Notizen noch aus bloßen Zahlen gebildet', () => {
  const filter = zerlegen('10 S').filter;
  const c = { ...stueck, beobachtung: '10 Schilling', typ: '10S' };
  for (const name of ['10 Groschen', '10 Heller', '10 Kronen', '10 Reichspfennig', '100 Schilling']) {
    const m = merkmale(c, { name, wert: Number.parseInt(name, 10) });
    expect(treffer(m, filter)).toBe('nein');
    expect(treffer(m, zerlegen(name).filter)).toBe('sicher');
    expect(m.nennwert).toBeTruthy();
  }
  for (const name of ['Muster', 'Erinnerung an 10 Schilling', '10 unbekannt']) {
    expect(merkmale(c, { name, wert: 10, motiv: '10 Schilling' }).nennwert).toBe('');
  }
  expect(merkmale(c, undefined).nennwert).toBe('');
  expect(merkmale(c, { katalog: 654 }).nennwert).toBe('10 Groschen');
  expect(merkmale(c, { katalog: 743 }).nennwert).toBe('10 Schilling');
});

test('Numerische Nennwerte brauchen eine Währung, Widersprüche bleiben unsicher', () => {
  const filter = zerlegen('5S').filter;
  expect(treffer(merkmale(stueck, { name: 'Schilling (Silber)', wert: 5 }), filter)).toBe('sicher');
  expect(merkmale(stueck, { praegeserie: 'Zweiter Schilling', wert: 5 }).nennwert).toBe('');
  expect(treffer(merkmale(stueck, { ...silber, wert: 10 }), filter)).toBe('moeglich');
  const konflikt = merkmale(stueck, { ...silber, name: '10 Schilling' });
  expect(treffer(konflikt, zerlegen('10 S').filter)).toBe('moeglich');
  for (const wert of [0.1, 10]) {
    const m = merkmale(stueck, { name: '10 Groschen', wert, katalog: 654 });
    expect(treffer(m, zerlegen('10 Gr').filter)).toBe('sicher');
  }
});

test('Gleiche Nominale und Serien fassen verschiedene Typen mit eigenen Zeiträumen zusammen', () => {
  const a = merkmale(stueck, silber);
  const b = merkmale({ ...stueck, typ: 'B', jahr: 1976 }, { katalog: 742, name: '5 S · Kupfernickel' });
  for (const m of [a, b]) {
    expect(m.serie).toBe('Zweiter Schilling');
    expect(treffer(m, { serie: a.serie, nennwert: '5 Schilling' })).toBe('sicher');
    expect(treffer(m, { serie: 'Erster Schilling' })).toBe('nein');
  }
  expect(treffer(a, { typ: 'A' })).toBe('sicher');
  expect(treffer(b, { typ: 'A' })).toBe('nein');
  expect(merkmale(stueck, { katalog: 6223 }).serie).toBe('Erster Schilling');
  expect(merkmale(stueck, { katalog: 746 }).serie).toBe('Zweiter Schilling');
  expect(merkmale(stueck, { praegeserie: 'Olympia 1964' }).serie).toBe('Olympia 1964');
  for (const praegeserie of ['Sternserie 2000–2010', 'Sternserie · 2000', 'Sternserie (2000 - 2010)']) {
    expect(merkmale(stueck, { ...silber, praegeserie }).serie).toBe('Sternserie');
  }
});

test('Offene Legierung betrifft die Typbestimmung, Vergleichslinks begründen keine Serie', () => {
  const c = { ...stueck, typSicher: false, serie: 'Aufnahme' };
  const t = { name: '5 Schilling', motiv: 'Lipizzaner', material: 'Legierung offen' };
  const m = merkmale(c, t);
  expect(m.serie).toBe('');
  expect(m.serieSicher).toBe(false);
  expect(treffer(m, zerlegen('5 S 1960').filter)).toBe('sicher');
  expect(treffer(m, { typ: 'A' })).toBe('moeglich');
  const unklar = merkmale(c, silber);
  expect(treffer(unklar, { nennwert: '5 Schilling' })).toBe('moeglich');
  expect(treffer(unklar, { serie: 'Zweiter Schilling' })).toBe('moeglich');
  expect(treffer(unklar, { typ: 'A', jahr: 1961 })).toBe('nein');
  expect(treffer(unklar, { jahr: 1960 })).toBe('sicher');
});

test('Jahrgang zählt nur bei Jahresfilter, unabhängig von Zeiträumen und Texten', () => {
  const filter = zerlegen('5S 1960').filter;
  const suche = (jahr: number | null, jahrStatus: string) =>
    merkmale({ ...stueck, jahr, jahrStatus }, silber);
  expect(treffer(suche(1960, 'abgelesen'), filter)).toBe('sicher');
  expect(treffer(suche(1964, 'abgelesen'), filter)).toBe('nein');
  expect(treffer(suche(1964, 'vermutet'), filter)).toBe('nein');
  for (const m of [suche(1960, 'vermutet'), suche(null, 'offen')]) {
    expect(treffer(m, filter)).toBe('moeglich');
    expect(treffer(m, { nennwert: '5 Schilling' })).toBe('sicher');
    expect(treffer(m, { ...filter, nennwert: '10 Schilling' })).toBe('nein');
  }
});

test('Suchbeispiel zählt sichere Stücke, nicht Bilder, Notizen oder unlesbare Jahre', () => {
  const beispiel = [
    { ...stueck, fotoVorn: 'a', fotoHinten: 'b' },
    { ...stueck, fotoVorn: 'a', fotoHinten: 'b' },
    { ...stueck, jahr: null, jahrStatus: 'offen' },
    { ...stueck, jahr: 1964, beobachtung: '1960 vergleichen' },
  ];
  const filter = zerlegen('5S 1960').filter;
  const ergebnis = beispiel.map((c) => treffer(merkmale(c, silber), filter));
  expect(ergebnis).toEqual(['sicher', 'sicher', 'moeglich', 'nein']);
  const konflikt = merkmale({ ...stueck, jahr: 1976 }, silber);
  expect(treffer(konflikt, zerlegen('5S 1976').filter)).toBe('moeglich');
  expect(treffer(konflikt, zerlegen('5S').filter)).toBe('sicher');
});

test('Alle Zehner umfassen beide Materialien, aber keine Groschen', () => {
  const typen = [
    { name: '10 Schilling', katalog: 743, material: 'Kupfernickel' },
    { name: '10 Schilling', katalog: 1941, material: 'Silber' },
    { name: '10 Groschen', katalog: 654 },
  ];
  for (const q of ['10 S', '10S', '10 Schilling']) {
    const filter = zerlegen(q).filter;
    expect(typen.map((t) => treffer(merkmale(stueck, t), filter))).toEqual(['sicher', 'sicher', 'nein']);
  }
});
