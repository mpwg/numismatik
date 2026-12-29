// SPDX-License-Identifier: AGPL-3.0-or-later
import { type Issue, seriesFor, seriesName } from './werte.js';

export interface Merkmale {
  nennwert: string;
  serie: string;
  typ: string;
  nennwertSicher: boolean;
  serieSicher: boolean;
  typSicher: boolean;
  jahr: number | null;
  jahrStatus: string;
  jahrKonflikt: boolean;
}

export interface Suchfilter {
  nennwert?: string;
  typ?: string;
  serie?: string;
  jahr?: number;
}

const einheiten = new Map<string, string>([
  ['s', 'Schilling'],
  ['ats', 'Schilling'],
  ['schilling', 'Schilling'],
  ['gr', 'Groschen'],
  ['groschen', 'Groschen'],
  ['kreuzer', 'Kreuzer'],
  ['gulden', 'Gulden'],
  ['forint', 'Forint'],
  ['heller', 'Heller'],
  ['krone', 'Krone'],
  ['kronen', 'Kronen'],
  ['korona', 'Korona'],
  ['reichsmark', 'Reichsmark'],
  ['reichspfennig', 'Reichspfennig'],
  ['pfennig', 'Pfennig'],
  ['euro', 'Euro'],
  ['€', 'Euro'],
]);

function nominal(wert: number | null | undefined, wort: string) {
  const einheit = einheiten.get(wort.toLowerCase());
  return einheit && wert && wert > 0 && Number.isSafeInteger(wert) ? wert + ' ' + einheit : '';
}

type Stueck = Pick<Merkmale, 'typ' | 'typSicher' | 'jahr' | 'jahrStatus'> & { land: string };
type Ausgabe = Issue & { wert?: number | null; material?: string };

export function nennwertVon(c: Stueck, t?: Ausgabe) {
  // Nur ein Nominal am Anfang des Typnamens auswerten. „wert“ allein hat keine Währung.
  const name = t?.name?.trim() ?? '';
  const match = /^(?:([1-9]\d*)\s*)?(\p{L}+|€)(?=$|[\s(·,?–-])/u.exec(name);
  const wert = t?.wert;
  const titel = match ? nominal(match[1] ? Number(match[1]) : wert, match[2]) : '';
  const ats = seriesFor(t?.katalog)?.ats;
  const katalog = !ats ? '' : ats < 1 ? Math.round(100 * ats) + ' Groschen' : ats + ' Schilling';
  const fremd = !!c.land && !/^(österreich|austria|at)$/i.test(c.land.trim());
  const nennwert = titel || (fremd || /^\d/.test(name) ? '' : katalog);
  const zahl = Number.parseInt(nennwert, 10);
  const passt = wert == null || wert === zahl || (nennwert.endsWith(' Groschen') && wert === zahl / 100);
  const widerspruch = (!!nennwert && !passt) || (!!katalog && (nennwert !== katalog || fremd));
  return { nennwert, widerspruch };
}

export function merkmale(c: Stueck, t: Ausgabe | undefined, nominal = nennwertVon(c, t)): Merkmale {
  const { nennwert, widerspruch } = nominal;
  const serie = seriesName(t);
  const typ = seriesFor(t?.katalog);
  const jahrKonflikt =
    !!typ && c.jahr != null && (c.jahr < typ.first || c.jahr > typ.last || !!typ.gaps?.includes(c.jahr));
  const legierungOffen =
    /legierung offen/i.test(t?.name ?? '') ||
    /^(offen|legierung offen|silber oder kupfernickel)$/i.test(t?.material?.trim() ?? '');
  return {
    nennwert,
    serie,
    typ: c.typ,
    nennwertSicher: !!nennwert && !widerspruch && (c.typSicher || legierungOffen),
    serieSicher: !!serie && c.typSicher && !widerspruch,
    typSicher: c.typSicher && !widerspruch,
    jahr: c.jahr,
    jahrStatus: c.jahrStatus,
    jahrKonflikt,
  };
}

export function zerlegen(q: string): { filter: Suchfilter; rest: string } {
  const filter: Suchfilter = {};
  const rest: string[] = [];
  // Brüche und Dezimalzahlen nicht versehentlich als ganzzahlige Nominale lesen.
  const worte = q.split(/[\s·]+|(?<!\d)[,/]|[,/](?!\d)/).filter(Boolean);
  for (let i = 0; i < worte.length; i++) {
    const wort = worte[i];
    if (/^(blatt|seite|reihe|fach|numista|nummer|nr\.?)$/i.test(worte[i - 1]) && /^\d+$/.test(wort)) {
      rest.push(wort);
      continue;
    }
    const getrennt = /^\d+$/.test(wort) && i + 1 < worte.length;
    const match = /^([1-9]\d*)\s*(\p{L}+|€)$/u.exec(getrennt ? wort + ' ' + worte[i + 1] : wort);
    const nennwert = match ? nominal(Number(match[1]), match[2]) : '';
    if (!filter.nennwert && nennwert) {
      filter.nennwert = nennwert;
      if (getrennt) i++;
    } else if (!filter.jahr && /^([12]\d{3}|3000)$/.test(wort)) {
      filter.jahr = Number(wort);
    } else {
      rest.push(wort);
    }
  }
  return { filter, rest: rest.join(' ') };
}

export function treffer(m: Merkmale, filter: Suchfilter): 'sicher' | 'moeglich' | 'nein' {
  let sicher = true;
  for (const feld of ['nennwert', 'serie', 'typ'] as const) {
    if (!filter[feld]) continue;
    if (m[feld] !== filter[feld]) return 'nein';
    if (!m[`${feld}Sicher`]) sicher = false;
  }
  if (filter.jahr != null) {
    if (m.jahr != null && m.jahr !== filter.jahr) return 'nein';
    if (m.jahr == null || m.jahrStatus !== 'abgelesen' || m.jahrKonflikt) sicher = false;
  }
  return sicher ? 'sicher' : 'moeglich';
}
