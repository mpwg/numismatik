// SPDX-License-Identifier: AGPL-3.0-or-later

import { ausschnitt } from './ausschnitt.js';
import { renderExport } from './exportseite.js';
import { vergleichBetrag } from './vergleich.js';
import {
  api, isCoin, isIssue, readCatalog, readStart, readStartImages, record, RequestError, session,
  pageSize, type StartPage, type StartImages,
} from './api.js';
import { katalog, type Auswahl } from './katalog.js';
import { renderAlben } from './alben.js';
import { renderSammlung } from './sammlung.js';
import { renderStatistik } from './statistik.js';
import { renderStueckfotos } from './stueckfotos.js';
import { checklisten } from './listen.js';
import { node, button, span, type Attributes, type Content } from './dom.js';
import { amount, asOf, bankUrl, fxUrl, perPiece, seriesFor, seriesLine } from './werte.js';

import {
  bewertung,
  conflict,
  csv,
  frage,
  korrektur,
  imageSides,
  ortFilter,
  priorities,
  pruefen,
  seat,
  standort as locationText,
  suchindex,
  titel,
  year,
  yearStates,
  type Album,
  type Coin,
  type CoinType,
  type Collection,
  type Editable,
  type Photo,
  type Side,
} from './export.js';
import {
  address,
  coinPath,
  destination,
  fieldIds,
  fields,
  mountNavigation,
  paths,
  reviewCount,
  type Role,
  type View,
} from './navigation.js';

interface Member {
  c: Coin;
  shot: Coin;
  side: Side;
}

interface SheetGroup {
  id: string;
  title: string;
  pictures: { p: Photo; members: Member[] }[];
}

type PrintQueue = Map<Photo, ((img: HTMLImageElement) => void)[]>;
type FirstImages = Promise<StartImages | null>;
type Controls = Record<'q' | 'seriesReview' | 'seriesSearch' | 'priced' | 'includePlace', HTMLInputElement> &
  Record<
    'box' | 'area' | 'blatt' | 'typ' | 'rating' | 'status' | 'reason' | 'sort' | 'rarity' | 'page' | 'sheetId',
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
  > & { back: HTMLAnchorElement; detail: HTMLDialogElement; cover: HTMLImageElement };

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
const sheetGroups: SheetGroup[] = [];
let collection: Collection;
let search: ReturnType<typeof suchindex>;
let firstPage: StartPage | undefined;
const byName = new Intl.Collator('de', { numeric: true }).compare;
const money = new Intl.NumberFormat('de-AT', { style: 'currency', currency: 'EUR' });
let canEdit = false;
let typing = false;
let pageTitle = '';
let role: Role = 'lesen';
let highlighted: { view: View; label: string } | undefined;

let returnTo = '';
let view: View = 'coins',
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
const albumText = (key: string | null) =>
  key ? [key, albums.get(key)?.name].filter(Boolean).join(' · ') : 'Lose';
const title = (c: Coin) => titel(c, types.get(c.typ));
const label = (c: Coin) => title(c) + ' · ' + year(c);
const rating = (c: Coin) =>
  span('tag ' + (c.einschaetzung === priorities[3] ? '' : 'alert'), c.einschaetzung);
const valuation = (c: Coin) => bewertung(c, types.get(c.typ)).info;
const check = (c: Coin) => pruefen(c, search.priority(c));
const notable = (c: Coin) => priorities.slice(0, 2).includes(c.einschaetzung);
const file = (c: Coin, s: Side) => (s === 'vorn' ? c.fotoVorn : c.fotoHinten);
const getAll = () => [...book.values()];
const selected = () => getAll().filter((c) => c.ausgewaehlt);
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

const guidePrice = (c: Coin) => search.guidePrice(c);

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

function image(p: Photo, alt: string, eager: boolean) {
  const img = node('img', {
    alt,
    loading: eager ? 'eager' : 'lazy',
    decoding: 'async',
    src: p.vorschau,
  });
  img.addEventListener('error', () => {
    const host = img.closest('.sheet,.map');
    if (host) host.replaceChildren(span('missing', 'Foto fehlt'));
    else img.replaceWith(span('missing', 'Foto fehlt'));
  });
  return img;
}

// Die sichtbare Fläche ist der Münzkreis. Das stark vergrößerte, versetzte
// Blatt dahinter wäre für natives Lazy Loading häufig schon im Sichtbereich.
function crop(c: Coin, side: Side, large = false, firstImages?: FirstImages) {
  const p = photoFor(c, side);
  const coords = c[side];
  if (!p || !coords) return span('crop', span('missing', 'Kein Foto'));
  const [x, y, d, a = 0] = coords,
    size = d * (large ? 1.07 : 0.93);
  const host = span('crop');
  const loadSheet = () => {
    const img = image(p, c.id + ' · ' + side, true);
    Object.assign(img.style, {
      aspectRatio: p.breite + ' / ' + p.hoehe,
      width: (100 * p.breite) / size + '%',
      left: 50 - (100 * x) / size + '%',
      top: 50 - (100 * y) / size + '%',
      transformOrigin: (100 * x) / p.breite + '% ' + (100 * y) / p.hoehe + '%',
      transform: 'rotate(' + a + 'deg)',
    });
    host.replaceChildren(img);
  };
  const load = (jpeg?: string) => {
    const key = side === 'vorn' ? c.miniVorn : c.miniHinten;
    if (large || (!jpeg && key !== true)) return loadSheet();
    const img = node('img', { alt: c.id + ' · ' + side, decoding: 'async' });
    Object.assign(img.style, {
      inset: '0',
      width: '100%',
      height: '100%',
      transformOrigin: 'center',
      transform: 'rotate(' + a + 'deg)',
    });
    img.addEventListener('error', jpeg ? () => load() : loadSheet, { once: true });
    img.src = jpeg ? 'data:image/jpeg;base64,' + jpeg : '/api/v1/miniaturen/' + encodeURIComponent(c.id) + '-' + side;
    host.replaceChildren(img);
  };
  if (firstImages) {
    const version = c.version;
    void firstImages.then(data => {
      if (!host.isConnected) return;
      const current = data?.versionen[c.id] === version && c.version === version;
      load(current ? data.bilder[c.id + '-' + side] : undefined);
    });
  } else if (large || typeof IntersectionObserver === 'undefined') load();
  else {
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        observer.disconnect();
        load();
      }
    }, { rootMargin: '160px 0px' });
    observer.observe(host);
  }
  return host;
}

function coinLink(c: Coin, cls: string, attrs: Attributes, ...parts: Content[]) {
  return node('a', { class: cls, href: coinPath(c.id), 'data-id': c.id, ...attrs }, ...parts);
}

function photoLink(p: Photo, label: string) {
  return node('a', { href: '/fotos/' + encodeURIComponent(p.id) }, label);
}

