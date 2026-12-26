// SPDX-License-Identifier: AGPL-3.0-or-later

import { katalog, type Auswahl } from './katalog.js';
import { checklisten } from './listen.js';
import { merkmale, zerlegen, type Merkmale } from './suche.js';
import { node, button, span, type Attributes, type Content } from './dom.js';
import {
  amount,
  asOf,
  assess,
  bankUrl,
  fxUrl,
  type Issue,
  perPiece,
  seriesFor,
  seriesInfo,
  seriesLine,
} from './werte.js';

const priorities = ['Potenziell wertvoll', 'Interessant', 'Offen', 'Keine Besonderheit'] as const;
const yearStates = ['abgelesen', 'vermutet', 'offen'] as const;
const views = ['compare', 'all', 'pages', 'check', 'expert', 'values', 'series', 'lists'] as const;
const imageSides = ['vorn', 'hinten'] as const;
export type Side = (typeof imageSides)[number];
type View = (typeof views)[number];
type Region = [x: number, y: number, diameter: number, angle: number];

interface Editable {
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
  wertMin: number | null;
  wertMax: number | null;
  wertQuelle: string;
  wertStand: string;
}

export interface Coin extends Editable {
  id: string;
  version: number;
  album: string;
  blatt: number;
  reihe: number;
  fach: number;
  lage: string;
  fotoVorn: string;
  fotoHinten: string | null;
  vorn: Region;
  hinten: Region | null;
}

interface Album {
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
  album: string;
  blatt: number | null;
  seite: Side | 'detail' | 'einband';
  breite: number;
  hoehe: number;
  url: string;
  vorschau: string;
}

interface Collection {
  muenzen: Coin[];
  alben: Record<string, Album>;
  ausgaben: Record<string, CoinType>;
  fotos: Record<string, Photo>;
}

interface Member {
  c: Coin;
  side: Side;
}

interface SheetGroup {
  title: string;
  pictures: { p: Photo; members: Member[] }[];
}

type PrintQueue = Map<Photo, ((img: HTMLImageElement) => void)[]>;
type CsvCell = string | number | null | undefined;
type Controls = Record<'q' | 'seriesSearch' | 'priced' | 'includePlace', HTMLInputElement> &
  Record<
    'box' | 'blatt' | 'typ' | 'rating' | 'status' | 'sort' | 'rarity' | 'page' | 'sheetId',
    HTMLSelectElement
  > &
  Record<
    | 'pickall'
    | 'locations'
    | 'addMatches'
    | 'pageNext'
    | 'pagePrev'
    | 'export'
    | 'sheetNext'
    | 'sheetPrev'
    | 'prev'
    | 'next'
    | 'clearPicks'
    | 'print'
    | 'expertCSV'
    | 'suggest',
    HTMLButtonElement
  > & { detail: HTMLDialogElement; cover: HTMLImageElement };

function $<K extends keyof Controls>(id: K): Controls[K];
function $(id: string): HTMLElement;
function $(id: string): HTMLElement {
  const element = document.getElementById(id);
  if (!element) throw new Error('Das Seitenelement „' + id + '“ fehlt.');
  return element;
}

const book = new Map<string, Coin>(),
  albums = new Map<string, Album>(),
  types = new Map<string, CoinType>(),
  photos = new Map<string, Photo>();
const sheetGroups: SheetGroup[] = [],
  searchText = new Map<string, string>();
const index = new Map<string, Merkmale>();
const serienNamen = new Map<string, string>();
const pageSize = 32;
const byName = new Intl.Collator('de', { numeric: true }).compare;
const money = new Intl.NumberFormat('de-AT', { style: 'currency', currency: 'EUR' });
const fields = ['q', 'box', 'blatt', 'typ', 'rating', 'status'] as const;
let view: View = 'compare',
  results: Coin[] = [],
  possible: Coin[] = [],
  detailItems: Coin[] = [],
  page = 0,
  current: Coin | undefined,
  detailChanged = false,
  editing = false,
  writing = false;

const text = (id: string, value: string | number) => {
  $(id).textContent = String(value);
};
const count = (n: number) => n + (n === 1 ? ' Münze' : ' Münzen');
const outputDate = (iso: string) =>
  String(iso || '')
    .split('-')
    .reverse()
    .join('.');
const albumText = (key: string) => [key, albums.get(key)?.name].filter(Boolean).join(' · ');
const title = (c: Coin) => (types.get(c.typ)?.name || 'Unbestimmt') + (c.typSicher ? '' : ' ?');
const year = (c: Coin) => (c.jahr ? c.jahr + (c.jahrStatus === 'vermutet' ? ' ?' : '') : 'Jahr offen');
const label = (c: Coin) => title(c) + ' · ' + year(c);
const locationText = (c: Coin) =>
  [c.album, 'Blatt ' + c.blatt, 'Reihe ' + c.reihe, 'Fach ' + c.fach, c.lage === 'einzeln' ? '' : c.lage]
    .filter(Boolean)
    .join(' · ');
const rating = (c: Coin) =>
  span('tag ' + (c.einschaetzung === priorities[3] ? '' : 'alert'), c.einschaetzung);
const valuation = (c: Coin) => assess(c, types.get(c.typ)?.katalog);
const priority = (c: Coin) => valuation(c)?.priority ?? 0;
const check = (c: Coin) =>
  priority(c) === 2 ||
  c.pruefen ||
  !c.typSicher ||
  c.jahrStatus !== 'abgelesen' ||
  c.einschaetzung === 'Offen';
const notable = (c: Coin) => priorities.slice(0, 2).includes(c.einschaetzung);
const seat = (a: Coin, b: Coin) =>
  byName(a.album, b.album) || a.blatt - b.blatt || a.reihe - b.reihe || a.fach - b.fach || byName(a.id, b.id);
const file = (c: Coin, s: Side) => (s === 'vorn' ? c.fotoVorn : c.fotoHinten);
const getAll = () => [...book.values()];
const selected = () => getAll().filter((c) => c.ausgewaehlt);
const normalize = (value: string) =>
  String(value)
    .toLowerCase()
    .replaceAll('ß', 'ss')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[,·/]+/g, ' ')
    .replace(/\bseite\b/g, 'blatt')
    .replace(/\b(blatt|reihe|fach)\s*0*(\d+)\b/g, '$1#$2')
    .trim();

