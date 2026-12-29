// SPDX-License-Identifier: AGPL-3.0-or-later
// Dieselben Regeln für Browser und REST-API. Kein DOM oder gebietsschemaabhängiger Vergleich.
import { standort, titel, year } from './labels.js';
export { standort, titel, year };
import { merkmale, nennwertVon, treffer, zerlegen, type Merkmale } from './suche.js';
import { asOf, assess, seriesInfo, type Issue } from './werte.js';

export const priorities = ['Potenziell wertvoll', 'Interessant', 'Offen', 'Keine Besonderheit'] as const;
export const yearStates = ['abgelesen', 'vermutet', 'offen'] as const;
export const imageSides = ['vorn', 'hinten'] as const;
export type Side = (typeof imageSides)[number];
type Region = [x: number, y: number, diameter: number, angle: number];

export interface Editable {
  typ: string;
  typSicher: boolean;
  paarung: string;
  land: string;
  jahr: number | null;
  jahrStatus: (typeof yearStates)[number];
  erhaltung: string;
  beobachtung: string;
  pruefen: string;
  praegequalitaet: string;
  einschaetzung: (typeof priorities)[number];
  praegestaette: string;
  frage: string;
  ausgewaehlt: boolean;
  oenbMin?: number | null;
  oenbMax?: number | null;
  sammlerMin?: number | null;
  sammlerMax?: number | null;
  materialMin?: number | null;
  materialMax?: number | null;
  vergleichQuelle?: string;
  vergleichStand?: string;
  vergleichSerie?: string;
  wertMin: number | null;
  wertMax: number | null;
  wertQuelle: string;
  wertStand: string;
}

interface Aufnahme {
  album: string | null;
  blatt: number | null;
  reihe: number | null;
  fach: number | null;
  lage: string | null;
  fotoVorn: string;
  fotoHinten: string | null;
  vorn: Region;
  hinten: Region | null;
}

export interface Coin extends Editable, Aufnahme {
  erstSerie?: string | null;
  neueFotos?: number;
  fotoAuftraege?: string[];
  id: string;
  version: number;
  bereich: string | null;
  miniVorn?: boolean;
  miniHinten?: boolean;
  aufnahmen: (Aufnahme & { serie: string })[];
}

export interface Album {
  version: number;
  id: string;
  name: string;
  art: string;
  land: string;
  einband: string | null;
}

export interface CoinType extends Issue {
  wert?: number | null;
  name: string;
  motiv: string;
  material: string;
  masse: string;
  durchmesser: string;
  rand: string;
  grund: string;
  katalog: number | null;
  vergleich: Record<string, string>;
}

export interface Photo {
  id: string;
  serie: string | null;
  album: string | null;
  blatt: number | null;
  seite: Side | 'detail' | 'einband';
  breite: number;
  hoehe: number;
  url: string;
  vorschau: string;
}

export interface Bereich {
  id: string;
  album: string;
  blatt: number;
  name: string;
  version: number;
}

export interface Collection {
  bereiche: Record<string, Bereich>;
  muenzen: Coin[];
  alben: Record<string, Album>;
  ausgaben: Record<string, CoinType>;
  fotos: Record<string, Photo>;
}

type CsvCell = string | number | null | undefined;

// Ein Behälter darf selbst „lose“ heißen. Der Doppelpunkt kommt in Kennungen nicht vor.
export const ortFilter = (id: string | null) => (id === 'lose' ? ':lose' : (id ?? 'lose'));

export const ortswahl = (c: Coin) => (c.bereich ? 'bereich:' + c.bereich : c.album ? 'album:' + c.album : 'lose');

