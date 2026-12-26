// SPDX-License-Identifier: AGPL-3.0-or-later
import { expect, test } from 'bun:test';
import { assess, perPiece, seriesInfo } from '../public/werte';

const known = { land: 'Österreich', jahr: 1968, typSicher: true, jahrStatus: 'abgelesen' };

test('identische Jahreszahl, unterschiedliche Legierung und Umtauschfrist', () => {
  const silver = assess(known, 741);
  const nickel = assess(known, 742);
  expect(silver?.bank).toContain('abgelaufen');
  expect(nickel?.bank).toContain('0,363');
  expect(silver?.alternatives).toBe(true);
  expect(nickel?.alternatives).toBe(true);
  expect(silver?.ss).not.toBe(nickel?.ss);
  expect(nickel?.metal).toContain('offen');
  expect(silver?.metal).toContain('1 kg Feinsilber');
});

test('Vermutungen sind Hinweise, keine bestätigten Werte', () => {
  const possible = assess({ ...known, typSicher: false }, 742);
  expect(possible?.hint).toContain('Möglich');
  expect(possible?.bank).toBeNull();
  expect(possible?.metal).toBeNull();
  expect(possible?.ss).toBeUndefined();
  expect(assess({ ...known, jahrStatus: 'vermutet' }, 742)?.ss).toBeUndefined();
  expect(assess({ ...known, jahr: null, jahrStatus: 'offen' }, 742)?.priority).toBe(0);
  expect(assess({ ...known, land: 'Testland' }, 742)).toBeNull();
  expect(assess(known, null)).toBeNull();
});

test('Prägepause und Sonderprägungen getrennt behandeln', () => {
  const at = (jahr: number) => assess({ ...known, jahr }, 745);
  expect(at(1953)?.bank).toBeNull();
  expect(at(1953)?.conflict).toBe(true);
  expect(at(1952)?.priority).toBe(1);
  expect(at(1967)?.priority).toBe(2);
  expect(at(1970)?.ss).toBe(0.24);
  expect(at(1972)?.priority).toBe(0);
  expect(at(1992)?.hint).toContain('Satz');
});

test('kleine Beträge bleiben sichtbar, Preise beziehen sich auf das Bruttogewicht', () => {
  expect(assess({ ...known, jahr: 1947 }, 746)?.bank).toContain('0,00073');
  expect(perPiece(0.9, 0.3)).toBeCloseTo(0.00027, 8);
  expect(perPiece(4.8, 0)).toBe(0);
});

test('Prägeserie und Typquelle sind unabhängig von der Bewertung', () => {
  expect(seriesInfo({ katalog: 742 }).text).toContain('1968–2001');
  expect(seriesInfo({ katalog: 746 }).text).toEndWith('1947');
  const historic = seriesInfo({ katalog: 6223 }, false);
  expect(historic.text).toBe('Mögliche Serie · Erster Schilling · 1925–1932');
  expect(historic.links[0].url).toBe('https://de.numista.com/6223');
  expect(assess(known, 6223)).toBeNull();
  expect(seriesInfo({ praegeserie: 'Sternserie', katalog: 6223 }).text).toBe('Serie · Sternserie');
  expect(seriesInfo({ katalog: 999999 }).links[0].url).toBe('https://de.numista.com/999999');
});

test('Offene Serien liefern einen Hinweis und übertragen keine Freitexte an Numista', () => {
  expect(seriesInfo().text).toContain('Serie offen');
  for (const katalog of [null, 0, -1, 0.1, Infinity, 10_000_000_001]) {
    const info = seriesInfo({ katalog, motiv: 'Stern & Sonne' });
    expect(info.text).toContain('Stern & Sonne');
    expect(info.links.map((l) => l.url)).toEqual(['https://de.numista.com/']);
  }
});

test('Vergleichslinks für Schillingvarianten erfordern passendes Motiv und Nominal', () => {
  const five = { name: '5 Schilling', motiv: 'Lipizzaner' };
  const ten = { name: '10 Schilling', motiv: 'Goldhaube' };
  const urls = (type: typeof five) => seriesInfo(type).links.map((l) => l.url);
  expect(urls(five)).toEqual(['https://de.numista.com/741', 'https://de.numista.com/742']);
  expect(urls(ten)).toEqual(['https://de.numista.com/1941', 'https://de.numista.com/743']);
  expect(urls({ ...ten, motiv: five.motiv })).toEqual(['https://de.numista.com/']);
  expect(seriesInfo({ ...five, katalog: 741 }).links).toHaveLength(1);
  expect(seriesInfo(five).text).toContain('Mögliche Serie');
  expect(seriesInfo(five).links[0].label).toContain('Silber 1960–1968');
  expect(seriesInfo(ten).links[1].label).toContain('Kupfernickel 1974–2001');
});
