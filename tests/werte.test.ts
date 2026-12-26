// SPDX-License-Identifier: AGPL-3.0-or-later
import { expect, test } from 'bun:test';
import { assess, perPiece } from '../public/werte';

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