// undefined steht für unverändert, null löst die Zuordnung ausdrücklich.
export function zielort(c: Coin, auswahl: string, reihe: number | null, fach: number | null, lage: string) {
  const bisher = ortswahl(c);
  if (auswahl === 'lose') return bisher === auswahl ? undefined : null;
  const [art, id] = auswahl.split(':');
  if (!id || (art !== 'album' && art !== 'bereich')) throw new Error('Ziel fehlt.');
  const ort = art === 'album' ? { album: id } : { bereich: id };
  if (reihe == null && fach == null) return auswahl === bisher && c.fach == null ? undefined : ort;
  if (reihe == null || fach == null) throw new Error('Bitte Reihe und Fach gemeinsam angeben.');
  const position = lage.trim() || 'einzeln';
  if (auswahl === bisher && reihe === c.reihe && fach === c.fach && position === c.lage) return;
  return { ...ort, reihe, fach, lage: position };
}

export const conflict = 'Das Stück wurde zwischenzeitlich geändert. Sichere deinen Text und lade die Seite neu.';

function geaendert<T extends object>(original: T, fields: Partial<T>) {
  const changed: Partial<T> = {};
  for (const key in fields) {
    if (Object.hasOwn(fields, key) && fields[key] !== original[key]) changed[key] = fields[key];
  }
  return changed;
}

export function korrektur(c: Coin, fields: Partial<Editable>, version = c.version) {
  if (c.version !== version) throw new Error(conflict);
  const changed = geaendert<Editable>(c, fields);
  // Bei geänderter Typkennung gilt die alte Bestätigung nicht für den neuen Typ.
  if (changed.typ && fields.typSicher != null) changed.typSicher = fields.typSicher;
  return Object.keys(changed).length ? { ...changed, version } : null;
}

function kennung(a: string, b: string) {
  const x = a.match(/\d+|\D+/g) ?? [];
  const y = b.match(/\d+|\D+/g) ?? [];
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    if (x[i] !== y[i]) return Number(x[i]) - Number(y[i]) || (x[i] < y[i] ? -1 : 1);
  }
  return x.length - y.length;
}

export const seat = (a: Coin, b: Coin) =>
  kennung(a.album ?? '', b.album ?? '') ||
  (a.blatt ?? 0) - (b.blatt ?? 0) ||
  (a.reihe ?? 0) - (b.reihe ?? 0) ||
  (a.fach ?? 0) - (b.fach ?? 0) ||
  kennung(a.id, b.id);

// Suche, Wertanzeige und Export müssen widersprüchliche Bestimmungen gleich behandeln.
export function bewertung(c: Coin, t?: CoinType) {
  const nominal = nennwertVon(c, t);
  const info = assess(c, t?.katalog, nominal.widerspruch);
  let preis = null;
  if (c.typSicher && c.jahrStatus === 'abgelesen' && c.jahr && !nominal.widerspruch && !info?.conflict) {
    const raw = t?.vergleich?.[c.jahr] ?? info?.ss;
    if (raw != null && raw !== '') {
      const value = Number(String(raw).replace(',', '.'));
      if (Number.isFinite(value)) preis = value;
    }
  }
  return { nominal, info, preis };
}

export function frage(c: Coin) {
  return (
    c.frage?.trim() ||
    (c.typSicher && c.jahrStatus === 'abgelesen'
      ? 'Wie sind Erhaltung und Besonderheiten einzuschätzen? Welche Verkaufsspanne ist für vergleichbare Stücke belegt?'
      : 'Welcher Typ und Jahrgang lassen sich am Original bestätigen? Gibt es Hinweise auf eine seltene Variante?')
  );
}

export const normalize = (value: string) =>
  String(value)
    .toLowerCase()
    .replaceAll('ß', 'ss')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[,·/]+/g, ' ')
    .replace(/\bseite\b/g, 'blatt')
    .replace(/\b(blatt|reihe|fach)\s*0*(\d+)\b/g, '$1#$2')
    .trim();

export const weiterePruefung = (c: Coin) => !c.neueFotos && c.typSicher && c.jahrStatus === 'abgelesen';

