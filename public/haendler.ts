// SPDX-License-Identifier: AGPL-3.0-or-later
import type { Coin, CoinType } from './export.js';
import { merkmale, type Merkmale } from './suche.js';

interface OffenesStueck {
  beschreibung: string;
  beobachtung: string;
}

export interface Haendlerliste {
  anzahl: number;
  gruppen: { land: string; material: string; zeilen: string[] }[];
  offen: OffenesStueck[];
}

const sortieren = new Intl.Collator('de', { numeric: true }).compare;
const angabe = (wert?: string) =>
  wert && !/^(offen|unbekannt|nicht beurteilbar|–|-)$/i.test(wert.trim()) ? wert.trim() : '';

function beschreibung(c: Coin, t: CoinType | undefined, m: Merkmale) {
  const masse = [t?.masse, t?.durchmesser && 'Ø ' + t.durchmesser].filter(Boolean).join(', ');
  const jahr = !c.jahr ? 'Jahr offen' :
    (c.jahrStatus === 'abgelesen' ? '' : 'vermutlich ') + c.jahr + (m.jahrKonflikt ? ' (widersprüchlich)' : '');
  return [
    c.land, t?.name && (m.typSicher ? t.name : t.name + ' (Typ vermutet)'),
    jahr, t?.motiv, t?.praegeserie, t?.material, angabe(c.praegestaette), angabe(c.praegequalitaet),
    angabe(c.erhaltung), t?.rand && 'Rand ' + t.rand, masse && 'Katalogangaben ' + masse,
  ].filter(Boolean).join(' · ');
}

interface Variante {
  anzahl: number;
  ausgabe: string;
  zusatz: string;
}

interface Jahrgang {
  nominal: string;
  jahr: number;
  typen: Set<string>;
  varianten: Map<string, Variante>;
}

function zeilen(gruppe: Map<string, Jahrgang>) {
  const result: string[] = [];
  const sortiert = [...gruppe.values()].sort((a, b) => sortieren(a.nominal, b.nominal) || a.jahr - b.jahr);
  for (const { nominal, jahr, typen, varianten } of sortiert) {
    for (const v of varianten.values()) {
      const details = [typen.size > 1 && v.ausgabe, v.zusatz].filter(Boolean).join(', ');
      result.push(v.anzahl + 'x ' + nominal + ', ' + jahr + (details ? ' – ' + details : ''));
    }
  }
  return result;
}

// Die Auswahl enthält jedes physische Stück einmal, unabhängig von seinen Aufnahmen.
// Nur die zur Weitergabe vorgesehenen Felder gelangen in Vorschau und PDF.
export function haendlerliste(
  muenzen: readonly Coin[], typen: ReadonlyMap<string, CoinType>,
  entwuerfe = new WeakMap<Coin, OffenesStueck>(),
): Haendlerliste {
  const gruppen = new Map<string, { land: string; material: string; jahre: Map<string, Jahrgang> }>();
  const offen: Haendlerliste['offen'] = [];
  for (const c of muenzen) {
    const t = typen.get(c.typ);
    const m = merkmale(c, t);
    const land = angabe(c.land);
    const material = angabe(t?.material);
    if (!land || !t || !m.typSicher || !c.jahr || c.jahrStatus !== 'abgelesen' || m.jahrKonflikt ||
        !material || /legierung offen|silber oder kupfernickel/i.test(material + ' ' + t.name)) {
      const stueck = entwuerfe.get(c) ?? { beschreibung: beschreibung(c, t, m), beobachtung: c.beobachtung };
      entwuerfe.set(c, stueck);
      offen.push(stueck);
      continue;
    }
    const key = JSON.stringify([land, material]);
    const gruppe = gruppen.get(key) ?? { land, material, jahre: new Map<string, Jahrgang>() };
    gruppen.set(key, gruppe);
    const nominal = m.nennwert.replace(/ Schilling$/, 'S') || t.name;
    const index = JSON.stringify([nominal, c.jahr]);
    const j = gruppe.jahre.get(index) ?? {
      nominal, jahr: c.jahr, typen: new Set<string>(), varianten: new Map<string, Variante>(),
    };
    gruppe.jahre.set(index, j);
    j.typen.add(c.typ);
    const ort = angabe(c.praegestaette);
    const art = angabe(c.praegequalitaet);
    const variante = JSON.stringify([c.typ, ort, art]);
    const v = j.varianten.get(variante) ?? {
      anzahl: 0, ausgabe: t.motiv || t.name, zusatz: [ort, art].filter(Boolean).join(', '),
    };
    v.anzahl++;
    j.varianten.set(variante, v);
  }
  return {
    anzahl: muenzen.length,
    gruppen: [...gruppen.values()]
      .sort((a, b) => sortieren(a.land, b.land) || sortieren(a.material, b.material))
      .map(({ land, material, jahre }) => ({ land, material, zeilen: zeilen(jahre) })),
    offen,
  };
}
