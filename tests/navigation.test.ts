// SPDX-License-Identifier: AGPL-3.0-or-later
import { sammlungsstand } from '../public/sammlung';
import { expect, test } from 'bun:test';
import { address, destination, navigation, paths } from '../public/navigation';
import {
  bewertung,
  csv,
  korrektur,
  ortswahl,
  pruefen,
  standort,
  suchen,
  suchindex,
  zielort,
  type Coin,
  type Collection,
} from '../public/export';
import { auswertung } from '../public/auswertung';

const ziel = (pfad: string) => destination(new URL(pfad, 'https://archiv.example'));

test('Hauptansichten und alte Einstiege haben eindeutige Ziele', () => {
  for (const [view, path] of Object.entries(paths)) expect(ziel(path)?.view).toBe(view);
  for (const path of ['/', '/muenzen', '/index.html']) {
    expect(ziel(path)?.view).toBe('coins');
    const target = ziel(path + '?q=Probe');
    expect(target?.view).toBe('coins');
    expect(target?.params.get('q')).toBe('Probe');
  }
  for (const path of ['/fehlt', '/muenzen/M0042/edit', '/checklisten/%', '/muenzen/M%2F0042'])
    expect(ziel(path)).toBeNull();
});

test('Die Navigation ordnet Direktlinks ihrer Übersicht zu', () => {
  for (const [path, start, page] of [
    ['/', '/', '/'],
    ['/index.html', '/', '/'],
    ['/vergleich', '/', '/'],
    ['/export', '/', '/export'],
    ['/muenzen/M42', '/', '/'],
    ['/fotos/F3', '/', '/'],
    ['/alben', '/', '/alben'],
    ['/serien', '/', '/serien'],
    ['/pruefliste', '/', '/pruefliste'],
    ['/checklisten/L1', '/aufnahmen', '/checklisten'],
    ['/begutachtung', '/aufnahmen', '/begutachtung'],
    ['/werte', '/auswertungen', '/auswertungen?bereich=wert'],
    ['/aufbewahrung/A', '/aufnahmen', '/aufbewahrung'],
    ['/bereiche/B1', '/', '/alben'],
    ['/aufnahmen/neu', '/aufnahmen', '/aufnahmen'],
    ['/aufnahmen/S1/entwurf', '/aufnahmen', '/aufnahmen'],
    ['/belege/X', '/aufnahmen', '/aufnahmen'],
    ['/verwaltung/erstimport', '/verwaltung', '/verwaltung/erstimport'],
  ]) {
    const state = navigation(path, 'verwalten');
    expect(state.area.start).toBe(start);
    expect(state.page.href).toBe(page);
  }
});

test('Serie, Entwurf und Beleg bleiben vom Eingang unterscheidbar', () => {
  expect(navigation('/aufnahmen/S1', 'lesen').detail).toBe('Serie');
  expect(navigation('/aufnahmen/S1/entwurf', 'bearbeiten').detail).toBe('Entwurf');
  expect(navigation('/belege/B1', 'verwalten').detail).toBe('Beleg');
  expect(navigation('/aufnahmen/neu', 'bearbeiten').detail).toBeUndefined();
  expect(navigation('/aufnahmen', 'lesen').detail).toBeUndefined();
});

test('Nur erlaubte Bereiche und Aktionen sind erreichbar, in stabiler Reihenfolge', () => {
  for (const role of ['lesen', 'bearbeiten', 'verwalten'] as const) {
    const { areas, area, canCreate } = navigation('/aufnahmen', role);
    const starts = ['/', '/auswertungen'];
    if (role === 'verwalten') starts.push('/verwaltung');
    expect(areas.map((a) => a.start)).toEqual(starts);
    expect(canCreate).toBe(role !== 'lesen');
    expect(area.pages.map(page => page.href)).toEqual(['/aufnahmen', '/checklisten', '/begutachtung', '/aufbewahrung']);
    expect(areas[0].pages.map(page => page.href)).toEqual(['/', '/alben', '/serien', '/pruefliste', '/export']);
    expect(navigation('/auswertungen', role, '?bereich=qualitaet&filter=bildpaar-fehlt').page.label).toBe('Erfassungsqualität');
    const pages = areas.flatMap((a) => a.pages.map((p) => p.href));
    expect(areas[1].pages).toHaveLength(6);
    expect(new Set(pages).size).toBe(pages.length);
  }
});