export const pruefen = (c: Coin, priority: number) =>
  !!c.neueFotos ||
  priority === 2 ||
  !!c.pruefen ||
  !c.typSicher ||
  c.jahrStatus !== 'abgelesen' ||
  c.einschaetzung === 'Offen';

// Beim Tippen nur die vorbereiteten Merkmale durchsuchen. Nach einer Korrektur
// reicht es, den Index des betroffenen Exemplars zu erneuern.
export function suchindex(daten: Collection) {
  const index = new Map<string, Merkmale>();
  const serienNamen = new Map<string, Map<string, number>>();
  const searchText = new Map<string, string>();
  const prioritiesById = new Map<string, number>();
  const priority = (c: Coin) => prioritiesById.get(c.id)!;
  const prices = new Map<string, number | null>();
  const guidePrice = (c: Coin) => prices.get(c.id) ?? null;

  // Mehrere Schreibweisen können für die Suche denselben Schlüssel haben.
  function serieZaehlen(name: string, delta: 1 | -1) {
    if (!name) return;
    const key = normalize(name);
    const names = serienNamen.get(key) ?? new Map<string, number>();
    const count = (names.get(name) ?? 0) + delta;
    if (count > 0) names.set(name, count);
    else names.delete(name);
    if (names.size) serienNamen.set(key, names);
    else serienNamen.delete(key);
  }

  function remember(c: Coin) {
    const t = daten.ausgaben[c.typ];
    const issue = seriesInfo(t, c.typSicher);
    const { info, preis, nominal } = bewertung(c, t);
    prioritiesById.set(c.id, info?.priority ?? (nominal.widerspruch ? 2 : 0));
    prices.set(c.id, preis);
    const previous = index.get(c.id)?.serie ?? '';
    const features = merkmale(c, t, nominal);
    index.set(c.id, features);
    if (previous !== features.serie) {
      serieZaehlen(previous, -1);
      serieZaehlen(features.serie, 1);
    }
    searchText.set(
      c.id,
      normalize(
        [
          c.id,
          c.album && daten.alben[c.album]?.name,
          c.bereich && daten.bereiche[c.bereich]?.name,
          c.land,
          standort(c),
          titel(c, t),
          year(c),
          issue.text,
          ...issue.links.map(({ id }) => (id ? 'Numista #' + id + ' ' + id : 'Numista')),
          t?.motiv,
          t?.material,
          c.erhaltung,
          c.einschaetzung,
          c.jahrStatus,
          c.beobachtung,
          c.pruefen,
          c.praegestaette,
          c.praegequalitaet,
          c.wertQuelle,
          c.frage,
        ].join(' '),
      ),
    );
  }

  function suchanfrage(text: string) {
    // Ein Serienname kann selbst einen Jahrgang enthalten, etwa „Olympia 1964“.
    const names = serienNamen.get(normalize(text));
    const serie = names?.has(text.trim()) ? text.trim() : names?.keys().next().value;
    return serie ? { filter: { serie }, rest: '' } : zerlegen(text);
  }

  function sortResults(results: Coin[], mode = '') {
    const key = (c: Coin) =>
      mode === 'jahr'
        ? c.jahrStatus === 'abgelesen'
          ? c.jahr
          : null
        : ((mode === 'hoch' ? c.wertMax : c.wertMin) ?? guidePrice(c));
    results.sort((a, b) => {
      if (mode === 'platz') return seat(a, b);
      if (!mode)
        return (
          priority(b) - priority(a) ||
          priorities.indexOf(a.einschaetzung) - priorities.indexOf(b.einschaetzung) ||
          seat(a, b)
        );
      const x = key(a),
        y = key(b);
      if (x == null || y == null) return Number(x == null) - Number(y == null) || seat(a, b);
      return (mode === 'hoch' ? y - x : x - y) || seat(a, b);
    });
  }

  function filtern(p: Record<string, string>) {
    const { filter, rest } = suchanfrage(p.q || '');
    if (p.typ) filter.typ = p.typ;
    const position: ['blatt' | 'reihe' | 'fach', number][] = [];
    const terms = normalize(rest).split(/\s+/).filter((word) => {
      const match = /^(blatt|reihe|fach)#(\d+)$/.exec(word);
      if (!match) return !!word;
      const key = match[1];
      if (key === 'blatt' || key === 'reihe' || key === 'fach') position.push([key, Number(match[2])]);
      return false;
    });
    const sicher: Coin[] = [],
      moeglich: Coin[] = [];
    for (const c of daten.muenzen) {
      if (
        (p.begutachtung === '1' && !c.ausgewaehlt) ||
        (p.pruefliste === '1' && !pruefen(c, priority(c))) ||
        (p.grund === 'weitere' && (!weiterePruefung(c) || !pruefen(c, priority(c)))) ||
        (p.grund === 'fotos' && !c.neueFotos) ||
        (p.grund === 'jahr' && c.jahrStatus === 'abgelesen') ||
        (p.grund === 'typ' && c.typSicher) ||
        (p.hinweis === 'alle' && !priority(c)) ||
        (p.hinweis === 'zuerst' && priority(c) !== 2) ||
        (p.hinweis === 'weitere' && priority(c) !== 1) ||
        (p.aufbewahrung && ortFilter(c.album) !== p.aufbewahrung) ||
        (p.bereich && c.bereich !== p.bereich) ||
        (p.blatt && String(c.blatt ?? '') !== p.blatt) ||
        position.some(([field, value]) => c[field] !== value) ||
        (p.einschaetzung && c.einschaetzung !== p.einschaetzung) ||
        (p.jahrstatus && c.jahrStatus !== p.jahrstatus) ||
        (p.wert === '1' && c.wertMin == null && guidePrice(c) == null)
      )
        continue;
      const text = searchText.get(c.id)!;
      if (
        !terms.every((w) =>
          w.includes('#') || /^\d+$/.test(w) ? text.split(/\s+/).includes(w) : text.includes(w),
        )
      )
        continue;
      const status = treffer(index.get(c.id)!, filter);
      if (status === 'sicher') sicher.push(c);
      if (status === 'moeglich') moeglich.push(c);
    }
    const mode = p.sortierung || (p.begutachtung === '1' ? 'platz' : '');
    sortResults(sicher, mode);
    sortResults(moeglich, mode);
    return { sicher, moeglich };
  }

  function serien(text: string) {
    const { filter, rest } = suchanfrage(text);
    const words = normalize(rest).split(/\s+/);
    const groups = new Map<string, { serie: string; sicher: Coin[]; moeglich: Coin[] }>();
    for (const c of daten.muenzen) {
      const features = index.get(c.id)!;
      const { serie, nennwert } = features;
      if ((!serie && text.trim()) || (filter.serie && filter.serie !== serie)) continue;
      const t = daten.ausgaben[c.typ];
      const data = normalize([serie, t?.name, t?.motiv, t?.material, c.land, nennwert].join(' '));
      if (!words.every((w) => data.includes(w))) continue;
      const status = serie ? treffer(features, { ...filter, serie }) : 'moeglich';
      if (status === 'nein') continue;
      const group = groups.get(serie) ?? { serie, sicher: [] as Coin[], moeglich: [] as Coin[] };
      group[status].push(c);
      groups.set(serie, group);
    }
    return [...groups.values()];
  }

  for (const c of daten.muenzen) remember(c);
  return { filtern, index, remember, suchanfrage, serien, guidePrice, priority };
}

