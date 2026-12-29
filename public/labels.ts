// SPDX-License-Identifier: AGPL-3.0-or-later
// Die erste Ansicht braucht nur Beschriftungen, keine Preis- oder Suchtabellen.
import type { Coin, CoinType } from './export.js';

export const titel = (c: Coin, t?: CoinType) => (t?.name || 'Unbestimmt') + (c.typSicher ? '' : ' ?');
export const year = (c: Coin) => (c.jahr ? c.jahr + (c.jahrStatus === 'vermutet' ? ' ?' : '') : 'Jahr offen');

export function standort(c: Pick<Coin, 'album' | 'blatt' | 'reihe' | 'fach' | 'lage'>) {
  if (!c.album) return 'Lose';
  return [
    c.album,
    c.blatt != null && 'Blatt ' + c.blatt,
    c.reihe != null && 'Reihe ' + c.reihe,
    c.fach != null && 'Fach ' + c.fach,
    c.lage === 'einzeln' ? '' : c.lage,
  ]
    .filter(Boolean)
    .join(' · ');
}
