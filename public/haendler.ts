// SPDX-License-Identifier: AGPL-3.0-or-later
import type { Coin, CoinType } from './export.js';
import { merkmale, type Merkmale } from './suche.js';
import { seriesDetails, seriesFor, seriesYears } from './werte.js';

interface OffenesStueck {
  beschreibung: string;
  beobachtung?: string;
}

export interface Haendlerliste {
  anzahl: number;
  gruppen: ReturnType<typeof gruppe>[];
  offen: OffenesStueck[];
}

const sortieren = new Intl.Collator('de', { numeric: true }).compare;
const angabe = (wert?: string) =>
  wert && !/^(offen|unbekannt|nicht beurteilbar|–|-)$/i.test(wert.trim()) ? wert.trim() : '';
const verbinden = (...teile: string[]) => teile.filter(Boolean).join(' · ');

function typangaben(t: CoinType, sicher: boolean) {
  const serie = seriesDetails(t, sicher);
  const name = angabe(serie.name);
  const zeitraum = t.katalog && !/\b\d{4}\b/.test(name) ? seriesYears(t.katalog) : '';
  const motiv = angabe(t.motiv);
  const gramm = seriesFor(t.katalog)?.grams;
  const gewicht = angabe(t.masse) || (gramm ? gramm.toLocaleString('de-AT') + ' g' : '');
  const durchmesser = angabe(t.durchmesser);
  const rand = angabe(t.rand);
  // Bei offener Legierung sind Vergleichsnummern keine Bestimmung des Stücks.
  const nummer = t.katalog && serie.links[0].id ? 'Numista #' + t.katalog : '';
  const masse = verbinden(
    gewicht && 'Sollgewicht ' + gewicht,
    durchmesser && 'Ø ' + durchmesser,
    rand && 'Rand ' + rand,
  );
  return [
    verbinden(
      name && (serie.confirmed ? 'Prägeserie ' : 'Mögliche Prägeserie ') + name,
      zeitraum,
      motiv && !t.name.includes(motiv) ? 'Motiv ' + motiv : '',
      nummer,
    ),
    masse && 'Katalogangaben · ' + masse,
  ].filter(Boolean);
}

function beschreibung(c: Coin, t: CoinType | undefined, m: Merkmale) {
  const jahr = !c.jahr
    ? 'Jahr offen'
    : (c.jahrStatus === 'abgelesen' ? '' : 'vermutlich ') +
      c.jahr +
      (m.jahrKonflikt ? ' (widersprüchlich)' : '');
  return verbinden(
    angabe(c.land),
    t ? t.name + (m.typSicher ? '' : ' (Typ vermutet)') : '',
    jahr,
    angabe(t?.material),
    angabe(c.praegestaette),
    angabe(c.praegequalitaet),
    angabe(c.erhaltung),
    ...(t ? typangaben(t, m.typSicher) : []),
  );
}

interface Variante {
  jahr: number;
  anzahl: number;
  ort: string;
  art: string;
  erhaltung: Map<string, number>;
}

interface Ausgabe {
  land: string;
  material: string;
  typ: CoinType;
  nominal: string;
  varianten: Map<string, Variante>;
}

function gruppe({ land, material, typ, nominal, varianten }: Ausgabe) {
  const positionen = [...varianten.values()]
    .sort((a, b) => a.jahr - b.jahr || sortieren(a.ort, b.ort) || sortieren(a.art, b.art))
    .map((v) => {
      const grade = [...v.erhaltung].map(([grad, n]) => (n === v.anzahl ? grad : n + 'x ' + grad));
      return { anzahl: v.anzahl, jahr: v.jahr, ort: v.ort, art: v.art, erhaltung: grade.join(', ') };
    });
  const zeilen = positionen.map((v) => {
    const zusatz = verbinden(v.ort, v.art, v.erhaltung);
    return v.anzahl + 'x ' + nominal + ', ' + v.jahr + (zusatz ? ' – ' + zusatz : '');
  });
  return {
    titel: verbinden(land, material, typ.name),
    details: typangaben(typ, true),
    zeilen,
    positionen,
    land,
    material,
    nominal,
    ausgabe: typ.name,
  };
}

// Die Auswahl enthält jedes physische Stück einmal, unabhängig von seinen Aufnahmen.
// Nur die zur Weitergabe vorgesehenen Felder gelangen in Vorschau und PDF.
export function haendlerliste(
  muenzen: readonly Coin[],
  typen: ReadonlyMap<string, CoinType>,
  entwuerfe = new WeakMap<Coin, OffenesStueck>(),
): Haendlerliste {
  const gruppen = new Map<string, Ausgabe>();
  const offen: Haendlerliste['offen'] = [];
  for (const c of muenzen) {
    const t = typen.get(c.typ);
    const m = merkmale(c, t);
    const land = angabe(c.land);
    const material = angabe(t?.material);
    if (
      !land ||
      !t ||
      !m.typSicher ||
      !c.jahr ||
      c.jahrStatus !== 'abgelesen' ||
      m.jahrKonflikt ||
      !material ||
      /legierung offen|silber oder kupfernickel/i.test(material + ' ' + t.name)
    ) {
      const stueck = entwuerfe.get(c) ?? {
        beschreibung: beschreibung(c, t, m),
        beobachtung: c.beobachtung || undefined,
      };
      entwuerfe.set(c, stueck);
      offen.push(stueck);
      continue;
    }
    const key = JSON.stringify([land, c.typ]);
    const ausgabe = gruppen.get(key) ?? {
      land,
      material,
      typ: t,
      nominal: m.nennwert.replace(/ Schilling$/, 'S') || t.name,
      varianten: new Map<string, Variante>(),
    };
    gruppen.set(key, ausgabe);
    const ort = angabe(c.praegestaette);
    const art = angabe(c.praegequalitaet);
    const variante = JSON.stringify([c.jahr, ort, art]);
    const v = ausgabe.varianten.get(variante) ?? {
      jahr: c.jahr,
      anzahl: 0,
      ort,
      art,
      erhaltung: new Map<string, number>(),
    };
    v.anzahl++;
    const grad = angabe(c.erhaltung);
    if (grad) v.erhaltung.set(grad, (v.erhaltung.get(grad) ?? 0) + 1);
    ausgabe.varianten.set(variante, v);
  }
  return {
    anzahl: muenzen.length,
    gruppen: [...gruppen.values()]
      .sort(
        (a, b) =>
          sortieren(a.land, b.land) ||
          sortieren(a.material, b.material) ||
          sortieren(a.nominal, b.nominal) ||
          sortieren(a.typ.name, b.typ.name),
      )
      .map(gruppe),
    offen,
  };
}