export function suchen(daten: Collection, parameter: Record<string, string>) {
  return suchindex(daten).filtern(parameter);
}

function csvCell(value: CsvCell) {
  const s = String(value ?? '');
  return '"' + (/^[\s\u0000-\u001f]*[=+@-]/.test(s) ? "'" : '') + s.replaceAll('"', '""') + '"';
}

export function csv(daten: Collection, items: Coin[], expert: boolean, places: boolean): string {
  const rows: CsvCell[][] = expert
    ? [
        [
          'Nummer',
          'Land',
          'Münze',
          'Serie',
          'Numista',
          'Numista Alternative',
          'Jahr',
          'Jahrstatus',
          'Prägestätte',
          'Erhaltung',
          'Fotoeindruck',
          'Gegenansicht',
          'Frage',
          ...(places ? ['Standort'] : []),
        ],
      ]
    : [
        [
          'Nummer',
          'Behälter',
          'Name',
          'Bereich',
          'Blatt',
          'Reihe',
          'Fach',
          'Lage',
          'Land',
          'Münztyp',
          'Typ sicher',
          'Jahr',
          'Jahrstatus',
          'Prägestätte',
          'Material laut Typ',
          'Prägequalität',
          'Erhaltung',
          'Beobachtung',
          'Einschätzung',
          'Prüfauftrag',
          'Gegenansicht',
          'Werthinweis',
          'Worauf achten',
          'OeNB je Stück',
          'Metallankauf (Beispiel oder Schwelle)',
          'Metallquelle',
          'Recherche vom',
          'Serie',
          'Typquelle',
          'Numista Alternative',
          'Katalog ss EUR',
          'Von EUR',
          'Bis EUR',
          'Wertquelle',
          'Wertstand',
          'OeNB von EUR', 'OeNB bis EUR', 'Sammler von EUR', 'Sammler bis EUR',
          'Material von EUR', 'Material bis EUR', 'Vergleichsquelle', 'Vergleichsstand', 'Prägeserie',
          'Begutachtung',
          'Frage',
          'Aufnahmeserien',
          'Plätze bei Aufnahme',
        ],
      ];
  for (const c of items) {
    const t = daten.ausgaben[c.typ];
    const { info, preis } = bewertung(c, t);
    const issue = seriesInfo(t, c.typSicher);
    const references = [issue.text, issue.links[0].url, issue.links[1]?.url];
    rows.push(
      expert
        ? [
            c.id,
            c.land,
            titel(c, t),
            ...references,
            c.jahr,
            c.jahrStatus,
            c.praegestaette,
            c.erhaltung,
            c.beobachtung,
            c.paarung,
            frage(c),
            ...(places ? [standort(c)] : []),
          ]
        : [
            c.id,
            c.album ?? 'Lose',
            c.album && daten.alben[c.album]?.name,
            c.bereich,
            c.blatt,
            c.reihe,
            c.fach,
            c.lage,
            c.land,
            t?.name,
            c.typSicher ? 'ja' : 'nein',
            c.jahr,
            c.jahrStatus,
            c.praegestaette,
            t?.material,
            c.praegequalitaet,
            c.erhaltung,
            c.beobachtung,
            c.einschaetzung,
            c.pruefen,
            c.paarung,
            info?.hint,
            info?.detail,
            info?.bank,
            info?.metal,
            info?.type.quote?.url,
            info && asOf,
            ...references,
            preis?.toFixed(2).replace('.', ','),
            c.wertMin?.toFixed(2).replace('.', ','),
            c.wertMax?.toFixed(2).replace('.', ','),
            c.wertQuelle,
            c.wertStand,
            ...[c.oenbMin,c.oenbMax,c.sammlerMin,c.sammlerMax,c.materialMin,c.materialMax].map(n => n?.toString().replace('.', ',')),
            c.vergleichQuelle, c.vergleichStand, c.vergleichSerie,
            c.ausgewaehlt ? 'ja' : 'nein',
            c.frage,
            c.aufnahmen.map((a) => a.serie).join(' | '),
            c.aufnahmen.map((a) => standort(a)).join(' | '),
          ],
    );
  }
  const csv = rows.map((row) => row.map(csvCell).join(';')).join('\r\n');
  return '\ufeff' + csv;
}