test('Nur Trefferlisten enthalten Suchparameter und Seitenzahlen', () => {
  const params = { q: 'Schilling', jahrstatus: 'abgelesen', sortierung: 'jahr', typ: '' };
  const path = address('all', params, 1);
  expect(path).toBe('/fotos?q=Schilling&jahrstatus=abgelesen&sortierung=jahr&seite=2');
  expect(ziel(path)?.page).toBe(1);
  expect(ziel(path)?.params.get('q')).toBe(params.q);
  expect(address('coins', params, 1, 'M0042')).toBe('/muenzen/M0042');
  expect(ziel('/muenzen/M0042')?.id).toBe('M0042');
  expect(address('coins', { q: '', sortierung: '' })).toBe('/');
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

test('Unveränderte Plätze lösen keine Umlagerung aus, leere Ziele bleiben unterscheidbar', () => {
  const stapel = { ...stueck, lage: 'oben' };
  const direkt = { ...stueck, bereich: null, blatt: null, album: 'lose' };
  for (const c of [stueck, stapel, direkt, dose, lose]) {
    expect(zielort(c, ortswahl(c), c.reihe, c.fach, c.lage ?? '')).toBeUndefined();
  }
  expect(zielort(stueck, 'bereich:B7', 1, 7, '')).toBeUndefined();
  expect(zielort(stueck, 'bereich:B7', null, null, '')).toEqual({ bereich: 'B7' });
  expect(zielort(stueck, 'lose', null, null, '')).toBeNull();
  expect(zielort(lose, 'album:lose', 1, 7, '')).toEqual({ album: 'lose', reihe: 1, fach: 7, lage: 'einzeln' });
  expect(zielort(direkt, 'bereich:B7', 1, 7, ' unten ')).toEqual({
    bereich: 'B7', reihe: 1, fach: 7, lage: 'unten',
  });
  expect(() => zielort(stueck, 'bereich:B7', 1, null, '')).toThrow('Reihe und Fach');
});

test('Ein Editor überschreibt keine fremde Version und bestätigt neue Typen ausdrücklich', () => {
  const aktuell = { ...stueck, version: 2, beobachtung: 'Anderer Eintrag' };
  expect(() => korrektur(aktuell, { beobachtung: 'Änderung' }, stueck.version)).toThrow('zwischenzeitlich');
  expect(korrektur(stueck, { beobachtung: stueck.beobachtung }, 1)).toBeNull();
  expect(korrektur(aktuell, { frage: 'Test' })).toEqual({ frage: 'Test', version: 2 });
  expect(korrektur(stueck, { typ: 'U', typSicher: true }, 1)).toEqual({ typ: 'U', typSicher: true, version: 1 });
});

test('Nur der aktuelle Platz zählt für Blatt, Reihe und Fach, auch mit zusätzlichen Suchbegriffen', () => {
  const beispiel = { ...dose, beobachtung: 'Früher Blatt 3 Reihe 01 Fach 7' };
  const bestand = { ...daten, muenzen: [stueck, beispiel] };
  for (const q of ['Fach 7', 'Reihe 1', 'Blatt 03', '5S Seite 03 Reihe 01 Fach 07']) {
    expect(suchen(bestand, { q })).toEqual({ sicher: [stueck], moeglich: [] });
  }
  expect(suchen(bestand, { q: 'Fach 7 Reihe 2' }).sicher).toEqual([]);
  expect(suchen(bestand, { q: 'Früher' }).sicher).toEqual([beispiel]);
});

test('Typfilter und kombinierte Suche trennen bestätigte und mögliche Stücke auch im API-Bericht', () => {
  const unsicher = { ...stueck, typSicher: false, id: 'M0004' };
  const bestand = { ...daten, muenzen: [stueck, unsicher] };
  for (const filter of [{ typ: 'T' }, { typ: 'T', q: '1960' }]) {
    expect(suchen(bestand, filter)).toEqual({ sicher: [stueck], moeglich: [unsicher] });
    const text = auswertung(JSON.stringify({ daten: bestand, filter, format: 'liste' }));
    expect(JSON.parse(text)).toMatchObject({ gesamt: 1, unsicher: 1, sicher: [stueck], moeglich: [unsicher] });
  }
});

test('Bei einer Korrektur bleiben Suchindex und neu eingelesener Bestand gleich', () => {
  const t = daten.ausgaben.T;
  const a = { ...stueck, jahr: 1964, beobachtung: 'Olympia' };
  const b = { ...a, id: 'M0002' };
  const bestand = {
    ...daten,
    muenzen: [a, b],
    ausgaben: {
      T: { ...t, praegeserie: 'Olympia 1964' },
      U: { ...t, praegeserie: 'Andere Serie', vergleich: { '1964': '2,5' } },
    },
  };
  const idx = suchindex(bestand);
  for (const c of [a, b]) {
    c.typ = 'U';
    idx.remember(c);
    for (const filter of [{ q: 'Olympia 1964' }, { wert: '1' }]) {
      expect(idx.filtern(filter)).toEqual(suchen(bestand, filter));
    }
  }
  expect(idx.filtern({ q: 'Olympia 1964' }).sicher).toHaveLength(2);
  expect(idx.guidePrice(a)).toBe(2.5);
});

test('Gleich normalisierte Serien bleiben bei einer Korrektur einzeln auffindbar', () => {
  const a = { ...stueck };
  const b = { ...dose, typ: 'U' };
  const bestand = {
    ...daten,
    muenzen: [a, b],
    ausgaben: {
      T: { ...daten.ausgaben.T, praegeserie: 'Ähre 1964' },
      U: { ...daten.ausgaben.T, praegeserie: 'Ahre 1964' },
    },
  };
  const idx = suchindex(bestand);
  expect(idx.filtern({ q: 'Ähre 1964' }).sicher).toEqual([a]);
  expect(idx.filtern({ q: 'Ahre 1964' }).sicher).toEqual([b]);
  a.typ = 'U';
  idx.remember(a);
  const filter = { q: 'Ähre 1964' };
  expect(idx.filtern(filter)).toEqual(suchen(bestand, filter));
  expect(idx.filtern(filter).sicher).toHaveLength(2);
});

test('Widersprüchliche Nennwerte verhindern Richtpreise, eigene Spannen bleiben erhalten', () => {
  const t = { ...daten.ausgaben.T, name: '10 Schilling', vergleich: { '1968': '1,23' } };
  const c = { ...stueck, jahr: 1968 };
  const bestand = { ...daten, muenzen: [c], ausgaben: { T: t } };
  const detail = bewertung(c, t);
  expect(detail.preis).toBeNull();
  expect(detail.info).toMatchObject({ conflict: true, priority: 2, bank: null, metal: null, alternatives: false });
  expect(suchen(bestand, { wert: '1' }).sicher).toEqual([]);
  expect(suchen(bestand, { typ: 'T' }).moeglich).toEqual([c]);
  expect(suchen(bestand, { pruefliste: '1' }).sicher).toEqual([c]);
  const bewerten = () =>
    JSON.parse(auswertung(JSON.stringify({ daten: bestand, filter: { kilopreis: '100' }, format: 'bewertung' })));
  expect(bewerten()).toMatchObject({ katalogpreis: null, angebot: null, bewertung: { conflict: true } });
  c.wertMin = 2;
  c.wertMax = 4;
  expect(suchen(bestand, { wert: '1' }).sicher).toEqual([c]);
  expect(bewerten()).toMatchObject({ katalogpreis: null, wertMin: 2, wertMax: 4 });
});

test('Neue und überlappende Prüfgründe zählen jede Münze einmal, Listen und Übersicht stimmen überein', () => {
  const bestand: Collection = {
    ...daten,
    ausgaben: { T: { ...daten.ausgaben.T, katalog: null } },
    muenzen: [
      { ...lose, neueFotos: 2, typSicher: false },
      { ...dose, pruefen: 'Randschrift' },
      { ...stueck, id: 'M10012', neueFotos: 1 },
      { ...stueck, id: 'M9999' },
    ],
  };
  const index = suchindex(bestand);
  const stand = sammlungsstand(bestand, c => pruefen(c, index.priority(c)));
  expect(stand.letzte.map(c => c.id)).toEqual(['M10012', 'M9999', 'M0003', 'M0002']);
  expect(stand).toMatchObject({ fotos: 2, jahr: 1, typ: 1, weitere: 1, offen: 3 });
  for (const grund of ['jahr', 'typ', 'fotos', 'weitere'] as const) {
    const filter = { grund, pruefliste: '1' };
    const liste = index.filtern(filter);
    expect(liste.sicher.length + liste.moeglich.length).toBe(stand[grund]);
    const api = JSON.parse(auswertung(JSON.stringify({ daten: bestand, filter, format: 'liste' })));
    expect(api.gesamt + api.unsicher).toBe(stand[grund]);
  }
});