function pin(c: Coin, side: Side, active = false) {
  const p = photoFor(c, side);
  const coords = c[side];
  if (!p || !coords) return null;
  const [x, y, d] = coords;
  const caption = c.id + ' · ' + locationText(c) + ' · ' + side;
  const marker = active
    ? node('span', { id: 'spot' })
    : coinLink(c, 'pin', { 'data-side': side, title: caption, 'aria-label': caption });
  Object.assign(marker.style, {
    width: (100 * d) / p.breite + '%',
    left: (100 * x) / p.breite + '%',
    top: (100 * y) / p.hoehe + '%',
  });
  return marker;
}

const finder = katalog({
  coins: getAll,
  get index() {
    return search.index;
  },
  types,
  seat,
  albumText,
  locationText,
  label,
  photoFor,
  image,
  crop,
  pin,
  schreiben: () => canEdit,
  add: addToList,
  mitBestand(aktion) {
    if (single && current) void withCatalog(current, aktion);
    else aktion();
  },
  open: (c, gruppe) => {
    // Ein bereits geöffnetes Münzdetail liegt unter der Standortübersicht.
    if ($('detail').open) topDialog()?.close();
    openDetail(c.id, 'vorn', gruppe);
  },
});
const lists = checklisten($('lists'), {
  schreiben: () => canEdit,
  angezeigt(name, ids) {
    results = ids.flatMap((id) => book.get(id) ?? []);
    pageTitle = name + ' · Münzarchiv';
    if (!$('detail').open) document.title = pageTitle;
  },
  aktualisieren: (aktuell) => loadCollection(true, aktuell),
  zeile(id) {
    const coin = book.get(id);
    if (!coin) return span('note', id + ' · Bestand bitte neu laden');
    const row = finder.zeile(coin);
    return coinLink(coin, row.className, {}, [...row.childNodes]);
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

function renderSeries() {
  const groups = search.serien($('seriesSearch').value)
    .map(g => $('seriesReview').checked
      ? { ...g, sicher: g.sicher.filter(check), moeglich: g.moeglich.filter(check) } : g)
    .filter(g => g.sicher.length || g.moeglich.length);
  const rows = groups
    .filter((g) => g.serie)
    .sort((a, b) => byName(a.serie, b.serie))
    .map((g) => finder.uebersicht(g.serie, g));
  text(
    'seriesCount',
    (rows.length === 1 ? '1 Serie' : rows.length + ' Serien') + ' · Die Jahrgänge öffnen die Fundorte.',
  );
  const unknown = groups.find((g) => !g.serie);
  if (unknown) rows.push(finder.uebersicht('Serie noch unbestimmt', unknown));
  if (rows.length === 1 && $('seriesSearch').value.trim()) rows[0].open = true;
  $('seriesResults').replaceChildren(...rows);
}

function picker(c: Coin) {
  if (!canEdit) return c.ausgewaehlt ? span('picker', '✓', span('', 'Zur Begutachtung')) : span('');
  return node(
    'label',
    { class: 'picker' },
    node('input', {
      type: 'checkbox',
      checked: c.ausgewaehlt,
      disabled: !!firstPage,
      'data-pick': c.id,
      'aria-label': c.id + ' zur Begutachtung',
    }),
    span('', 'Zur Begutachtung'),
  );
}

function pictureButton(c: Coin, cls = 'pair', firstImages?: FirstImages) {
  return coinLink(
    c,
    cls,
    { 'aria-label': 'Fotos und Details für ' + c.id },
    imageSides.map((s) => crop(c, s, false, firstImages)),
  );
}

function valueHint(c: Coin) {
  const hint = valuation(c)?.hint;
  return hint ? span('hint', hint) : null;
}

function row(c: Coin, firstImages?: FirstImages) {
  return node(
    'article',
    { class: 'line' },
    picker(c),
    pictureButton(c, 'pair', firstImages),
    node(
      'div',
      { class: 'entry' },
      coinLink(
        c,
        '',
        {},
        span('id', c.id),
        node('strong', {}, label(c)),
        span('place', [c.land, locationText(c)].filter(Boolean).join(' · ')),
      ),
      coinSeries(c),
    ),
    coinLink(
      c,
      'observ',
      {},
      rating(c),
      valueHint(c),
      c.erhaltung && span('quality', c.erhaltung),
      !!c.neueFotos && span('tag', c.neueFotos === 1 ? 'Neues Foto' : c.neueFotos + ' neue Fotos'),
      view === 'check' && c.fotoAuftraege && span('comment', c.fotoAuftraege.join(' · ')),
      span('comment', view === 'check' ? c.pruefen || c.beobachtung : c.beobachtung),
    ),
    node(
      'div',
      { class: 'money' },
      priceInfo(c),
      coinLink(c, '', { 'aria-label': 'Details zu ' + c.id }, 'Details ↗'),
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
    coinLink(
      c,
      'info',
      {},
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

function updateHeader() {
  const key = $('catalog').hidden ? '' : $('box').value;
  if (view === 'coins') {
    const workspace = $('workspace');
    workspace.hidden = !!key;
    $('hero').hidden = !key;
    if (!key) {
      renderSammlung(workspace, collection, {
        schreiben: canEdit, pruefen: check, crop: coin => crop(coin, 'vorn'),
        serien: search.serien('').filter(g => g.serie).length,
      });
      return;
    }
  }
  const all = getAll().filter((c) => !key || ortFilter(c.album) === key);
  const album = key && key !== 'lose' ? albums.get(key === ':lose' ? 'lose' : key) : null;
  const pockets = new Set(
    all.filter((c) => c.fach != null).map((c) => JSON.stringify([c.album, c.bereich, c.reihe, c.fach])),
  ).size;
  const pages = new Set(all.map((c) => c.bereich).filter(Boolean)).size;
  const cover = album?.einband && photos.get(album.einband);
  const frame = $('cover').parentElement;
  if (frame) frame.hidden = !cover;
  if (cover && $('cover').src !== cover.vorschau) $('cover').src = cover.vorschau;
  text(
    'albumName',
    album ? [album.art, album.id, album.land].filter(Boolean).join(' · ') : 'Bestandsübersicht',
  );
  const title = view === 'check' ? 'Zu prüfen' : view === 'series' ? 'Serien' :
    view === 'expert' ? 'Begutachtung' : view === 'lists' ? 'Checklisten' : '';
  $('heading').replaceChildren(
    title || (album
      ? node('a', { href: '/aufbewahrung/' + encodeURIComponent(album.id) }, album.name)
      : key === 'lose'
        ? 'Lose Münzen'
        : view === 'coins'
          ? 'Münzbestand'
          : 'Münzsammlung'),
  );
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

// Münzdialoge wechseln die Adresse ohne einen neuen Seitenaufruf.
// Die Navigation nur bei einem Ansichtswechsel neu aufbauen, nicht bei jedem Filter.
function highlight(target: View) {
  if (target !== highlighted?.view) {
    highlighted = { view: target, label: mountNavigation(role, paths[target]) };
    if (!firstPage) reviewCount(selected().length);
  }
  return highlighted.label;
}

function refreshPicks() {
  const n = selected().length;
  reviewCount(n);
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

function comparisonRows(slice: Coin[], images?: FirstImages) {
  const titles = [
    'Wahl',
    'Beide Seiten',
    'Münze und Fundort',
    view === 'check' ? 'Offene Prüfung' : 'Fotoeindruck und Besonderheiten',
    'Sammlerwert',
  ];
  $('comparison').replaceChildren(
    node('div', { class: 'line labels' }, titles.map((t) => span('', t))),
    ...slice.map((c, i) => row(c, i < 4 ? images : undefined)),
  );
}

function exportZiel() {
  return address('export', { ...parameters(), ansicht: view === 'coins' ? '' : view }, page);
}

function exportLink() {
  const link = document.querySelector<HTMLAnchorElement>('#archive-nav a[data-export]');
  if (link && !$('catalog').hidden) link.href = exportZiel();
}

function renderPage(previous?: readonly Coin[]) {
  fillPages();
  const slice = results.slice(page * pageSize, (page + 1) * pageSize);
  if (view === 'expert') {
    renderList(slice);
  } else {
    $('grid').replaceChildren();
    if (view === 'all' || !slice.length) $('comparison').replaceChildren();
    else if (previous?.length !== slice.length || !slice.every((c, i) => c === previous[i]))
      comparisonRows(slice);
    if (view === 'all') $('grid').append(...slice.map(card));
    $('empty').hidden = !!results.length || !!possible.length;
    $('locations').disabled = $('addMatches').disabled = !results.length && !possible.length;
    $('export').disabled = !results.length;
    exportLink();
    text(
      'hits',
      (results.length ? count(results.length) : 'Kein bestätigtes Stück') +
        (possible.length ? ' · ' + possible.length + ' zu prüfen' : '') +
        (results.length
          ? ' · ' + results.filter((c) => c.wertMin != null || guidePrice(c) != null).length + ' mit Sammlerwert'
          : ''),
    );
  }
  refreshPicks();
}

function filter(reset = true, previous?: readonly Coin[]) {
  if (reset) page = 0;
  if (view === 'expert') results = selected().sort(seat);
  else if (!$('catalog').hidden) {
    const params = parameters();
    $('reset').hidden = !Object.values(params).some(Boolean);
    const q = params.q;
    const views = [['coins', 'Liste'], ['all', 'Fotos'], ['compare', 'Vergleich']] as const;
    const shared = { ...params, grund: '' };
    $('list-views').replaceChildren(...views.map(([key, title]) =>
      node('a', { href: address(key, shared), 'aria-current': view === key && 'page' }, title)));
    $('list-views').hidden = view === 'check';
    const active = ['aufbewahrung', 'blatt', 'bereich', 'typ', 'einschaetzung', 'jahrstatus'].filter(
      (key) => params[key],
    ).length;
    text('filters', active ? 'Filter (' + active + ')' : 'Filter');
    $('everywhere').onclick = () => finder.orte(q.trim() || 'Gesamter Bestand', search.filtern({ q }));
    if (view === 'check') params.pruefliste = '1';
    const aus = search.filtern(params);
    results = aus.sicher;
    possible = aus.moeglich;
    $('everywhere').hidden = !(active || params.hinweis || $('priced').checked || view === 'check');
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
  } else return;
  renderPage(previous);
}

function parameters(): Record<string, string> {
  if (view === 'series') return { q: $('seriesSearch').value, pruefen: $('seriesReview').checked ? '1' : '' };
  if (view === 'pages') return { serie: $('sheetId').value };
  if (view === 'expert') return { standort: $('includePlace').checked ? '1' : '' };
  const params: Record<string, string> = {};
  for (const id of fieldIds) params[fields[id]] = $(id).value;
  if ($('priced').checked) params.wert = '1';
  return params;
}

function updateUrl(textInput = false) {
  const url = address(view, parameters(), page);
  if (url !== location.pathname + location.search) {
    if (textInput && typing) history.replaceState(null, '', url);
    else history.pushState(null, '', url);
  }
  typing = textInput;
}

function resetFilters(params = new URLSearchParams()) {
  for (const id of fieldIds) {
    const input = $(id);
    const value = id === 'reason' && view !== 'check' ? '' : params.get(fields[id]) ?? '';
    input.value = value;
    // Ein inzwischen entfernter Behälter darf nicht zu allen Treffern führen.
    if (value && !input.value && input instanceof HTMLSelectElement) {
      input.add(new Option('Unbekannt · ' + value, value));
      input.value = value;
    }
    if (id === 'box') fillSheets();
  }
  $('priced').checked = params.get('wert') === '1';
}

function fillSheets() {
  const key = $('box').value;
  const areas = Object.values(collection.bereiche)
    .filter((a) => !key || ortFilter(a.album) === key)
    .sort((a, b) => byName(a.album, b.album) || a.blatt - b.blatt);
  const ids = [...new Set(areas.map((a) => String(a.blatt)))].sort(byName);
  $('blatt').replaceChildren(new Option('Alle Blätter', ''), ...ids.map((b) => new Option('Blatt ' + b, b)));
  $('area').replaceChildren(
    new Option('Alle Bereiche', ''),
    ...areas.map(
      (a) =>
        new Option(
          [a.album, 'Blatt ' + a.blatt, a.name !== 'Blatt ' + a.blatt && a.name].filter(Boolean).join(' · '),
          a.id,
        ),
    ),
  );
}

function changePage(i: number) {
  page = i;
  renderPage();
  updateUrl();
  const target = view === 'expert' ? $('expert') : $('stats');
  target.scrollIntoView();
}

function groupPhotos() {
  const members = new Map<string, Member[]>(),
    groups = new Map<string, SheetGroup>();
  for (const c of getAll()) {
    for (const a of c.aufnahmen) {
      const shot = { ...c, ...a };
      for (const side of imageSides) {
        const photo = photoFor(shot, side);
        if (!photo) continue;
        const list = members.get(photo.id) ?? [];
        list.push({ c, shot, side });
        members.set(photo.id, list);
      }
    }
  }
  for (const p of photos.values()) {
    if (p.seite === 'einband' || !p.serie) continue;
    const key = p.serie;
    const group: SheetGroup = groups.get(key) ?? {
      id: key,
      title: [p.album && albumText(p.album), p.blatt && 'Blatt ' + p.blatt, key].filter(Boolean).join(' · '),
      pictures: [],
    };
    group.pictures.push({ p, members: members.get(p.id) || [] });
    groups.set(key, group);
  }
  sheetGroups.push(...[...groups.values()].sort((a, b) => byName(a.title, b.title)));
  $('sheetId').replaceChildren(...sheetGroups.map((g) => new Option(g.title, g.id)));
}

function renderSheet(i: number, navigate = true) {
  const group = sheetGroups[i];
  $('sheetPrev').disabled = i <= 0;
  $('sheetNext').disabled = i + 1 >= sheetGroups.length;
  if (!group) {
    $('sheetId').selectedIndex = -1;
    text('album', i < 0 ? 'Aufnahmeserie nicht gefunden.' : 'Noch keine Blattfotos vorhanden.');
    return;
  }
  $('sheetId').selectedIndex = i;
  if (navigate) updateUrl();
  const order = ['vorn', 'hinten', 'detail'];
  const coins = new Set<Coin>();
  $('album').replaceChildren(
    ...group.pictures
      .sort((a, b) => order.indexOf(a.p.seite) - order.indexOf(b.p.seite))
      .map(({ p, members }) => {
        const side = p.seite === 'vorn' ? 'Vorderansicht' : p.seite === 'hinten' ? 'Rückansicht' : 'Detail';
        const pins = members.map(({ c, shot, side }) => {
          coins.add(c);
          return pin(shot, side);
        });
        return node(
          'article',
          {},
          node('h3', {}, photoLink(p, side)),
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
        results.map((c) => node('li', {}, coinLink(c, 'link', {}, c.id + ' · ' + label(c)), coinSeries(c))),
      ),
    );
  }
}

function missing(message: string) {
  text('missingTitle', message);
  document.title = message + ' · Münzarchiv';
  $('missing').hidden = false;
  $('missingTitle').focus();
}

async function route(target: NonNullable<ReturnType<typeof destination>>) {
  if (firstPage) return;
  if (view === 'lists') lists.schliessen();
  view = target.view;
  const { params } = target;
  page = target.page;
  results = [];
  possible = [];
  typing = false;
  pageTitle = highlight(view) + ' · Münzarchiv';
  document.title = pageTitle;
  const workspace = $('workspace');
  workspace.replaceChildren();
  workspace.hidden = !['export', 'albums', 'reports'].includes(view);
  $('hero').hidden = !workspace.hidden;
  $('missing').hidden = true;
  $('welcome').hidden = !!book.size || !['coins', 'all', 'compare'].includes(view);
  $('catalog').hidden = !['all', 'compare', 'check', 'coins'].includes(view);
  $('series').hidden = view !== 'series';
  $('lists').hidden = view !== 'lists';
  $('guide').hidden = view !== 'values';
  $('sheets').hidden = view !== 'pages';
  $('expert').hidden = view !== 'expert';
  $('pages').hidden = true;
  $('intro').hidden = view !== 'compare';
  $('checktext').hidden = view !== 'check';
  for (const id of ['comparison', 'grid', 'list', 'album']) $(id).replaceChildren();
  if (!workspace.hidden) {
    const cover = (coin: Coin) => crop(coin, 'vorn');
    if (view === 'export') {
      const quelle = params.get('ansicht');
      const zurueck = quelle === 'check' || quelle === 'all' || quelle === 'compare' ? quelle : 'coins';
      const filter: Record<string, string> = {};
      for (const key of [...Object.values(fields), 'wert']) {
        const value = params.get(key);
        if (value && (key !== 'grund' || zurueck === 'check')) filter[key] = value;
      }
      const url = address(zurueck, filter, page);
      if (zurueck === 'check') filter.pruefliste = '1';
      renderExport(workspace, search.filtern(filter).sicher, getAll(), types, url, filter,
        items => download(false, items));
      return;
    }
    if (view === 'reports') renderStatistik(workspace, collection, params, id => openDetail(id), cover);
    if (view === 'albums') renderAlben(workspace, collection, params, {
      crop: cover, pruefen: check, serie: coin => search.index.get(coin.id)?.serie ?? '',
    });
    pageTitle = document.title = (workspace.querySelector('h1')?.textContent || 'Sammlung') + ' · Münzarchiv';
    return;
  }
  if (view === 'values') renderValues();
  if (view === 'pages') {
    if (!sheetGroups.length) groupPhotos();
    const serie = params.get('serie');
    renderSheet(serie ? sheetGroups.findIndex((g) => g.id === serie) : 0, false);
  } else if (view === 'series') {
    $('seriesSearch').value = params.get('q') ?? '';
    $('seriesReview').checked = params.get('pruefen') === '1';
    renderSeries();
  } else if (view === 'lists') {
    await lists.oeffnen(target.id, params.get('offen') === '1');
  } else {
    if (!$('catalog').hidden) resetFilters(params);
    $('includePlace').checked = params.get('standort') === '1';
    filter(false);
  }
  updateHeader();
}

function restoreFocus() {
  const id = history.state?.focus;
  if (!id) return;
  const link = Array.from(document.querySelectorAll<HTMLAnchorElement>('main a[data-id]')).find(
    (a) => a.dataset.id === id && a.getClientRects().length > 0,
  );
  if (!link) return;
  link.focus({ preventScroll: true });
  link.scrollIntoView({ block: 'nearest' });
}

// Suchkontext ausschließlich in den Verlauf dieses Tabs legen. Ein kopierter
// Münzlink hat keinen Rückverweis und öffnet nur das eine Exemplar.
function openDetail(id: string, side?: Side, items?: Coin[]) {
  if (!$('detail').open) {
    const from = location.pathname + location.search;
    history.replaceState({ focus: id }, '');
    history.pushState({ from }, '', coinPath(id));
  } else history.replaceState(history.state, '', coinPath(id));
  show(id, side, items);
}

function sourceView() {
  const source = history.state?.from;
  return source ? destination(new URL(source, location.origin)) : null;
}

async function restore() {
  const target = destination(new URL(location.href));
  if (!target) return missing('Seite nicht gefunden');
  if (target.view === 'coins' && target.id) {
    const id = target.id;
    // Nach abgelehntem Verwerfen muss das noch offene Formular erhalten bleiben.
    if ((editing || pendingPhoto()) && current?.id === id && $('detail').open) return;
    const url = location.href;
    let response;
    try {
      response = await readCoin(id);
    } catch (error) {
      if (url !== location.href) return;
      if (missingCoin(error)) return missing('Münze nicht gefunden');
      throw error;
    }
    if (url !== location.href) return;
    const { muenze, ausgabe } = response;
    const c = book.get(id);
    if (muenze.id !== id || !c) return missing('Münze nicht gefunden');
    applyCoin(c, muenze, ausgabe);
    const previous = sourceView();
    if (previous && $('hero').hidden && $('workspace').hidden) await route(previous);
    if (url !== location.href) return;
    if (location.search || location.hash) history.replaceState(history.state, '', coinPath(id));
    show(id);
    return;
  }
  if ($('detail').open) {
    if (pendingPhoto() || $('body').querySelector('#editor[inert]')) {
      history.forward();
      return;
    }
    if (editing && !confirm('Bearbeitung abbrechen und ungespeicherte Eingaben verwerfen?')) {
      history.forward();
      return;
    }
    editing = false;
    $('detail').close();
    highlight(view);
    exportLink();
    document.title = pageTitle;
    if (!detailChanged && returnTo === location.pathname + location.search && (!$('hero').hidden || !$('workspace').hidden)) {
      if (!document.activeElement?.closest('a[data-id], dialog[open]')) restoreFocus();
      return;
    }
    document.querySelectorAll<HTMLDialogElement>('dialog.fundorte[open]').forEach((d) => d.close());
  }
  detailChanged = false;
  await route(target);
  restoreFocus();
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
  feedbackTimer = window.setTimeout(() => {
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

function applyCoin(c: Coin, update: Coin, issue?: CoinType) {
  if (update.id !== c.id) throw new Error('Die Antwort gehört zu einem anderen Stück.');
  if (update.version < c.version) return;
  if (issue) {
    types.set(update.typ, issue);
    collection.ausgaben[update.typ] = issue;
  }
  if (update.version > c.version) detailChanged = true;
  Object.assign(c, { neueFotos: 0, fotoAuftraege: [] }, update);
  search.remember(c);
}

// Fragen und Auswahl nacheinander speichern. Das Formular bleibt an seine gelesene Version gebunden.
const saves = new Map<string, Promise<void>>(),
  drafts = new Map<string, string>(),
  timers = new Map<string, number>();
function save(id: string, fields: Partial<Editable>, version?: number) {
  const previous = saves.get(id) || Promise.resolve();
  const task = previous
    .catch(() => {})
    .then(async () => {
      const c = book.get(id);
      if (!c) throw new Error('Das Stück fehlt im Katalog.');
      const patch = korrektur(c, fields, version);
      if (!patch) return;
      try {
        const { muenze } = await api(coinPath(id), (v): v is { muenze: Coin } =>
          record(v) && isCoin(v.muenze) && v.muenze.id === id, 'PATCH', patch);
        applyCoin(c, muenze);
      } catch (error) {
        if (error instanceof RequestError && error.status === 409) throw new RequestError(conflict, 409);
        throw error;
      }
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
  const panel = $('body').querySelector<HTMLElement>('.sf');
  if (panel) panel.inert = true;
  document
    .querySelectorAll<HTMLInputElement | HTMLButtonElement>(
      '[data-pick], [data-remove], #pickall, #suggest, #clearPicks',
    )
    .forEach((el) => {
      el.disabled = true;
    });
  let confirmed = 0;
  try {
    for (const coin of coins) {
      if (coins.length > 5) tell(confirmed + ' von ' + coins.length + ' bestätigt …');
      await save(coin.id, { ausgewaehlt: chosen });
      confirmed++;
    }
    tell(chosen ? 'Zur Begutachtung vorgemerkt' : 'Auswahl aktualisiert');
  } catch (e) {
    if (coins.length === 1) report(e);
    else {
      tell('');
      const reason = e instanceof Error ? e.message : 'Speichern fehlgeschlagen.';
      report(
        new Error(
          confirmed + ' von ' + coins.length + ' bestätigt. Abbruch bei ' + coins[confirmed].id +
            '. Bitte lade die Auswahl zur Kontrolle neu. ' + reason,
        ),
      );
    }
  } finally {
    writing = false;
    const historyPanel = $('body').querySelector<HTMLElement>('.sf');
    if (historyPanel && current && $('detail').open) {
      historyPanel.inert = false;
      if (!pendingPhoto() && coins.includes(current)) bindPhotoHistory(historyPanel, current, 'vorn');
    }
    refreshPicks();
    if (view === 'expert' && !$('detail').open) {
      filter(false);
      history.replaceState(null, '', address(view, parameters(), page));
    }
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
      node('div', { class: 'map' }, image(p, 'Aufnahme · ' + side, true), pin(c, side, true)),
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

const vergleichFelder = [
  ['oenbMin','oenbMax','OeNB'], ['sammlerMin','sammlerMax','Sammler'], ['materialMin','materialMax','Material'],
] as const;

function valuePanel(c: Coin) {
  const info = valuation(c);
  const t = types.get(c.typ);
  const dl = node('dl', {});
  const add = (name: string, ...content: Content[]) =>
    dl.append(node('dt', {}, name), node('dd', {}, ...content));
  if (c.vergleichStand) {
    add('Preisvergleich', c.vergleichSerie || 'Je Stück', ' · ', outputDate(c.vergleichStand));
    for (const [von,bis,label] of vergleichFelder) {
      const a = c[von], b = c[bis];
      if (a != null && b != null) add(label, vergleichBetrag(a,b));
    }
    add('Grundlage',c.vergleichQuelle);
  }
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
  const serie = search.index.get(c.id)?.serie;
  const album = c.album && albums.get(c.album)?.art === 'Album' ? c.album : null;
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
    node(
      'p',
      { class: 'detail-ort' },
      'Aktuell · ',
      c.album
        ? node(
            'a',
            {
              href: c.bereich
                ? '/bereiche/' + encodeURIComponent(c.bereich)
                : '/aufbewahrung/' + encodeURIComponent(c.album),
            },
            locationText(c),
          )
        : 'Lose',
      canEdit && ' · ',
      canEdit && node('a', { href: '/aufbewahrung?muenze=' + encodeURIComponent(c.id) }, 'Umlagern'),
    ),
    (album || serie) && node('nav', { class: 'coin-destinations', 'aria-label': 'Zur Sammlung' },
      album && c.bereich && node('a', {
        href: address('albums', { bereich: c.bereich, muenze: c.id }),
      }, c.blatt == null ? 'Zum Blatt' : 'Zum Blatt ' + c.blatt),
      album && node('a', { href: address('albums', { album, zuletzt: c.bereich ?? '' }) }, 'Zum Album'),
      serie && node('a', { href: address('series', { q: serie }) }, 'Zur Serie')),
    coinSeries(c),
    rating(c),
    canEdit &&
      node(
        'div',
        { class: 'actions' },
        picker(c),
        button('link', { id: 'addCoin', disabled: !!firstPage }, 'Zur Liste hinzufügen'),
        button('solid', { id: 'edit' }, 'Bearbeiten'),
      ),
    single ? button('link', { id: 'compareCoin' }, 'Im gesamten Bestand vergleichen') : finder.details(c),
    valuePanel(c),
    c.beobachtung && node('p', { class: 'observation' }, c.beobachtung),
    c.pruefen && node('div', { class: 'check' }, node('strong', {}, 'Nachprüfen'), node('br', {}), c.pruefen),
    dl,
    type.grund && node('p', { class: 'note' }, type.grund),
    c.frage &&
      node('p', { class: 'note' }, node('strong', {}, 'Frage zur Begutachtung'), node('br', {}), c.frage),
    c.fach != null && button('link', { id: 'pocket' }, 'Ganzes Fach zeigen'),
    node('h3', {}, 'Aufnahmen'),
    captureLinks(c),
  );
}

function captureLinks(c: Coin) {
  const links = node('div', {});
  const render = () => links.replaceChildren(...c.aufnahmen.map((a) =>
      node(
        'p',
        { class: 'note' },
        node('a', { href: '/aufnahmen/' + encodeURIComponent(a.serie) }, a.serie),
        ' · ',
        a.album ? locationText(a) : 'ohne Ortsangabe',
        ' · ',
        node('a', { href: address('pages', { serie: a.serie }) }, 'Blattansicht'),
        imageSides.flatMap((s) => {
          const id = s === 'vorn' ? a.fotoVorn : a.fotoHinten;
          const p = id && photos.get(id);
          return p ? [' · ', photoLink(p, s)] : [];
        }),
      ),
  ));
  if (c.aufnahmen.length) render();
  else {
    links.textContent = 'Aufnahmen werden geladen …';
    readCoin(c.id).then(({ muenze }) => {
      if (muenze.version !== c.version) throw new Error(conflict);
      c.aufnahmen = muenze.aufnahmen;
      render();
    }).catch((e) => {
      links.textContent = e instanceof Error ? e.message : 'Aufnahmen konnten nicht geladen werden.';
    });
  }
  return links;
}

function missingCoin(error: unknown) {
  return error instanceof RequestError && (error.status === 400 || error.status === 404);
}

function readCoin(id: string) {
  return api(coinPath(id), (v): v is { muenze: Coin; ausgabe: CoinType } =>
    record(v) && isCoin(v.muenze) && v.muenze.id === id && isIssue(v.ausgabe),
  );
}

// Bei mehreren Klicks während des Ladens nur die letzte Aktion ausführen.
let catalogLoad: Promise<void> | undefined;
let catalogAction = 0;
async function withCatalog(c: Coin, action: (coin: Coin) => void) {
  const intent = ++catalogAction;
  try {
    if (single) {
      catalogLoad ??= loadCollection().finally(() => { catalogLoad = undefined; });
      await catalogLoad;
      if (intent !== catalogAction || single || !$('detail').open || current !== c || editing) return;
      const refreshed = book.get(c.id);
      if (!refreshed) throw new Error('Münze nicht gefunden.');
      show(c.id);
      if (refreshed.version !== c.version) throw new Error(conflict);
      c = refreshed;
    }
    action(c);
  } catch (error) {
    if (intent === catalogAction) report(error);
  }
}

function detailPager(c: Coin, items?: Coin[]) {
  detailItems = items ?? (history.state?.from && results.includes(c) ? results : [c]);
  const i = detailItems.indexOf(c);
  $('counter').parentElement!.hidden = detailItems.length < 2;
  text('counter', i + 1 + ' von ' + detailItems.length);
  $('prev').disabled = i <= 0;
  $('next').disabled = i < 0 || i === detailItems.length - 1;
}

function bindPhotoHistory(historyPanel: HTMLElement, c: Coin, side: Side) {
  const id = c.id;
  historyPanel.inert = writing;
  renderStueckfotos(historyPanel, c, {
    schreiben: canEdit,
    edit: () => void withCatalog(c, edit),
    crop: (coin, face) => crop(coin, face, true),
    async refresh() {
      detailChanged = true;
      const previous = detailItems.map(item => item.id);
      // Ein Wechsel des Hauptpaars ändert auch die Bilder im Katalog.
      await loadCollection();
      if (!historyPanel.isConnected || !$('detail').open || current !== c || editing) return;
      if (!book.has(id)) throw new Error('Das Stück fehlt im Katalog.');
      refreshPicks();
      show(id, side, previous.flatMap(key => book.get(key) ?? []));
    },
  });
}

function show(id: string, side: Side = 'vorn', items?: Coin[]) {
  const c = book.get(id);
  if (!c) return;
  current = c;
  highlight('coins');
  document.title = c.id + ' · ' + label(c) + ' · Münzarchiv';
  returnTo = history.state?.from || '';
  $('back').href = returnTo || paths.coins;
  text('back', returnTo ? 'Zurück' : 'Zum Bestand');
  editing = false;
  detailPager(c, items);
  $('detailError').hidden = true;
  text('did', c.id);
  const figures = imageSides.map((s) => {
    const photo = photoFor(c, s);
    const caption = photo ? 'Aufnahme ' + s : s === 'hinten' ? 'Rückseite fehlt' : 'Vorderseite fehlt';
    return node(
      'figure',
      {},
      crop(c, s, true),
      node('figcaption', {}, photo ? photoLink(photo, caption) : caption),
    );
  });
  const historyPanel = node('section', {});
  const evidence = node(
    'div',
    { class: 'evidence' },
    node('div', { class: 'photos' }, figures),
    historyPanel,
    node('div', { id: 'blattsicht' }),
    button('', { id: 'flip' }),
  );
  $('body').replaceChildren(node('div', { class: 'split' }, evidence, details(c)));
  bindPhotoHistory(historyPanel, c, side);
  showMap(c, photoFor(c, side) ? side : 'vorn');
  if (canEdit) {
    $('addCoin').onclick = () => addToList({ sicher: [c], moeglich: [] });
    $('edit').onclick = () => void withCatalog(c, edit);
  }
  if (single) $('compareCoin').onclick = () => void withCatalog(c, () => {
    $('body').querySelector('.verwandt')?.scrollIntoView({block: 'nearest'});
  });
  if (c.fach != null)
    $('pocket').onclick = () => void withCatalog(c, (c) => {
      const fach = getAll().filter(
        (x) => x.album === c.album && x.blatt === c.blatt && x.reihe === c.reihe && x.fach === c.fach,
      );
      finder.orte('Ganzes Fach', { sicher: fach, moeglich: [] });
    });
  if (!$('detail').open) {
    document.body.append($('detail'));
    $('detail').showModal();
  } else if (!$('detail').contains(document.activeElement)) $('close').focus({ preventScroll: true });
  $('detail').scrollTop = 0;
}

function edit(c: Coin) {
  const original = { ...c };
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
    input.value = String(original[key] ?? '');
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

  form.append(node('h3', {class:'wide'}, 'Preisvergleich je Stück in Euro'));
  for (const [von,bis,label] of vergleichFelder) {
    field(von, label+' von', 'number', { min:0, step:'any' });
    field(bis, label+' bis', 'number', { min:0, step:'any' });
  }
  field('vergleichSerie','Prägeserie im Vergleich');
  field('vergleichStand','Vergleichsstand','date');
  field('vergleichQuelle','Vergleichsquelle','textarea');
  form.append(node('h3', { class: 'wide' }, 'Eigene Wertspanne'));
  const lo = field('wertMin', 'Von (EUR)', 'number', { min: 0, step: '0.01' });
  const hi = field('wertMax', 'Bis (EUR)', 'number', { min: 0, step: '0.01' });
  const src = field('wertQuelle', 'Quelle oder Beleg');
  const date = field('wertStand', 'Stand', 'date');
  const err = node('p', { class: 'wide alert', role: 'alert' });
  const submit = node('button', { class: 'solid', type: 'submit' }, 'Änderungen speichern');
  const cancel = button('link', {}, 'Abbrechen');
  form.append(err, node('div', { class: 'wide actions' }, cancel, submit));
  cancel.onclick = () => show(c.id, 'vorn', detailItems);
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (form.inert) return;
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
      if (value !== original[key]) patch[key] = value;
    }
    for (const [key, input] of inputs) {
      const value = input.value.trim();
      if (key === 'typSicher') update(key, value === 'true');
      else if (key === 'jahr' || key === 'wertMin' || key === 'wertMax' || key === 'oenbMin' || key === 'oenbMax' || key === 'sammlerMin' || key === 'sammlerMax' || key === 'materialMin' || key === 'materialMax') {
        if (input instanceof HTMLInputElement) update(key, value ? input.valueAsNumber : null);
      } else if (key === 'jahrStatus') {
        const state = yearStates.find((option) => option === value);
        if (state) update(key, state);
      } else if (key === 'einschaetzung') {
        const priority = priorities.find((option) => option === value);
        if (priority) update(key, priority);
      } else update(key, value);
    }
    if (patch.typ) patch.typSicher = certainty.value === 'true';
    form.inert = true;
    submit.textContent = 'Wird gespeichert …';
    try {
      await save(c.id, patch, original.version);
      if (Object.hasOwn(patch, 'frage')) drafts.delete(c.id);
      if ($('detail').open && current === c && form.isConnected) show(c.id, 'vorn', detailItems);
      updateHeader();
      tell('Änderungen gespeichert');
    } catch (error) {
      report(error);
    } finally {
      form.inert = false;
      submit.textContent = 'Änderungen speichern';
    }
  };
  $('body').querySelector('.details')?.replaceChildren(form);
  type.focus({ preventScroll: true });
  form.scrollIntoView({ block: 'start' });
}

function pendingPhoto() {
  return !!document.querySelector('[data-foto-offen]');
}

function step(direction: number) {
  if (pendingPhoto() || editing || !current) return;
  const c = detailItems[detailItems.indexOf(current) + direction];
  if (c) openDetail(c.id, 'vorn', detailItems);
}

function closeDialog() {
  if (pendingPhoto() || $('body').querySelector('#editor[inert]')) return;
  if (editing && !confirm('Bearbeitung abbrechen und ungespeicherte Eingaben verwerfen?')) return;
  editing = false;
  if (returnTo) history.back();
  else location.replace(paths.coins);
}

const question = (c: Coin) => drafts.get(c.id)?.trim() || frage(c);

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
          (canEdit
            ? ' ausgewählt. Fragen kannst du direkt bearbeiten. Leere Felder erhalten einen Vorschlag für den Export.'
            : ' ausgewählt.')
      : canEdit
        ? 'Im Vergleich Stücke ankreuzen oder auffällige Münzen hier übernehmen.'
        : 'Keine Stücke zur Begutachtung ausgewählt.',
  );
  $('list').replaceChildren(
    ...slice.map((c) => {
      const input = node('textarea', { rows: 3, maxlength: 2000, 'aria-label': 'Frage zu ' + c.id });
      input.readOnly = !canEdit;
      input.value = drafts.get(c.id) ?? question(c);
      input.oninput = () => {
        drafts.set(c.id, input.value);
        clearTimeout(timers.get(c.id));
        timers.set(
          c.id,
          window.setTimeout(() => flush(c.id).catch(report), 600),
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
        canEdit && button('link remove', { 'data-remove': c.id }, 'Entfernen'),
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
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Druckbild konnte nicht erstellt werden.');
    ausschnitt(ctx, img, coords);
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

async function download(expert: boolean, items = selected().sort(seat)) {
  await finishWrites();
  // Das reguläre CSV enthält die gesamte Aufnahmehistorie. Niemals einen
  // älteren sichtbaren Stand mit einer neueren Historie mischen.
  if (!expert && items.some((c) => !c.aufnahmen.length)) {
    const full = await readCollection('/bestand');
    const all = new Map(full.muenzen.map((c) => [c.id, c]));
    for (const c of items) {
      const row = all.get(c.id);
      if (!row || row.version !== c.version) throw new Error(conflict);
      c.aufnahmen = row.aufnahmen;
    }
  }
  const data = csv(collection, items, expert, $('includePlace').checked);
  const url = URL.createObjectURL(new Blob([data], { type: 'text/csv;charset=utf-8' }));
  const link = node('a', {
    href: url,
    download: (expert ? 'Begutachtung' : 'Münzindex') + '-' + items.length + '.csv',
  });
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function events() {
  $('seriesReview').onchange = () => {
    renderSeries();
    updateUrl();
  };
  $('seriesSearch').oninput = () => {
    renderSeries();
    updateUrl(true);
  };
  $('q').onblur = $('seriesSearch').onblur = () => {
    typing = false;
  };
  window.addEventListener('popstate', () => restore().catch(report));
  $('locations').onclick = () =>
    finder.orte($('q').value.trim() || 'Standorte', { sicher: results, moeglich: possible });
  $('addMatches').onclick = () => addToList({ sicher: results, moeglich: possible });
  $('filters').onclick = () => {
    const open = $('filters').getAttribute('aria-expanded') === 'true';
    $('filters').setAttribute('aria-expanded', String(!open));
  };
  document.addEventListener('click', (event) => {
    if (!(event.target instanceof Element)) return;
    const link = event.target.closest<HTMLAnchorElement>('a[data-id]');
    if (
      link &&
      !event.defaultPrevented &&
      !event.ctrlKey &&
      !event.shiftKey &&
      !event.altKey &&
      !event.metaKey
    ) {
      event.preventDefault();
      const { id, side } = link.dataset;
      if (id)
        openDetail(
          id,
          imageSides.find((value) => value === side),
        );
      return;
    }
    const remove = event.target.closest('button')?.dataset.remove;
    const coin = remove && book.get(remove);
    if (coin) changeSelection([coin], false);
  });
  document.addEventListener('change', (e) => {
    if (!(e.target instanceof HTMLInputElement)) return;
    const id = e.target.dataset.pick;
    const coin = id && book.get(id);
    if (coin) changeSelection([coin], e.target.checked);
  });
  for (const id of [...fieldIds, 'priced']) {
    $(id).oninput = () => {
      if (firstPage) return pendingSearch();
      if (id === 'box') {
        fillSheets();
        updateHeader();
      }
      if (id === 'area' && $('area').value) $('blatt').value = '';
      if (id === 'blatt' && $('blatt').value) $('area').value = '';
      filter();
      updateUrl(id === 'q');
    };
  }
  $('reset').onclick = () => {
    resetFilters();
    updateHeader();
    filter();
    updateUrl();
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
  $('includePlace').onchange = () => {
    filter(false);
    updateUrl();
  };
  $('export').onclick = () => finishWrites().then(() => location.assign(exportZiel())).catch(report);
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
  $('back').onclick = (event) => {
    if ((!editing && !history.state?.from) || event.ctrlKey || event.shiftKey || event.altKey || event.metaKey)
      return;
    event.preventDefault();
    closeDialog();
  };
  window.addEventListener('beforeunload', (event) => {
    if (saves.size || drafts.size || editing || writing || pendingPhoto()) {
      event.preventDefault();
      event.returnValue = true;
    }
  });
}

function pendingSearch() {
  exportLink();
  const query = !!$('q').value.trim();
  $('comparison').hidden = query;
  text('hits', query ? 'Die Suche startet, sobald der Katalog geladen ist …' : 'Suche wird vorbereitet …');
}

// Die erste Seite ist eine geordnete Auswahl, kein vollständiger Suchbestand.
// Nur einzelne Stücke öffnen, bis alle Treffer für Filter und Sammelaktionen feststehen.
function showStart(data: StartPage) {
  pageTitle = document.title = highlight('coins') + ' · Münzarchiv';
  text('albumName', 'Bestandsübersicht');
  text('heading', 'Meine Sammlung');
  text('meta', count(data.gesamt));
  $('hero').hidden = $('catalog').hidden = false;
  $('intro').hidden = $('checktext').hidden = true;
  const controls = $('catalog').querySelectorAll<HTMLButtonElement | HTMLInputElement | HTMLSelectElement>(
    'button, select, input:not(#q)',
  );
  controls.forEach(control => { control.disabled = true; });
  pendingSearch();
  if (data.muenzen.length) {
    const images = readStartImages().catch(() => null);
    const rows = $('comparison').querySelectorAll('article');
    // Die Links bleiben im Dokument, auch wenn gerade jemand Tab oder die Maustaste drückt.
    if (rows.length === data.muenzen.length) {
      data.muenzen.forEach((c, i) => {
        const item = rows[i];
        item.querySelector('.picker')!.replaceWith(picker(c));
        item.querySelector('.pair')!.replaceChildren(...imageSides.map(s => crop(c, s, false, i < 4 ? images : undefined)));
        item.querySelector('.entry')!.append(coinSeries(c));
        const tag = rating(c);
        item.querySelector('.tag')!.replaceWith(tag);
        const hint = valueHint(c);
        if (hint) tag.after(hint);
        item.querySelector('.money')!.prepend(priceInfo(c));
      });
    } else comparisonRows(data.muenzen, images);
  }
  $('loading').hidden = true;
  if (!performance.getEntriesByName('start-bereit').length) performance.mark('start-bereit');

  async function complete() {
    const full = await readCollection('/katalog');
    firstPage = undefined;
    single = false;
    applyCollection(full, false);
    controls.forEach(control => { control.disabled = false; });
    $('comparison').hidden = false;
    $('welcome').hidden = !!book.size;
    filter(false, data.muenzen);
    updateHeader();
    if ($('q').value && !$('detail').open) updateUrl(true);
    if ($('detail').open && current) {
      if (book.get(current.id) !== current) {
        // Auch wenn das Stück parallel geändert wurde, muss die lokale Aufnahme erhalten bleiben.
        if (!pendingPhoto() && !$('detail').querySelector('.sf-dialog[open]')) show(current.id);
        report(new Error(conflict));
      } else {
        // Dialog und Fokus erhalten, nur die bisher fehlenden Vergleiche ergänzen.
        detailPager(current);
        if (canEdit) $('addCoin').removeAttribute('disabled');
        const compare = $('compareCoin');
        const focused = document.activeElement === compare;
        const details = finder.details(current);
        compare.replaceWith(details);
        if (focused) details.querySelector('summary')?.focus({ preventScroll: true });
      }
    }
    performance.mark('katalog-bereit');
  }
  return complete();
}

async function initialize() {
  $('reload').onclick = () => location.reload();
  for (const value of priorities) $('rating').add(new Option(value, value));
  const target = destination(new URL(location.href));
  const source = target?.view === 'coins' && target.id ? sourceView() : null;
  const direct = target?.view === 'coins' && !source ? target.id : '';
  const start = target?.view === 'coins' && !target.id && !location.search;
  // Auch nach einem Neuladen im Dialog braucht das Blatt alle bisherigen Bildlagen.
  const sheets = target?.view === 'pages' || source?.view === 'pages';
  const early = window.archivStart;
  delete window.archivStart;
  const [{ rolle }, initial] = early ? await early : await Promise.all([
    session(),
    start
      ? readStart(pageSize).catch(() => readCollection('/katalog'))
      : readCollection(direct ? coinPath(direct) + '/ansicht' : sheets ? '/bestand' : '/katalog'),
  ]);
  const data = initial ?? await readCollection('/katalog');
  if (start && 'gesamt' in data && typeof data.gesamt === 'number')
    firstPage = { ...data, gesamt: data.gesamt };
  if (document.body.dataset.navigation === rolle)
    highlighted = { view: 'coins', label: 'Übersicht' };
  role = rolle;
  canEdit = rolle === 'bearbeiten' || rolle === 'verwalten';
  highlight(destination(new URL(location.href))?.view ?? 'coins');
  document.querySelectorAll<HTMLElement>('[data-write]').forEach((el) => {
    el.hidden = !canEdit;
  });
  if (!canEdit) {
    text('privacy', 'PDF und CSV enthalten keine Wertfelder. Prüfe eigene Texte auf private Angaben.');
  }
  single = !!direct || !!firstPage;
  applyCollection(data, false);
  events();
  if (firstPage) {
    catalogLoad = showStart(firstPage);
    await catalogLoad;
    catalogLoad = undefined;
    return;
  }
  refreshPicks();
  if (direct) {
    if (location.search || location.hash) history.replaceState(history.state, '', coinPath(direct));
    if (book.has(direct)) show(direct);
    else missing('Münze nicht gefunden');
  } else {
    await restore();
    performance.mark('katalog-bereit');
  }
  $('loading').hidden = true;
}

let single = false;
let generation = 0;

async function readCollection(path: string): Promise<Collection> {
  try {
    return await readCatalog(path);
  } catch (error) {
    if (path.endsWith('/ansicht') && missingCoin(error))
      return { alben: {}, bereiche: {}, ausgaben: {}, fotos: {}, muenzen: [] };
    throw error;
  }
}

async function loadCollection(refresh = false, aktuell?: () => boolean) {
  const request = ++generation;
  const data = await readCollection('/katalog');
  if (request !== generation || (refresh && (view !== 'lists' || !aktuell?.()))) return;
  single = false;
  applyCollection(data, refresh);
}

function applyCollection(data: Collection, refresh: boolean) {
  const box = $('box').value,
    typ = $('typ').value,
    blatt = $('blatt').value;
  types.clear();
  albums.clear();
  photos.clear();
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
    }
  }
  for (const coin of data.muenzen) {
    const older = book.get(coin.id);
    if (older?.version === coin.version) {
      older.miniVorn = coin.miniVorn;
      older.miniHinten = coin.miniHinten;
    }
    book.set(coin.id, older && (saves.has(coin.id) || older.version >= coin.version) ? older : coin);
  }
  collection = { ...data, muenzen: getAll() };
  search = suchindex(collection);
  if (firstPage) return;
  $('box').length = $('typ').length = 1;
  $('box').add(new Option('Lose', 'lose'));
  for (const key of albums.keys()) $('box').add(new Option(albumText(key), ortFilter(key)));
  for (const [id, t] of types) $('typ').add(new Option(t.name, id));
  $('box').value = box;
  $('typ').value = typ;
  fillSheets();
  $('blatt').value = blatt;
  if (refresh) {
    updateHeader();
    refreshPicks();
  }
}

function renderValues() {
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
}
initialize().catch((e) => {
  if (firstPage) {
    $('q').oninput = null;
    $('q').disabled = true;
    $('comparison').hidden = false;
    text('hits', 'Suchindex nicht verfügbar. Bitte neu laden.');
  }
  $('loading').hidden = true;
  report(e);
});