function remember(c: Coin) {
  const t = types.get(c.typ);
  const issue = seriesInfo(t, c.typSicher);
  book.set(c.id, c);
  const daten = merkmale(c, t);
  index.set(c.id, daten);
  if (daten.serie) serienNamen.set(normalize(daten.serie), daten.serie);
  searchText.set(
    c.id,
    normalize(
      [
        c.id,
        albumText(c.album),
        c.land,
        locationText(c),
        title(c),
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

const coinSeries = (c: Coin) => seriesLine(types.get(c.typ), c.typSicher);

function source(value: string, caption = value) {
  try {
    const url = new URL(value);
    if (['https:', 'http:'].includes(url.protocol))
      return node('a', { href: url.href, rel: 'noopener noreferrer', target: '_blank' }, caption);
  } catch {
    /* References may also be printed catalogues. */
  }
  return value;
}

function guidePrice(c: Coin) {
  if (!c.typSicher || c.jahrStatus !== 'abgelesen' || !c.jahr) return null;
  const info = valuation(c);
  if (info?.conflict) return null;
  const raw = types.get(c.typ)?.vergleich?.[c.jahr] ?? info?.ss;
  if (raw === null || raw === undefined || raw === '') return null;
  const value = Number(String(raw).replace(',', '.'));
  return Number.isFinite(value) ? value : null;
}

function valueText(c: Coin) {
  if (c.wertMin == null || c.wertMax == null) {
    const price = guidePrice(c);
    return price == null ? null : money.format(price);
  }
  return c.wertMin === c.wertMax
    ? money.format(c.wertMin)
    : money.format(c.wertMin) + ' – ' + money.format(c.wertMax);
}

function priceInfo(c: Coin) {
  const amount = valueText(c);
  if (!amount) return span('muted', 'offen');
  return span('amount', amount, span('muted', c.wertMin != null ? 'Eigene Angabe' : 'Katalog · ss'));
}

function photoFor(c: Coin, side: Side) {
  const id = file(c, side),
    p = id && photos.get(id),
    coords = c[side];
  if (
    !p ||
    !coords ||
    ![p.breite, p.hoehe, ...coords].every(Number.isFinite) ||
    !(p.breite > 0 && p.hoehe > 0 && coords[2] > 0)
  )
    return null;
  return p;
}

function image(p: Photo, alt: string, large: boolean) {
  const img = node('img', {
    alt,
    loading: large ? 'eager' : 'lazy',
    decoding: 'async',
    src: large ? p.url : p.vorschau,
  });
  img.addEventListener('error', () => {
    if (img.src !== p.url) img.src = p.url;
    else {
      const host = img.closest('.sheet,.map');
      if (host) host.replaceChildren(span('missing', 'Foto fehlt'));
      else img.replaceWith(span('missing', 'Foto fehlt'));
    }
  });
  return img;
}

function crop(c: Coin, side: Side, large = false) {
  const p = photoFor(c, side);
  const coords = c[side];
  if (!p || !coords) return span('crop', span('missing', 'Kein Foto'));
  const [x, y, d, a = 0] = coords,
    size = d * (large ? 1.07 : 0.93);
  const img = image(p, c.id + ' · ' + side, large);
  Object.assign(img.style, {
    // Ohne Höhe vor dem Laden hält WebKit das verschobene Bild für unsichtbar.
    aspectRatio: p.breite + ' / ' + p.hoehe,
    width: (100 * p.breite) / size + '%',
    left: 50 - (100 * x) / size + '%',
    top: 50 - (100 * y) / size + '%',
    transformOrigin: (100 * x) / p.breite + '% ' + (100 * y) / p.hoehe + '%',
    transform: 'rotate(' + a + 'deg)',
  });
  return span('crop', img);
}

function pin(c: Coin, side: Side, active = false) {
  const p = photoFor(c, side);
  const coords = c[side];
  if (!p || !coords) return null;
  const [x, y, d] = coords;
  const caption = c.id + ' · ' + locationText(c) + ' · ' + side;
  const marker = active
    ? node('span', { id: 'spot' })
    : button('pin', { 'data-id': c.id, 'data-side': side, title: caption, 'aria-label': caption });
  Object.assign(marker.style, {
    width: (100 * d) / p.breite + '%',
    left: (100 * x) / p.breite + '%',
    top: (100 * y) / p.hoehe + '%',
  });
  return marker;
}

const finder = katalog({
  coins: getAll,
  index,
  types,
  seat,
  albumText,
  locationText,
  label,
  photoFor,
  image,
  crop,
  pin,
  add: addToList,
  open: (c, gruppe) => {
    // Ein bereits geöffnetes Münzdetail liegt unter der Standortübersicht.
    if ($('detail').open) topDialog()?.close();
    show(c.id, 'vorn', gruppe);
  },
});
const lists = checklisten($('lists'), {
  aktualisieren: () => loadCollection(true),
  zeile(id) {
    const coin = book.get(id);
    if (!coin) return span('note', id + ' · Bestand bitte neu laden');
    const row = finder.zeile(coin);
    row.dataset.id = id;
    return row;
  },
  sortieren(x, y) {
    const a = book.get(x),
      b = book.get(y);
    return a && b ? seat(a, b) : byName(x, y);
  },
  melden: tell,
});

function addToList(a: Auswahl) {
  lists.hinzufuegen(
    a.sicher.map((c) => c.id),
    a.moeglich.map((c) => c.id),
  );
}

function suchanfrage(text: string) {
  // Ein Serienname kann selbst einen Jahrgang enthalten, etwa „Olympia 1964“.
  const serie = serienNamen.get(normalize(text));
  return serie ? { filter: { serie }, rest: '' } : zerlegen(text);
}

function renderSeries() {
  const { filter: query, rest } = suchanfrage($('seriesSearch').value);
  const words = normalize(rest).split(/\s+/);
  const groups = Map.groupBy(getAll(), (c) => index.get(c.id)!.serie);
  const rows = [];
  for (const [serie, coins] of [...groups].sort(([x], [y]) => byName(x, y))) {
    if (!serie || (query.serie && query.serie !== serie)) continue;
    const matches = coins.filter((c) => {
      const t = types.get(c.typ);
      const data = normalize(
        [serie, t?.name, t?.motiv, t?.material, c.land, index.get(c.id)?.nennwert].join(' '),
      );
      return words.every((w) => data.includes(w));
    });
    const aus = finder.auswahl({ ...query, serie }, matches);
    if (aus.sicher.length || aus.moeglich.length) rows.push(finder.uebersicht(serie, aus));
  }
  text(
    'seriesCount',
    (rows.length === 1 ? '1 Serie' : rows.length + ' Serien') + ' · Die Jahrgänge öffnen die Fundorte.',
  );
  const unknown = groups.get('') ?? [];
  if (unknown.length && !$('seriesSearch').value.trim())
    rows.push(finder.uebersicht('Serie noch unbestimmt', { sicher: [], moeglich: unknown }));
  $('seriesResults').replaceChildren(...rows);
}

function picker(c: Coin) {
  return node(
    'label',
    { class: 'picker' },
    node('input', {
      type: 'checkbox',
      checked: c.ausgewaehlt,
      'data-pick': c.id,
      'aria-label': c.id + ' zur Begutachtung',
    }),
    span('', 'Zur Begutachtung'),
  );
}

function pictureButton(c: Coin, cls = 'pair') {
  return button(
    cls,
    { 'data-id': c.id, 'aria-label': 'Fotos und Details für ' + c.id },
    imageSides.map((s) => crop(c, s)),
  );
}

function valueHint(c: Coin) {
  const hint = valuation(c)?.hint;
  return hint ? span('hint', hint) : null;
}

function row(c: Coin) {
  const ref = { 'data-id': c.id };
  return node(
    'article',
    { class: 'line' },
    picker(c),
    pictureButton(c),
    node(
      'div',
      { class: 'entry' },
      button(
        '',
        ref,
        span('id', c.id),
        node('strong', {}, label(c)),
        span('place', [c.land, locationText(c)].filter(Boolean).join(' · ')),
      ),
      coinSeries(c),
    ),
    button(
      'observ',
      ref,
      rating(c),
      valueHint(c),
      c.erhaltung && span('quality', c.erhaltung),
      span('comment', view === 'check' ? c.pruefen || c.beobachtung : c.beobachtung),
    ),
    node(
      'div',
      { class: 'money' },
      priceInfo(c),
      button('', { ...ref, 'aria-label': 'Details zu ' + c.id }, 'Details ↗'),
    ),
  );
}

function card(c: Coin) {
  return node(
    'article',
    { class: 'card' },
    node(
      'div',
      { class: 'art' },
      node('div', { class: 'space' }, span('id', c.id), check(c) && span('alert', 'Nachprüfen')),
      pictureButton(c, 'photos'),
    ),
    button(
      'info',
      { 'data-id': c.id },
      span('year', node('strong', {}, title(c)), year(c)),
      span('place', locationText(c)),
      valueHint(c),
      span('cond', c.erhaltung),
      span('badges', rating(c), span('arrow', 'Details ↗')),
    ),
    coinSeries(c),
    picker(c),
  );
}

function sortResults() {
  const mode = $('sort').value;
  const key = (c: Coin) =>
    mode === 'year'
      ? c.jahrStatus === 'abgelesen'
        ? c.jahr
        : null
      : ((mode === 'high' ? c.wertMax : c.wertMin) ?? guidePrice(c));
  results.sort((a, b) => {
    if (mode === 'seat') return seat(a, b);
    if (mode === 'focus')
      return (
        priority(b) - priority(a) ||
        priorities.indexOf(a.einschaetzung) - priorities.indexOf(b.einschaetzung) ||
        seat(a, b)
      );
    const x = key(a),
      y = key(b);
    if (x == null || y == null) return Number(x == null) - Number(y == null) || seat(a, b);
    return (mode === 'high' ? y - x : x - y) || seat(a, b);
  });
}

function updateHeader() {
  const key = $('catalog').hidden ? '' : $('box').value;
  const album = key ? albums.get(key) : albums.size === 1 ? albums.values().next().value : null;
  const all = getAll().filter((c) => !key || c.album === key);
  const pockets = new Set(all.map((c) => JSON.stringify([c.album, c.blatt, c.reihe, c.fach]))).size;
  const pages = new Set(all.map((c) => JSON.stringify([c.album, c.blatt]))).size;
  const cover = album?.einband && photos.get(album.einband);
  const frame = $('cover').parentElement;
  if (frame) frame.hidden = !cover;
  if (cover && $('cover').src !== cover.vorschau) $('cover').src = cover.vorschau;
  text(
    'albumName',
    album ? [album.art, album.id, album.land].filter(Boolean).join(' · ') : 'Bestandsübersicht',
  );
  text('heading', album?.name || 'Münzsammlung');
  $('meta').replaceChildren(
    span('', count(all.length)),
    span('', pockets + (pockets === 1 ? ' belegtes Fach' : ' belegte Fächer')),
    span('', pages + (pages === 1 ? ' Blatt' : ' Blätter')),
  );
  $('summary').replaceChildren(
    node('strong', {}, all.filter(notable).length + ' auffällig'),
    all.filter((c) => check(c)).length + ' zur Nachprüfung',
  );
}

function refreshPicks() {
  const n = selected().length;
  text('num', n);
  text('num2', '(' + n + ')');
  const more = results.filter((c) => !c.ausgewaehlt);
  $('pickall').disabled = writing || !more.length;
  text(
    'pickall',
    more.length
      ? count(more.length) + ' vormerken'
      : results.length
        ? 'Alle vorgemerkt'
        : 'Treffer vormerken',
  );
  document.querySelectorAll<HTMLInputElement>('[data-pick]').forEach((input) => {
    input.disabled = writing;
    input.checked = !!book.get(input.dataset.pick ?? '')?.ausgewaehlt;
  });
}

function fillPages() {
  const n = Math.ceil(results.length / pageSize);
  page = Math.max(0, Math.min(page, n - 1));
  $('pages').hidden = n < 2;
  if (n < 2) return;
  $('page').replaceChildren(
    ...Array.from({ length: n }, (_, i) => new Option('Seite ' + (i + 1) + ' von ' + n, String(i))),
  );
  $('page').selectedIndex = page;
  $('pagePrev').disabled = page === 0;
  $('pageNext').disabled = page + 1 >= n;
}

function renderPage() {
  fillPages();
  const slice = results.slice(page * pageSize, (page + 1) * pageSize);
  if (view === 'expert') {
    renderList(slice);
  } else {
    $('comparison').replaceChildren();
    $('grid').replaceChildren();
    if (view === 'all') $('grid').append(...slice.map(card));
    else if (slice.length) {
      const titles = [
        'Wahl',
        'Beide Seiten',
        'Münze und Fundort',
        view === 'check' ? 'Offene Prüfung' : 'Fotoeindruck und Besonderheiten',
        'Sammlerwert',
      ];
      $('comparison').append(
        node(
          'div',
          { class: 'line labels' },
          titles.map((t) => span('', t)),
        ),
        ...slice.map(row),
      );
    }
    $('empty').hidden = !!results.length || !!possible.length;
    $('locations').disabled = $('addMatches').disabled = !results.length && !possible.length;
    $('export').disabled = !results.length;
    text(
      'hits',
      (results.length ? count(results.length) : 'Kein bestätigtes Stück') +
        (possible.length ? ' · ' + possible.length + ' zu prüfen' : '') +
        (results.length ? ' · ' + results.filter((c) => valueText(c)).length + ' mit Sammlerwert' : ''),
    );
  }
  refreshPicks();
}

function filter(reset = true) {
  if (reset) page = 0;
  if (view === 'expert') results = selected().sort(seat);
  else if (!$('catalog').hidden) {
    const [q, box, b, t, r, s] = fields.map((f) => $(f).value);
    const rarity = $('rarity').value;
    const { filter: query, rest } = suchanfrage(q);
    const terms = normalize(rest).split(/\s+/).filter(Boolean);
    const active = [box, b, t, r, s].filter(Boolean).length;
    text('filters', active ? 'Filter (' + active + ')' : 'Filter');
    const matchesText = (c: Coin) => {
      const text = searchText.get(c.id) ?? '';
      return terms.every((w) =>
        w.includes('#') || /^\d+$/.test(w) ? text.split(/\s+/).includes(w) : text.includes(w),
      );
    };
    $('everywhere').onclick = () =>
      finder.orte(q.trim() || 'Gesamter Bestand', finder.auswahl(query, getAll().filter(matchesText)));
    const matching = getAll().filter(
      (c) =>
        (view !== 'check' || check(c)) &&
        (!rarity || (rarity === 'any' ? priority(c) > 0 : priority(c) === (rarity === 'first' ? 2 : 1))) &&
        (!box || c.album === box) &&
        (!b || String(c.blatt) === b) &&
        (!t || c.typ === t) &&
        (!r || c.einschaetzung === r) &&
        (!s || c.jahrStatus === s) &&
        (!$('priced').checked || valueText(c)) &&
        matchesText(c),
    );
    const aus = finder.auswahl(query, matching);
    results = aus.sicher;
    possible = aus.moeglich;
    $('everywhere').hidden = !(active || rarity || $('priced').checked || view === 'check');
    $('breakdown').replaceChildren();
    if (q.trim() && (results.length || possible.length))
      $('breakdown').append(finder.uebersicht('Ausgaben und Jahrgänge', aus));
    if (possible.length) {
      const review = button(
        'link',
        {},
        possible.length === 1
          ? 'Einen möglichen Treffer prüfen'
          : possible.length + ' mögliche Treffer prüfen',
      );
      review.onclick = () => finder.orte('Mögliche Treffer', { sicher: [], moeglich: possible });
      $('breakdown').append(review);
    }
    $('reset').hidden = !(q || box || b || t || r || s || rarity || $('priced').checked);
    sortResults();
  } else return;
  renderPage();
}

function resetFilters() {
  fields.forEach((id) => {
    $(id).value = '';
  });
  $('rarity').value = '';
  $('priced').checked = false;
  $('sort').value = 'focus';
  fillSheets();
}

function fillSheets() {
  const all = getAll().filter((c) => !$('box').value || c.album === $('box').value);
  const ids = [...new Set(all.map((c) => String(c.blatt)))].sort(byName);
  $('blatt').replaceChildren(new Option('Alle Blätter', ''), ...ids.map((b) => new Option('Blatt ' + b, b)));
}

function changePage(i: number) {
  page = i;
  renderPage();
  const target = view === 'expert' ? $('expert') : $('stats');
  target.scrollIntoView();
}

function groupPhotos() {
  const members = new Map<string, Member[]>(),
    groups = new Map<string, SheetGroup>();
  for (const c of getAll()) {
    for (const side of imageSides) {
      const photo = photoFor(c, side);
      if (!photo) continue;
      const list = members.get(photo.id) ?? [];
      list.push({ c, side });
      members.set(photo.id, list);
    }
  }
  for (const p of photos.values()) {
    if (p.seite === 'einband') continue;
    const key = JSON.stringify([p.album, p.blatt]);
    const group: SheetGroup = groups.get(key) ?? {
      title: albumText(p.album) + ' · Blatt ' + p.blatt,
      pictures: [],
    };
    group.pictures.push({ p, members: members.get(p.id) || [] });
    groups.set(key, group);
  }
  sheetGroups.push(...[...groups.values()].sort((a, b) => byName(a.title, b.title)));
  $('sheetId').replaceChildren(...sheetGroups.map((g, i) => new Option(g.title, String(i))));
}

function renderSheet(i: number) {
  const group = sheetGroups[i];
  $('sheetPrev').disabled = i <= 0;
  $('sheetNext').disabled = i + 1 >= sheetGroups.length;
  if (!group) {
    text('album', 'Noch keine Blattfotos vorhanden.');
    return;
  }
  $('sheetId').selectedIndex = i;
  const order = ['vorn', 'hinten', 'detail'];
  const coins = new Set<Coin>();
  $('album').replaceChildren(
    ...group.pictures
      .sort((a, b) => order.indexOf(a.p.seite) - order.indexOf(b.p.seite))
      .map(({ p, members }) => {
        const side = p.seite === 'vorn' ? 'Vorderansicht' : p.seite === 'hinten' ? 'Rückansicht' : 'Detail';
        const pins = members.map(({ c, side }) => {
          coins.add(c);
          return pin(c, side);
        });
        return node(
          'article',
          {},
          node('h3', {}, side),
          node('div', { class: 'sheet' }, image(p, group.title + ' · ' + side, false), pins),
        );
      }),
  );
  results = [...coins].sort(seat);
  if (results.length) {
    $('album').append(
      node(
        'ul',
        { class: 'sheet-index' },
        results.map((c) =>
          node('li', {}, button('link', { 'data-id': c.id }, c.id + ' · ' + label(c)), coinSeries(c)),
        ),
      ),
    );
  }
}

function route(target: View) {
  if (!book.size) return;
  if (view === 'lists') lists.schliessen();
  view = target;
  page = 0;
  document.querySelectorAll<HTMLButtonElement>('nav button').forEach((el) => {
    el.classList.toggle('on', el.dataset.view === view);
    el.setAttribute('aria-pressed', String(el.dataset.view === view));
  });
  $('catalog').hidden = !['all', 'compare', 'check'].includes(view);
  $('series').hidden = view !== 'series';
  $('lists').hidden = view !== 'lists';
  $('guide').hidden = view !== 'values';
  $('sheets').hidden = view !== 'pages';
  $('expert').hidden = view !== 'expert';
  $('pages').hidden = true;
  $('intro').hidden = view !== 'compare';
  $('checktext').hidden = view !== 'check';
  for (const id of ['comparison', 'grid', 'list', 'album']) $(id).replaceChildren();
  if (view === 'pages') renderSheet(Math.max(0, $('sheetId').selectedIndex));
  else if (view === 'series') renderSeries();
  else if (view === 'lists') lists.oeffnen();
  else filter();
  updateHeader();
  window.scrollTo(0, 0);
}

// Neu geöffnete Dialoge stehen am Ende des Dokuments. Die Rückmeldung gehört
// in das Fenster, zu dem der Fokus nach dem Speichern der Liste zurückkehrt.
function topDialog() {
  return Array.from(document.querySelectorAll<HTMLDialogElement>('dialog[open]:not(.listen-dialog)')).at(-1);
}
const feedback = $('feedback');
let feedbackTimer: number | undefined;
function tell(message: string) {
  (topDialog() ?? document.body).append(feedback);
  feedback.textContent = message;
  clearTimeout(feedbackTimer);
  feedbackTimer = setTimeout(() => {
    feedback.textContent = '';
    document.body.append(feedback);
  }, 3000);
}

function report(error: unknown) {
  const message =
    (error instanceof Error && error.message) || 'Die Änderung konnte nicht gespeichert werden.';
  const reason = $('error').firstElementChild;
  if (reason) reason.textContent = message;
  $('error').hidden = false;
  if ($('detail').open) {
    text('detailError', message);
    $('detailError').hidden = false;
    $('detail').scrollTop = 0;
  } else $('error').scrollIntoView();
}

function changedFields<T extends object>(current: T, patch: Partial<T>): Partial<T> {
  const changed: Partial<T> = {};
  for (const key in patch) {
    if (Object.hasOwn(patch, key) && patch[key] !== current[key]) changed[key] = patch[key];
  }
  return changed;
}

// Serialize changes per object to use the newest version for follow-up edits.
const saves = new Map<string, Promise<void>>(),
  drafts = new Map<string, string>(),
  timers = new Map<string, number>();
function save(id: string, fields: Partial<Editable>) {
  const previous = saves.get(id) || Promise.resolve();
  const task = previous
    .catch(() => {})
    .then(async () => {
      const c = book.get(id);
      if (!c) throw new Error('Das Stück fehlt im Katalog.');
      const changed = changedFields<Editable>(c, fields);
      if (!Object.keys(changed).length) return;
      const response = await fetch('/api/muenzen/' + encodeURIComponent(id), {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', 'X-Numismatik': '1' },
        body: JSON.stringify({ ...changed, version: c.version }),
      });
      const data: { muenze?: Coin; error?: string } = await response.json();
      if (!response.ok || !data.muenze)
        throw new Error(
          response.status === 409
            ? 'Das Stück wurde zwischenzeitlich geändert. Sichere deinen Text und lade die Seite neu.'
            : data.error || 'Speichern fehlgeschlagen.',
        );
      Object.assign(c, data.muenze);
      remember(c);
      if ($('detail').open) detailChanged = true;
    });
  saves.set(id, task);
  return task.finally(() => {
    if (saves.get(id) === task) saves.delete(id);
  });
}

async function changeSelection(coins: Coin[], chosen: boolean) {
  if (writing) {
    refreshPicks();
    return;
  }
  if (coins.length > 50 && chosen && !confirm(count(coins.length) + ' zur Begutachtung vormerken?')) return;
  writing = true;
  document
    .querySelectorAll<HTMLInputElement | HTMLButtonElement>(
      '[data-pick], [data-remove], #pickall, #suggest, #clearPicks',
    )
    .forEach((el) => {
      el.disabled = true;
    });
  try {
    for (let i = 0; i < coins.length; i++) {
      if (coins.length > 5) tell(i + 1 + ' von ' + coins.length + ' werden gespeichert …');
      await save(coins[i].id, { ausgewaehlt: chosen });
    }
    tell(chosen ? 'Zur Begutachtung vorgemerkt' : 'Auswahl aktualisiert');
  } catch (e) {
    report(e);
  } finally {
    writing = false;
    refreshPicks();
    if (view === 'expert' && !$('detail').open) filter(false);
  }
}

function showMap(c: Coin, side: Side) {
  const p = photoFor(c, side);
  const other = side === 'vorn' ? 'hinten' : 'vorn';
  const flip = $('flip');
  flip.hidden = !photoFor(c, other);
  flip.textContent = other === 'vorn' ? 'Vorderansicht zeigen' : 'Rückansicht zeigen';
  flip.onclick = () => showMap(c, other);
  $('blattsicht').replaceChildren();
  if (p)
    $('blattsicht').append(
      node('div', { class: 'map' }, image(p, 'Standort · ' + side, true), pin(c, side, true)),
    );
}

function seriesNotes(id: string, t: CoinType, summary: string) {
  const type = seriesFor(t.katalog);
  if (!type) return null;
  return node(
    'details',
    { class: 'series' },
    node('summary', {}, summary),
    node('p', {}, type.note),
    node(
      'ul',
      {},
      type.rules.map((r) =>
        node(
          'li',
          {},
          node(
            'strong',
            {},
            r.years.map((y) => finder.jahreslink(id, y)),
            ' · ' + r.title + '. ',
          ),
          r.detail,
        ),
      ),
    ),
    'Stand ' + asOf,
    type.quote && node('p', {}, source(type.quote.url, 'Ankaufskonditionen'), ' · ' + type.quote.terms),
  );
}

function calculator(grams: number) {
  const input = node('input', { type: 'number', min: 0, step: 'any', inputmode: 'decimal', id: 'rate' });
  const result = node('output', { for: 'rate' });
  input.oninput = () => {
    const rate = input.valueAsNumber;
    result.textContent = !input.validity.valid
      ? 'Bitte einen gültigen Preis ab null eingeben.'
      : input.value
        ? amount(perPiece(grams, rate)) + ' je Stück vor Kosten'
        : '';
  };
  return node(
    'details',
    { class: 'series' },
    node('summary', {}, 'Händlerangebot berechnen'),
    node('label', { for: 'rate' }, 'Ankauf für die Legierung in €/kg '),
    input,
    node(
      'p',
      { class: 'note' },
      'Sollgewicht ' + grams.toLocaleString('de-AT') + ' g · Nur für diese Ansicht.',
    ),
    result,
  );
}

function valuePanel(c: Coin) {
  const info = valuation(c);
  const t = types.get(c.typ);
  const dl = node('dl', {});
  const add = (name: string, ...content: Content[]) =>
    dl.append(node('dt', {}, name), node('dd', {}, ...content));
  add('OeNB', info?.bank ?? 'offen', info?.bank && ' · ', info?.bank && source(bankUrl, 'Umtausch'));
  const quote = info?.type.quote;
  add(
    'Metallankauf',
    info?.metal ?? 'offen',
    quote &&
      info?.metal &&
      node(
        'p',
        {},
        'Rechenbeispiel · ',
        source(quote.url, 'Konditionen'),
        ' · ' + asOf + '. Annahme der Münzen klären.',
      ),
  );
  add(
    'Sammlerwert',
    c.wertMin == null ? 'Einzelwert offen' : valueText(c),
    c.wertMin != null && node('p', {}, source(c.wertQuelle), ' · ', outputDate(c.wertStand)),
  );
  const estimate = guidePrice(c);
  const localPrice = c.jahr != null && t?.vergleich?.[c.jahr];
  add(
    'Katalog · ss',
    estimate == null ? 'offen' : money.format(estimate),
    estimate != null &&
      !localPrice &&
      node('p', {}, 'Numista · ' + asOf, ' · ', source(fxUrl, 'Wechselkurs')),
    estimate != null && node('p', {}, 'Vergleich für „sehr schön“, keine Einzelbewertung.'),
  );
  return node(
    'section',
    { class: 'values' },
    node('h3', {}, 'Werte je Stück'),
    c.erhaltung && node('p', { class: 'note' }, c.erhaltung),
    info?.hint
      ? node('div', { class: 'check' }, node('strong', {}, info.hint), node('br', {}), info.detail)
      : node(
          'p',
          { class: 'note' },
          !info
            ? 'Keine Jahrgangshinweise für diesen Typ hinterlegt.'
            : info.certain
              ? 'Kein besonderer Jahrgang in der Auswahl. Erhaltung und Varianten separat prüfen.'
              : 'Typ und Jahr bestätigen. Die Hinweise zum Münztyp helfen beim Abgleich.',
        ),
    info?.alternatives &&
      node(
        'p',
        { class: 'note' },
        'Bei Silber rund 3,02 € im ',
        source(seriesFor(741)!.quote!.url, 'Ankauf ab 1 kg Feinsilber'),
        ' · ',
        source('https://de.numista.com/741', 'Silber, ss ca. 5 €'),
        ' · ',
        source('https://de.numista.com/742', 'Kupfernickel, ss ca. 0,78 €'),
        ' · ' + asOf,
      ),
    dl,
    info?.bank && calculator(info.type.grams),
    info && t && seriesNotes(c.typ, t, 'Alle Hinweise zu diesem Typ'),
  );
}

function details(c: Coin) {
  const type: Partial<CoinType> = types.get(c.typ) || {};
  const dl = node('dl', {});
  function add(name: string, ...value: Content[]) {
    if (value.some((v) => v != null && v !== '')) dl.append(node('dt', {}, name), node('dd', {}, ...value));
  }
  add('Jahrgang', c.jahrStatus);
  add('Prägestätte', c.praegestaette);
  add('Motiv', type.motiv);
  add('Prägequalität', c.praegequalitaet);
  add('Material', type.material && type.material + ' (laut Typ)');
  add(
    'Sollwerte',
    [type.masse, type.durchmesser && 'Ø ' + type.durchmesser, type.rand && 'Rand ' + type.rand]
      .filter((v) => v && !String(v).includes('–'))
      .join(' · '),
  );
  add('Gegenansicht', photoFor(c, 'hinten') ? c.paarung : 'Foto fehlt');
  return node(
    'div',
    { class: 'details' },
    node('div', { class: 'kicker' }, [c.land, albumText(c.album)].filter(Boolean).join(' · ')),
    node('h2', { id: 'name' }, label(c)),
    node('p', { class: 'detail-ort' }, locationText(c)),
    coinSeries(c),
    rating(c),
    node(
      'div',
      { class: 'actions' },
      picker(c),
      button('link', { id: 'addCoin' }, 'Zur Liste hinzufügen'),
      button('solid', { id: 'edit' }, 'Bearbeiten'),
    ),
    finder.details(c),
    valuePanel(c),
    c.beobachtung && node('p', { class: 'observation' }, c.beobachtung),
    c.pruefen && node('div', { class: 'check' }, node('strong', {}, 'Nachprüfen'), node('br', {}), c.pruefen),
    dl,
    type.grund && node('p', { class: 'note' }, type.grund),
    c.frage &&
      node('p', { class: 'note' }, node('strong', {}, 'Frage zur Begutachtung'), node('br', {}), c.frage),
    button('link', { id: 'pocket' }, 'Ganzes Fach zeigen'),
  );
}

function show(id: string, side: Side = 'vorn', items?: Coin[]) {
  const c = book.get(id);
  if (!c) return;
  current = c;
  editing = false;
  detailItems = items ?? (results.includes(c) && view !== 'lists' ? results : [c]);
  const i = detailItems.indexOf(c);
  $('detailError').hidden = true;
  text('did', c.id);
  text('counter', i + 1 + ' von ' + detailItems.length);
  $('prev').disabled = i <= 0;
  $('next').disabled = i < 0 || i === detailItems.length - 1;
  const figures = imageSides.map((s) =>
    node('figure', {}, crop(c, s, true), node('figcaption', {}, 'Aufnahme ' + s)),
  );
  const evidence = node(
    'div',
    { class: 'evidence' },
    node('div', { class: 'photos' }, figures),
    node('div', { id: 'blattsicht' }),
    button('', { id: 'flip' }),
  );
  $('body').replaceChildren(node('div', { class: 'split' }, evidence, details(c)));
  showMap(c, photoFor(c, side) ? side : 'vorn');
  $('addCoin').onclick = () => addToList({ sicher: [c], moeglich: [] });
  $('edit').onclick = () => edit(c);
  $('pocket').onclick = () => {
    const fach = getAll().filter(
      (x) => x.album === c.album && x.blatt === c.blatt && x.reihe === c.reihe && x.fach === c.fach,
    );
    finder.orte('Ganzes Fach', { sicher: fach, moeglich: [] });
  };
  if (!$('detail').open) {
    document.body.append($('detail'));
    $('detail').showModal();
  } else if (!$('detail').contains(document.activeElement)) $('close').focus({ preventScroll: true });
  $('detail').scrollTop = 0;
}

function edit(c: Coin) {
  editing = true;
  $('prev').disabled = $('next').disabled = true;
  const form = node('form', { id: 'editor' }, node('h2', { id: 'name' }, 'Eintrag bearbeiten'));
  type Field = Exclude<keyof Editable, 'ausgewaehlt'>;
  type Control = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
  const inputs = new Map<Field, Control>();
  function field(key: Field, title: string, kind: readonly string[]): HTMLSelectElement;
  function field(key: Field, title: string, kind: 'textarea'): HTMLTextAreaElement;
  function field(
    key: Field,
    title: string,
    kind?: 'text' | 'number' | 'date',
    extra?: Attributes,
  ): HTMLInputElement;
  function field(
    key: Field,
    title: string,
    kind: string | readonly string[] = 'text',
    extra: Attributes = {},
  ): Control {
    const input =
      typeof kind !== 'string'
        ? node(
            'select',
            { name: key },
            kind.map((v) => new Option(v, v)),
          )
        : kind === 'textarea'
          ? node('textarea', { name: key, rows: 3, maxlength: 2000 })
          : node('input', { type: kind, name: key, maxlength: 2000, ...extra });
    inputs.set(key, input);
    input.value = String(c[key] ?? '');
    form.append(
      node('label', { class: kind === 'textarea' || key === 'wertQuelle' ? 'wide' : '' }, title, input),
    );
    return input;
  }
  const type = field('typ', 'Münztyp', []);
  for (const [id, t] of [...types].sort((a, b) => byName(a[1].name, b[1].name))) {
    type.add(new Option(t.name + ' · ' + id, id));
  }
  type.value = c.typ;
  type.required = true;
  const certainty = field('typSicher', 'Bestimmung', []);
  certainty.add(new Option('Unsicher', 'false'));
  certainty.add(new Option('Bestätigt', 'true'));
  certainty.value = String(c.typSicher);
  const preview = node('div', { class: 'wide', 'aria-live': 'polite' }, coinSeries(c));
  form.append(preview);
  const updatePreview = () =>
    preview.replaceChildren(seriesLine(types.get(type.value), certainty.value === 'true'));
  type.onchange = () => {
    certainty.value = 'false';
    updatePreview();
  };
  certainty.onchange = updatePreview;
  field('land', 'Land');
  field('paarung', 'Zuordnung der Gegenansicht').required = true;
  field('einschaetzung', 'Einschätzung', priorities);
  field('praegestaette', 'Prägestätte');
  const y = field('jahr', 'Jahr', 'number', { min: 1, max: 3000 });
  const status = field('jahrStatus', 'Jahrgang', yearStates);
  y.oninput = () => {
    if (!y.value) status.value = 'offen';
    else if (status.value === 'offen') status.value = 'vermutet';
  };
  field('erhaltung', 'Erhaltung').required = true;
  field('praegequalitaet', 'Prägequalität').required = true;
  field('beobachtung', 'Beobachtung', 'textarea');
  field('pruefen', 'Prüfauftrag', 'textarea');
  field('frage', 'Frage zur Begutachtung', 'textarea').value = drafts.get(c.id) ?? c.frage ?? '';
  form.append(node('h3', { class: 'wide' }, 'Eigene Wertspanne'));
  const lo = field('wertMin', 'Von (EUR)', 'number', { min: 0, step: '0.01' });
  const hi = field('wertMax', 'Bis (EUR)', 'number', { min: 0, step: '0.01' });
  const src = field('wertQuelle', 'Quelle oder Beleg');
  const date = field('wertStand', 'Stand', 'date');
  const err = node('p', { class: 'wide alert', role: 'alert' });
  const submit = node('button', { class: 'solid', type: 'submit' }, 'Änderungen speichern');
  const cancel = button('link', {}, 'Abbrechen');
  form.append(err, node('div', { class: 'wide actions' }, cancel, submit));
  cancel.onclick = () => show(c.id);
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (Boolean(y.value) === (status.value === 'offen')) {
      err.textContent =
        'Ein offener Jahrgang bleibt leer. Für abgelesene oder vermutete Jahrgänge ist die Zahl erforderlich.';
      return;
    }
    if (
      (lo.value || hi.value) &&
      (!lo.value || !hi.value || lo.valueAsNumber > hi.valueAsNumber || !src.value.trim() || !date.value)
    ) {
      err.textContent =
        'Bitte eine gültige Spanne sowie Quelle und Datum angeben. Für einen Einzelwert beide Beträge gleich setzen.';
      return;
    }
    const patch: Partial<Editable> = {};
    function update<K extends Field>(key: K, value: Editable[K]) {
      if (value !== c[key]) patch[key] = value;
    }
    for (const [key, input] of inputs) {
      const value = input.value.trim();
      if (key === 'typSicher') update(key, value === 'true');
      else if (key === 'jahr' || key === 'wertMin' || key === 'wertMax') {
        if (input instanceof HTMLInputElement) update(key, value ? input.valueAsNumber : null);
      } else if (key === 'jahrStatus') {
        const state = yearStates.find((option) => option === value);
        if (state) update(key, state);
      } else if (key === 'einschaetzung') {
        const priority = priorities.find((option) => option === value);
        if (priority) update(key, priority);
      } else update(key, value);
    }
    submit.disabled = true;
    try {
      await save(c.id, patch);
      if (Object.hasOwn(patch, 'frage')) drafts.delete(c.id);
      if ($('detail').open && current === c) show(c.id, 'vorn', detailItems);
      updateHeader();
      tell('Änderungen gespeichert');
    } catch (error) {
      report(error);
    } finally {
      submit.disabled = false;
    }
  };
  $('body').querySelector('.details')?.replaceChildren(form);
  type.focus({ preventScroll: true });
  form.scrollIntoView({ block: 'start' });
}

function step(direction: number) {
  if (editing || !current) return;
  const c = detailItems[detailItems.indexOf(current) + direction];
  if (c) show(c.id, 'vorn', detailItems);
}

function closeDialog() {
  if (!editing || confirm('Bearbeitung abbrechen und ungespeicherte Eingaben verwerfen?'))
    $('detail').close();
}

function question(c: Coin) {
  return (
    (drafts.get(c.id) ?? c.frage)?.trim() ||
    (c.typSicher && c.jahrStatus === 'abgelesen'
      ? 'Wie sind Erhaltung und Besonderheiten einzuschätzen? Welche Verkaufsspanne ist für vergleichbare Stücke belegt?'
      : 'Welcher Typ und Jahrgang lassen sich am Original bestätigen? Gibt es Hinweise auf eine seltene Variante?')
  );
}

async function flush(id: string) {
  clearTimeout(timers.get(id));
  timers.delete(id);
  const draft = drafts.get(id);
  if (draft === undefined) return;
  await save(id, { frage: draft.trim() });
  if (drafts.get(id) === draft) {
    drafts.delete(id);
    tell('Frage gespeichert');
  }
}

async function finishWrites() {
  if (writing) throw new Error('Die Auswahl wird gerade gespeichert. Bitte kurz warten.');
  await Promise.all([...drafts.keys()].map(flush));
  await Promise.all(saves.values());
}

function renderList(slice: Coin[]) {
  const size = results.length;
  $('clearPicks').disabled = $('print').disabled = $('expertCSV').disabled = !size;
  const n = getAll().filter((c) => notable(c) && !c.ausgewaehlt).length;
  $('suggest').disabled = !n;
  text('suggest', 'Auffällige Stücke hinzufügen (' + n + ')');
  text(
    'selectionInfo',
    size
      ? count(size) +
          ' ausgewählt. Fragen kannst du direkt bearbeiten. Leere Felder erhalten einen Vorschlag für den Export.'
      : 'Im Vergleich Stücke ankreuzen oder auffällige Münzen hier übernehmen.',
  );
  $('list').replaceChildren(
    ...slice.map((c) => {
      const input = node('textarea', { rows: 3, maxlength: 2000, 'aria-label': 'Frage zu ' + c.id });
      input.value = drafts.get(c.id) ?? question(c);
      input.oninput = () => {
        drafts.set(c.id, input.value);
        clearTimeout(timers.get(c.id));
        timers.set(
          c.id,
          setTimeout(() => flush(c.id).catch(report), 600),
        );
      };
      input.onblur = () => flush(c.id).catch(report);
      return node(
        'article',
        { class: 'specimen' },
        node('div', { class: 'portrait' }, pictureButton(c, 'duo'), node('small', {}, c.paarung)),
        node(
          'div',
          { class: 'report' },
          span('id', c.id),
          node('h3', {}, label(c)),
          coinSeries(c),
          $('includePlace').checked && span('place', locationText(c)),
          node('p', {}, c.beobachtung),
          node('label', {}, 'Frage zur Begutachtung', input),
        ),
        button('link remove', { 'data-remove': c.id }, 'Entfernen'),
      );
    }),
  );
}

// Render only the selected crops into print canvases, so the PDF cannot contain
// a full source album photo hidden behind a circular CSS mask.
function printPhoto(c: Coin, side: Side, queue: PrintQueue) {
  const p = photoFor(c, side);
  const coords = c[side];
  if (!p || !coords) return span('muted', 'Kein Foto');
  const canvas = node('canvas', { width: 336, height: 336 });
  const tasks = queue.get(p) ?? [];
  queue.set(p, tasks);
  tasks.push((img) => {
    const [x, y, d, a = 0] = coords,
      w = canvas.width,
      ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Druckbild konnte nicht erstellt werden.');
    ctx.translate(w / 2, w / 2);
    ctx.rotate((a * Math.PI) / 180);
    ctx.scale(w / d, w / d);
    ctx.beginPath();
    ctx.arc(0, 0, d * 0.5, 0, Math.PI * 2);
    ctx.clip();
    ctx.drawImage(img, -x, -y);
  });
  return canvas;
}

async function printList() {
  await finishWrites();
  const list = selected().sort(seat);
  if (!list.length) return;
  const photosToLoad: PrintQueue = new Map(),
    include = $('includePlace').checked;
  const paper = $('paper');
  $('print').disabled = true;
  text('print', 'Fotos laden …');
  try {
    paper.replaceChildren(
      node('h2', {}, 'Münzen zur Begutachtung'),
      node(
        'p',
        {},
        count(list.length) + ' · ' + new Date().toLocaleDateString('de-AT') + ' · ? bedeutet unsicher',
      ),
      ...list.map((c) =>
        node(
          'article',
          { class: 'specimen' },
          node(
            'div',
            { class: 'portrait' },
            node(
              'div',
              { class: 'duo' },
              imageSides.map((side) => printPhoto(c, side, photosToLoad)),
            ),
            node('small', {}, c.paarung),
          ),
          node(
            'div',
            { class: 'report' },
            span('id', [c.id, c.land].filter(Boolean).join(' · ')),
            node('h3', {}, label(c)),
            coinSeries(c),
            include && span('place', locationText(c)),
            node('p', {}, [c.erhaltung, c.beobachtung].filter(Boolean).join(' · ')),
            node('p', { class: 'printq' }, question(c)),
          ),
        ),
      ),
    );
    // Decode one original at a time even for a list spanning many albums.
    for (const [p, draws] of photosToLoad) {
      const img = new Image();
      img.src = p.url;
      await img.decode();
      draws.forEach((draw) => draw(img));
    }
    const before = document.title;
    document.title = 'Münzen zur Begutachtung';
    paper.classList.add('ready');
    window.addEventListener(
      'afterprint',
      () => {
        paper.classList.remove('ready');
        paper.replaceChildren();
        document.title = before;
      },
      { once: true },
    );
    window.print();
  } catch {
    paper.classList.remove('ready');
    paper.replaceChildren();
    throw new Error(
      'Die Druckansicht konnte nicht vollständig geladen werden. Bitte Fotos und Verbindung prüfen.',
    );
  } finally {
    text('print', 'Drucken / PDF');
    $('print').disabled = false;
  }
}

function csvCell(value: CsvCell) {
  const s = String(value ?? '');
  return '"' + (/^[\s\u0000-\u001f]*[=+@-]/.test(s) ? "'" : '') + s.replaceAll('"', '""') + '"';
}

async function download(expert: boolean) {
  await finishWrites();
  const places = $('includePlace').checked;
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
          'Begutachtung',
          'Frage',
        ],
      ];
  const items = expert ? selected().sort(seat) : results;
  for (const c of items) {
    const t = types.get(c.typ);
    const info = valuation(c);
    const issue = seriesInfo(t, c.typSicher);
    const references = [issue.text, issue.links[0].url, issue.links[1]?.url];
    rows.push(
      expert
        ? [
            c.id,
            c.land,
            title(c),
            ...references,
            c.jahr,
            c.jahrStatus,
            c.praegestaette,
            c.erhaltung,
            c.beobachtung,
            c.paarung,
            question(c),
            ...(places ? [locationText(c)] : []),
          ]
        : [
            c.id,
            c.album,
            albums.get(c.album)?.name,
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
            guidePrice(c)?.toFixed(2).replace('.', ','),
            c.wertMin?.toFixed(2).replace('.', ','),
            c.wertMax?.toFixed(2).replace('.', ','),
            c.wertQuelle,
            c.wertStand,
            c.ausgewaehlt ? 'ja' : 'nein',
            c.frage,
          ],
    );
  }
  const csv = rows.map((row) => row.map(csvCell).join(';')).join('\r\n');
  const url = URL.createObjectURL(new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' }));
  const link = node('a', {
    href: url,
    download: (expert ? 'Begutachtung' : 'Münzindex') + '-' + items.length + '.csv',
  });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function events() {
  $('seriesSearch').oninput = renderSeries;
  $('locations').onclick = () =>
    finder.orte($('q').value.trim() || 'Standorte', { sicher: results, moeglich: possible });
  $('addMatches').onclick = () => addToList({ sicher: results, moeglich: possible });
  $('filters').onclick = () => {
    const open = $('filters').getAttribute('aria-expanded') === 'true';
    $('filters').setAttribute('aria-expanded', String(!open));
  };
  document.addEventListener('click', (event) => {
    if (!(event.target instanceof Element)) return;
    const el = event.target.closest('button');
    if (!el) return;
    const { view: target, id, side, remove } = el.dataset;
    const nextView = views.find((v) => v === target);
    if (nextView) route(nextView);
    if (id)
      show(
        id,
        imageSides.find((value) => value === side),
      );
    const coin = remove && book.get(remove);
    if (coin) changeSelection([coin], false);
  });
  document.addEventListener('change', (e) => {
    if (!(e.target instanceof HTMLInputElement)) return;
    const id = e.target.dataset.pick;
    const coin = id && book.get(id);
    if (coin) changeSelection([coin], e.target.checked);
  });
  for (const id of [...fields, 'priced', 'rarity', 'sort']) {
    $(id).oninput = () => {
      if (id === 'box') {
        fillSheets();
        updateHeader();
      }
      filter();
    };
  }
  $('reset').onclick = () => {
    resetFilters();
    updateHeader();
    filter();
  };
  $('pickall').onclick = () =>
    changeSelection(
      results.filter((c) => !c.ausgewaehlt),
      true,
    );
  $('suggest').onclick = () =>
    changeSelection(
      getAll().filter((c) => notable(c) && !c.ausgewaehlt),
      true,
    );
  $('clearPicks').onclick = () => {
    if (confirm('Die gesamte Auswahl leeren? Deine Fragen bleiben gespeichert.'))
      changeSelection(selected(), false);
  };
  $('includePlace').onchange = () => filter(false);
  $('export').onclick = () => download(false).catch(report);
  $('expertCSV').onclick = () => download(true).catch(report);
  $('print').onclick = () => printList().catch(report);
  $('pagePrev').onclick = () => changePage(page - 1);
  $('pageNext').onclick = () => changePage(page + 1);
  $('page').onchange = () => changePage($('page').selectedIndex);
  $('sheetId').onchange = () => renderSheet($('sheetId').selectedIndex);
  $('sheetPrev').onclick = () => renderSheet($('sheetId').selectedIndex - 1);
  $('sheetNext').onclick = () => renderSheet($('sheetId').selectedIndex + 1);
  $('prev').onclick = () => step(-1);
  $('next').onclick = () => step(1);
  $('close').onclick = closeDialog;
  $('detail').oncancel = (e) => {
    e.preventDefault();
    closeDialog();
  };
  if (!('closedBy' in HTMLDialogElement.prototype)) {
    const outside = (e: PointerEvent) => {
      const rect = $('detail').getBoundingClientRect();
      return (
        e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom
      );
    };
    let startedOutside = false;
    $('detail').onpointerdown = (e) => {
      startedOutside = outside(e);
    };
    $('detail').onpointerup = (e) => {
      if (startedOutside && outside(e)) closeDialog();
      startedOutside = false;
    };
  }
  $('detail').onkeydown = (e) => {
    if (e.target instanceof HTMLInputElement) return;
    if (e.key === 'ArrowRight') step(1);
    if (e.key === 'ArrowLeft') step(-1);
  };
  $('detail').onclose = () => {
    editing = false;
    // Beim reinen Betrachten bleibt der auslösende Knopf für die native Fokusrückgabe erhalten.
    if (detailChanged) {
      document.querySelectorAll<HTMLDialogElement>('dialog.fundorte[open]').forEach((d) => d.close());
      if (view === 'lists') lists.oeffnen();
      else if (view === 'series') renderSeries();
      else filter(false);
    }
    detailChanged = false;
  };
  window.addEventListener('beforeunload', (event) => {
    if (saves.size || drafts.size || editing || writing) {
      event.preventDefault();
      event.returnValue = true;
    }
  });
}

async function initialize() {
  $('reload').onclick = () => location.reload();
  for (let i = 0; i < 8; i++) {
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('transform', 'rotate(' + 45 * i + ' 20 20)');
    path.setAttribute('d', 'M20 17Q15 15 20 8Q25 15 20 17Z');
    $('flower').append(path);
  }
  for (const value of priorities) $('rating').add(new Option(value, value));
  await loadCollection();
  events();
  $('loading').hidden = true;
  $('welcome').hidden = !!book.size;
  if (book.size) {
    $('hero').hidden = false;
    route('compare');
  } else
    document.querySelectorAll<HTMLButtonElement>('nav button').forEach((el) => {
      el.disabled = true;
    });
}

let generation = 0;
async function loadCollection(refresh = false) {
  const request = ++generation;
  const response = await fetch('/api/bestand', { cache: 'no-store' });
  if (!response.ok) throw new Error('Die Sammlung konnte nicht geladen werden.');
  const data: Collection = await response.json();
  if (request !== generation || (refresh && view !== 'lists')) return;
  const box = $('box').value,
    typ = $('typ').value,
    blatt = $('blatt').value;
  types.clear();
  albums.clear();
  photos.clear();
  serienNamen.clear();
  sheetGroups.length = 0;
  for (const [id, t] of Object.entries(data.ausgaben)) types.set(id, t);
  for (const [id, a] of Object.entries(data.alben)) albums.set(id, a);
  for (const [id, p] of Object.entries(data.fotos)) {
    const url = new URL(p.url, location.origin);
    if (url.origin !== location.origin) continue;
    const preview = p.vorschau ? new URL(p.vorschau, location.origin) : url;
    photos.set(id, {
      ...p,
      url: url.href,
      vorschau: preview.origin === location.origin ? preview.href : url.href,
    });
  }
  const present = new Set(data.muenzen.map((c) => c.id));
  for (const id of book.keys()) {
    if (!present.has(id)) {
      book.delete(id);
      index.delete(id);
      searchText.delete(id);
    }
  }
  for (const coin of data.muenzen) {
    const older = book.get(coin.id);
    remember(older && (saves.has(coin.id) || older.version > coin.version) ? older : coin);
  }
  $('box').length = $('typ').length = 1;
  for (const key of albums.keys()) $('box').add(new Option(albumText(key), key));
  for (const [id, t] of types) $('typ').add(new Option(t.name, id));
  $('links').replaceChildren(
    ...[...types]
      .sort(([, a], [, b]) => byName(a.name, b.name))
      .map(([id, t]) =>
        node(
          'article',
          {},
          node('strong', {}, [t.name, t.material].filter(Boolean).join(' · ')),
          seriesLine(t),
          seriesNotes(id, t, 'Jahrgänge und Varianten'),
        ),
      ),
  );
  $('valueSources').replaceChildren(
    'Stand ' + asOf + ' · ',
    source(bankUrl, 'OeNB'),
    ' · Ergänzende Richtwerte aus den verlinkten Numista-Tabellen, soweit in SEK umgerechnet mit ',
    source(fxUrl, 'EZB-Kurs vom 23.12.2026'),
    ' (11,2235 SEK je Euro). Eigene Katalogdaten haben Vorrang.',
  );
  groupPhotos();
  $('box').value = box;
  $('typ').value = typ;
  fillSheets();
  $('blatt').value = blatt;
  if (refresh) {
    updateHeader();
    refreshPicks();
  }
}
initialize().catch((e) => {
  $('loading').hidden = true;
  report(e);
});
