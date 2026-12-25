// SPDX-License-Identifier: AGPL-3.0-or-later

const $ = (id) => document.getElementById(id);
const priorities = ['Potenziell wertvoll', 'Interessant', 'Offen', 'Keine Besonderheit'];
const book = new Map(),
  albums = new Map(),
  types = new Map(),
  photos = new Map();
const sheetGroups = [],
  searchText = new Map();
const pageSize = 32;
const byName = new Intl.Collator('de', { numeric: true }).compare;
const money = new Intl.NumberFormat('de-AT', { style: 'currency', currency: 'EUR' });
const fields = ['q', 'box', 'blatt', 'typ', 'rating', 'status'];
let view = 'compare',
  results = [],
  page = 0,
  current,
  detailChanged = false,
  editing = false,
  writing = false;

// Only create elements, never interpret collection content as markup.
function node(tag, attrs, ...parts) {
  const item = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== undefined && v !== null && v !== false) item.setAttribute(k, v === true ? '' : String(v));
  }
  for (const part of parts.flat()) {
    if (part != null && part !== false) item.append(part);
  }
  return item;
}

const span = (cls, ...parts) => node('span', { class: cls }, ...parts);
const button = (cls, attrs, ...parts) => node('button', { type: 'button', class: cls, ...attrs }, ...parts);
const text = (id, value) => {
  $(id).textContent = value;
};
const count = (n) => n + (n === 1 ? ' Münze' : ' Münzen');
const outputDate = (iso) =>
  String(iso || '')
    .split('-')
    .reverse()
    .join('.');
const albumText = (key) => [key, albums.get(key)?.name].filter(Boolean).join(' · ');
const title = (c) => (types.get(c.typ)?.name || 'Unbestimmt') + (c.typSicher ? '' : ' ?');
const year = (c) => (c.jahr ? c.jahr + (c.jahrStatus === 'vermutet' ? ' ?' : '') : 'Jahr offen');
const label = (c) => title(c) + ' · ' + year(c);
const locationText = (c) =>
  [c.album, 'Blatt ' + c.blatt, 'Reihe ' + c.reihe, 'Fach ' + c.fach, c.lage === 'einzeln' ? '' : c.lage]
    .filter(Boolean)
    .join(' · ');
const rating = (c) => span('tag ' + (c.einschaetzung === priorities[3] ? '' : 'alert'), c.einschaetzung);
const check = (c) => c.pruefen || !c.typSicher || c.jahrStatus !== 'abgelesen' || c.einschaetzung === 'Offen';
const notable = (c) => priorities.slice(0, 2).includes(c.einschaetzung);
const seat = (a, b) =>
  byName(a.album, b.album) || a.blatt - b.blatt || a.reihe - b.reihe || a.fach - b.fach || byName(a.id, b.id);
const file = (c, s) => (s === 'vorn' ? c.fotoVorn : c.fotoHinten);
const getAll = () => [...book.values()];
const selected = () => getAll().filter((c) => c.ausgewaehlt);
const imageSides = ['vorn', 'hinten'];
const normalize = (value) =>
  String(value)
    .toLowerCase()
    .replaceAll('ß', 'ss')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[,·/]+/g, ' ')
    .replace(/\bseite\b/g, 'blatt')
    .replace(/\b(blatt|reihe|fach)\s*0*(\d+)\b/g, '$1#$2')
    .trim();

function remember(c) {
  const t = types.get(c.typ);
  book.set(c.id, c);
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

function reference(type) {
  return /^\d+$/.test(type?.katalog) ? 'https://de.numista.com/' + type.katalog : '';
}

function source(value, caption = value) {
  try {
    const url = new URL(value);
    if (['https:', 'http:'].includes(url.protocol))
      return node('a', { href: url.href, rel: 'noopener noreferrer', target: '_blank' }, caption);
  } catch {
    /* References may also be printed catalogues. */
  }
  return value;
}

function guidePrice(c) {
  if (!c.typSicher || c.jahrStatus !== 'abgelesen' || !c.jahr) return null;
  const raw = types.get(c.typ)?.vergleich?.[c.jahr];
  if (raw === null || raw === undefined || raw === '') return null;
  const value = Number(String(raw).replace(',', '.'));
  return Number.isFinite(value) ? value : null;
}

function valueText(c) {
  if (c.wertMin == null) return guidePrice(c) == null ? null : money.format(guidePrice(c));
  return c.wertMin === c.wertMax
    ? money.format(c.wertMin)
    : money.format(c.wertMin) + ' – ' + money.format(c.wertMax);
}

function priceInfo(c) {
  const amount = valueText(c);
  if (!amount) return span('muted', 'offen');
  return span('amount', amount, span('muted', c.wertMin != null ? 'Eigene Angabe' : 'Katalog · ss'));
}

function photoFor(c, side) {
  const p = photos.get(file(c, side)),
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

function image(p, alt, large) {
  const img = node('img', {
    alt,
    loading: large ? 'eager' : 'lazy',
    fetchpriority: large ? 'auto' : 'low',
    decoding: 'async',
    src: large ? p.url : p.vorschau,
  });
  img.addEventListener('error', () => {
    if (img.src !== p.url) img.src = p.url;
    else img.replaceWith(span('missing', 'Foto fehlt'));
  });
  return img;
}

function crop(c, side, large = false) {
  const p = photoFor(c, side);
  if (!p) return span('crop', span('missing', 'Kein Foto'));
  const [x, y, d, a = 0] = c[side],
    size = d * (large ? 1.07 : 0.93);
  const img = image(p, c.id + ' · ' + side, large);
  Object.assign(img.style, {
    width: (100 * p.breite) / size + '%',
    left: 50 - (100 * x) / size + '%',
    top: 50 - (100 * y) / size + '%',
    transformOrigin: (100 * x) / p.breite + '% ' + (100 * y) / p.hoehe + '%',
    transform: 'rotate(' + a + 'deg)',
  });
  return span('crop', img);
}

function pin(c, side, active = false) {
  const p = photoFor(c, side);
  if (!p) return null;
  const [x, y, d] = c[side];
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

function picker(c) {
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

function pictureButton(c, cls = 'pair') {
  return button(
    cls,
    { 'data-id': c.id, 'aria-label': 'Fotos und Details für ' + c.id },
    imageSides.map((s) => crop(c, s)),
  );
}

function row(c) {
  const ref = { 'data-id': c.id };
  return node(
    'article',
    { class: 'line' },
    picker(c),
    pictureButton(c),
    button(
      'entry',
      ref,
      span('id', c.id),
      node('strong', {}, label(c)),
      span('place', [c.land, locationText(c)].filter(Boolean).join(' · ')),
    ),
    button(
      'observ',
      ref,
      rating(c),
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

function card(c) {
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
      span('cond', c.erhaltung),
      span('badges', rating(c), span('arrow', 'Details ↗')),
    ),
    picker(c),
  );
}

function sortResults() {
  const mode = $('sort').value;
  const key = (c) =>
    mode === 'year'
      ? c.jahrStatus === 'abgelesen'
        ? c.jahr
        : null
      : ((mode === 'high' ? c.wertMax : c.wertMin) ?? guidePrice(c));
  results.sort((a, b) => {
    if (mode === 'seat') return seat(a, b);
    if (mode === 'focus')
      return priorities.indexOf(a.einschaetzung) - priorities.indexOf(b.einschaetzung) || seat(a, b);
    const x = key(a),
      y = key(b);
    return Number(x == null) - Number(y == null) || (mode === 'high' ? y - x : x - y) || seat(a, b);
  });
}

function updateHeader() {
  const key = $('catalog').hidden ? '' : $('box').value;
  const album = key ? albums.get(key) : albums.size === 1 ? albums.values().next().value : null;
  const all = getAll().filter((c) => !key || c.album === key);
  const pockets = new Set(all.map((c) => JSON.stringify([c.album, c.blatt, c.reihe, c.fach]))).size;
  const pages = new Set(all.map((c) => JSON.stringify([c.album, c.blatt]))).size;
  const cover = photos.get(album?.einband);
  $('cover').parentElement.hidden = !cover;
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
  document.querySelectorAll('[data-pick]').forEach((input) => {
    input.disabled = writing;
    input.checked = !!book.get(input.dataset.pick)?.ausgewaehlt;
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
        'Wert in EUR',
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
    $('empty').hidden = !!results.length;
    $('export').disabled = !results.length;
    text(
      'hits',
      count(results.length) + ' · ' + results.filter((c) => valueText(c)).length + ' mit Wertangabe',
    );
  }
  refreshPicks();
}

function filter(reset = true) {
  if (reset) page = 0;
  if (view === 'expert') results = selected().sort(seat);
  else if (!$('catalog').hidden) {
    const [q, box, b, t, r, s] = fields.map((f) => $(f).value);
    const terms = normalize(q).split(/\s+/).filter(Boolean);
    const active = [box, b, t, r, s].filter(Boolean).length;
    text('filters', active ? 'Filter (' + active + ')' : 'Filter');
    results = getAll().filter(
      (c) =>
        (view !== 'check' || check(c)) &&
        (!box || c.album === box) &&
        (!b || String(c.blatt) === b) &&
        (!t || c.typ === t) &&
        (!r || c.einschaetzung === r) &&
        (!s || c.jahrStatus === s) &&
        (!$('priced').checked || valueText(c)) &&
        terms.every((w) =>
          w.includes('#') || /^\d+$/.test(w)
            ? searchText.get(c.id).split(/\s+/).includes(w)
            : searchText.get(c.id).includes(w),
        ),
    );
    $('reset').hidden = !(q || box || b || t || r || s || $('priced').checked);
    sortResults();
  } else return;
  renderPage();
}

function resetFilters() {
  fields.forEach((id) => {
    $(id).value = '';
  });
  $('priced').checked = false;
  $('sort').value = 'focus';
  fillSheets();
}

function fillSheets() {
  const all = getAll().filter((c) => !$('box').value || c.album === $('box').value);
  const ids = [...new Set(all.map((c) => String(c.blatt)))].sort(byName);
  $('blatt').replaceChildren(new Option('Alle Blätter', ''), ...ids.map((b) => new Option('Blatt ' + b, b)));
}

function changePage(i) {
  page = i;
  renderPage();
  const target = view === 'expert' ? $('expert') : $('stats');
  target.scrollIntoView();
}

function groupPhotos() {
  const members = new Map(),
    groups = new Map();
  for (const c of getAll()) {
    for (const side of imageSides) {
      if (!photoFor(c, side)) continue;
      const key = file(c, side);
      if (!members.has(key)) members.set(key, []);
      members.get(key).push({ c, side });
    }
  }
  for (const p of photos.values()) {
    if (p.seite === 'einband') continue;
    const key = JSON.stringify([p.album, p.blatt]);
    if (!groups.has(key))
      groups.set(key, { title: albumText(p.album) + ' · Blatt ' + p.blatt, pictures: [] });
    groups.get(key).pictures.push({ p, members: members.get(p.id) || [] });
  }
  sheetGroups.push(...[...groups.values()].sort((a, b) => byName(a.title, b.title)));
  $('sheetId').replaceChildren(...sheetGroups.map((g, i) => new Option(g.title, String(i))));
}

function renderSheet(i) {
  const group = sheetGroups[i];
  $('sheetPrev').disabled = i <= 0;
  $('sheetNext').disabled = i + 1 >= sheetGroups.length;
  if (!group) {
    text('album', 'Noch keine Blattfotos vorhanden.');
    return;
  }
  $('sheetId').selectedIndex = i;
  const order = ['vorn', 'hinten', 'detail'];
  const ids = new Set();
  $('album').replaceChildren(
    ...group.pictures
      .sort((a, b) => order.indexOf(a.p.seite) - order.indexOf(b.p.seite))
      .map(({ p, members }) => {
        const side = p.seite === 'vorn' ? 'Vorderansicht' : p.seite === 'hinten' ? 'Rückansicht' : 'Detail';
        const pins = members.map(({ c, side }) => {
          ids.add(c.id);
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
  results = [...ids].map((id) => book.get(id)).sort(seat);
}

function route(target) {
  if (!book.size) return;
  view = target;
  page = 0;
  document.querySelectorAll('nav button').forEach((el) => {
    el.classList.toggle('on', el.dataset.view === view);
    el.setAttribute('aria-pressed', String(el.dataset.view === view));
  });
  $('catalog').hidden = !['all', 'compare', 'check'].includes(view);
  $('guide').hidden = view !== 'values';
  $('sheets').hidden = view !== 'pages';
  $('expert').hidden = view !== 'expert';
  $('pages').hidden = true;
  $('intro').hidden = view !== 'compare';
  $('checktext').hidden = view !== 'check';
  for (const id of ['comparison', 'grid', 'list', 'album']) $(id).replaceChildren();
  if (view === 'pages') renderSheet(Math.max(0, $('sheetId').selectedIndex));
  else filter();
  updateHeader();
  window.scrollTo(0, 0);
}

function tell(message) {
  text('feedback', message);
  clearTimeout(tell.timer);
  tell.timer = setTimeout(() => text('feedback', ''), 3000);
}

function report(error) {
  const message = error?.message || 'Die Änderung konnte nicht gespeichert werden.';
  $('error').firstElementChild.textContent = message;
  $('error').hidden = false;
  if ($('detail').open) {
    text('detailError', message);
    $('detailError').hidden = false;
    $('detail').scrollTop = 0;
  } else $('error').scrollIntoView();
}

// Serialize changes per object to use the newest version for follow-up edits.
const saves = new Map(),
  drafts = new Map(),
  timers = new Map();
function save(id, fields) {
  const previous = saves.get(id) || Promise.resolve();
  const task = previous
    .catch(() => {})
    .then(async () => {
      const c = book.get(id);
      const changed = Object.fromEntries(Object.entries(fields).filter(([k, v]) => v !== c[k]));
      if (!Object.keys(changed).length) return;
      const response = await fetch('/api/muenzen/' + encodeURIComponent(id), {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', 'X-Numismatik': '1' },
        body: JSON.stringify({ ...changed, version: c.version }),
      });
      const data = await response.json();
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

async function changeSelection(coins, chosen) {
  if (writing) {
    refreshPicks();
    return;
  }
  if (coins.length > 50 && chosen && !confirm(count(coins.length) + ' zur Begutachtung vormerken?')) return;
  writing = true;
  document.querySelectorAll('[data-pick], [data-remove], #pickall, #suggest, #clearPicks').forEach((el) => {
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

function showMap(c, side) {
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

function details(c) {
  const type = types.get(c.typ) || {};
  const dl = node('dl', {});
  function add(name, ...value) {
    if (value.some((v) => v != null && v !== '')) dl.append(node('dt', {}, name), node('dd', {}, ...value));
  }
  add('Standort', locationText(c));
  add('Jahrgang', c.jahrStatus);
  add('Prägestätte', c.praegestaette);
  add('Motiv', type.motiv);
  add('Erhaltung', c.erhaltung);
  add('Prägequalität', c.praegequalitaet);
  add('Material', type.material && type.material + ' (laut Typ)');
  add(
    'Sollwerte',
    [type.masse, type.durchmesser && 'Ø ' + type.durchmesser, type.rand && 'Rand ' + type.rand]
      .filter((v) => v && !String(v).includes('–'))
      .join(' · '),
  );
  add('Gegenansicht', photoFor(c, 'hinten') ? c.paarung : 'Foto fehlt');
  if (c.wertMin != null) {
    add('Eigener Wert', valueText(c));
    add('Beleg', source(c.wertQuelle), ' · ', outputDate(c.wertStand));
  }
  const estimate = guidePrice(c);
  add('Katalog · ss', estimate == null ? 'offen' : money.format(estimate));
  if (reference(type)) add('Typvergleich', source(reference(type), 'Numista #' + type.katalog));
  return node(
    'div',
    { class: 'details' },
    node('div', { class: 'kicker' }, [c.land, albumText(c.album)].filter(Boolean).join(' · ')),
    node('h2', { id: 'name' }, label(c)),
    rating(c),
    node('div', { class: 'actions' }, picker(c), button('solid', { id: 'edit' }, 'Bearbeiten')),
    c.beobachtung && node('p', { class: 'observation' }, c.beobachtung),
    c.pruefen && node('div', { class: 'check' }, node('strong', {}, 'Nachprüfen'), node('br', {}), c.pruefen),
    dl,
    type.grund && node('p', { class: 'note' }, type.grund),
    c.frage &&
      node('p', { class: 'note' }, node('strong', {}, 'Frage zur Begutachtung'), node('br', {}), c.frage),
    button('link', { id: 'pocket' }, 'Ganzes Fach zeigen'),
  );
}

function show(id, side = 'vorn') {
  const c = book.get(id);
  if (!c) return;
  current = c;
  editing = false;
  const i = results.indexOf(c);
  $('detailError').hidden = true;
  text('did', c.id);
  text('counter', i + 1 + ' von ' + results.length);
  $('prev').disabled = i <= 0;
  $('next').disabled = i < 0 || i === results.length - 1;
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
  $('edit').onclick = () => edit(c);
  $('pocket').onclick = () => {
    $('detail').close();
    resetFilters();
    $('box').value = c.album;
    fillSheets();
    $('blatt').value = c.blatt;
    $('q').value = 'Reihe ' + c.reihe + ' Fach ' + c.fach;
    route('compare');
  };
  if (!$('detail').open) $('detail').showModal();
  else if (!$('detail').contains(document.activeElement)) $('close').focus({ preventScroll: true });
  $('detail').scrollTop = 0;
}

function edit(c) {
  editing = true;
  $('prev').disabled = $('next').disabled = true;
  const form = node('form', { id: 'editor' }, node('h2', { id: 'name' }, 'Eintrag bearbeiten'));
  const keys = [];
  function field(key, title, kind = 'text', extra = {}) {
    keys.push(key);
    const input = Array.isArray(kind)
      ? node(
          'select',
          { name: key },
          kind.map((v) => new Option(v, v)),
        )
      : kind === 'textarea'
        ? node('textarea', { name: key, rows: 3, maxlength: 2000 })
        : node('input', { type: kind, name: key, maxlength: 2000, ...extra });
    input.value = c[key] ?? '';
    form.append(
      node('label', { class: kind === 'textarea' || key === 'wertQuelle' ? 'wide' : '' }, title, input),
    );
    return input;
  }
  field('einschaetzung', 'Einschätzung', priorities);
  field('praegestaette', 'Prägestätte');
  const y = field('jahr', 'Jahr', 'number', { min: 1, max: 3000 });
  const status = field('jahrStatus', 'Jahrgang', ['abgelesen', 'vermutet', 'offen']);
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
    const patch = {};
    for (const key of keys) {
      const field = form.elements.namedItem(key);
      const value = field.type === 'number' ? (field.value ? field.valueAsNumber : null) : field.value.trim();
      if (value !== (c[key] ?? (field.type === 'number' ? null : ''))) patch[key] = value;
    }
    submit.disabled = true;
    try {
      await save(c.id, patch);
      if (Object.hasOwn(patch, 'frage')) drafts.delete(c.id);
      if ($('detail').open && current === c) show(c.id);
      updateHeader();
      tell('Änderungen gespeichert');
    } catch (error) {
      report(error);
    } finally {
      submit.disabled = false;
    }
  };
  $('body').querySelector('.details').replaceChildren(form);
  form.querySelector('select').focus({ preventScroll: true });
  form.scrollIntoView({ block: 'start' });
}

function step(direction) {
  if (editing) return;
  const c = results[results.indexOf(current) + direction];
  if (c) show(c.id);
}

function closeDialog() {
  if (!editing || confirm('Bearbeitung abbrechen und ungespeicherte Eingaben verwerfen?'))
    $('detail').close();
}

function question(c) {
  return (
    (drafts.get(c.id) ?? c.frage)?.trim() ||
    (c.typSicher && c.jahrStatus === 'abgelesen'
      ? 'Wie sind Erhaltung und Besonderheiten einzuschätzen? Welche Verkaufsspanne ist für vergleichbare Stücke belegt?'
      : 'Welcher Typ und Jahrgang lassen sich am Original bestätigen? Gibt es Hinweise auf eine seltene Variante?')
  );
}

async function flush(id) {
  clearTimeout(timers.get(id));
  timers.delete(id);
  if (!drafts.has(id)) return;
  const draft = drafts.get(id);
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

function renderList(slice) {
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
function printPhoto(c, side, queue) {
  const p = photoFor(c, side);
  if (!p) return span('muted', 'Kein Foto');
  const canvas = node('canvas', { width: 336, height: 336 });
  if (!queue.has(p)) queue.set(p, []);
  queue.get(p).push((img) => {
    const [x, y, d, a = 0] = c[side],
      w = canvas.width,
      ctx = canvas.getContext('2d');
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
  const photosToLoad = new Map(),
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

function csvCell(value) {
  const s = String(value ?? '');
  return '"' + (/^[\s\u0000-\u001f]*[=+@-]/.test(s) ? "'" : '') + s.replaceAll('"', '""') + '"';
}

async function download(expert) {
  await finishWrites();
  const places = $('includePlace').checked;
  const rows = expert
    ? [
        [
          'Nummer',
          'Land',
          'Münze',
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
          'Typquelle',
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
    rows.push(
      expert
        ? [
            c.id,
            c.land,
            title(c),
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
            reference(t),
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
  $('filters').onclick = () => {
    const open = $('filters').getAttribute('aria-expanded') === 'true';
    $('filters').setAttribute('aria-expanded', String(!open));
  };
  document.addEventListener('click', (event) => {
    const el = event.target.closest('button');
    if (!el) return;
    const { view: target, id, side, remove } = el.dataset;
    if (target) route(target);
    if (id) show(id, side);
    if (remove) changeSelection([book.get(remove)], false);
  });
  document.addEventListener('change', (e) => {
    if (e.target.dataset.pick) changeSelection([book.get(e.target.dataset.pick)], e.target.checked);
  });
  for (const id of [...fields, 'priced', 'sort']) {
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
    const outside = (e) => {
      const rect = $('detail').getBoundingClientRect();
      return e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom;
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
    if (e.key === 'ArrowRight') step(1);
    if (e.key === 'ArrowLeft') step(-1);
  };
  $('detail').onclose = () => {
    editing = false;
    // Beim reinen Betrachten bleibt der auslösende Knopf für die native Fokusrückgabe erhalten.
    if (detailChanged) filter(false);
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
  const response = await fetch('/api/bestand', { cache: 'no-store' });
  if (!response.ok) throw new Error('Die Sammlung konnte nicht geladen werden.');
  const data = await response.json();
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
  data.muenzen.forEach(remember);
  for (const value of priorities) $('rating').add(new Option(value, value));
  for (const key of albums.keys()) $('box').add(new Option(albumText(key), key));
  for (const [id, t] of types) $('typ').add(new Option(t.name, id));
  const linked = [...types.values()].filter((t) => reference(t));
  $('links').replaceChildren(
    ...linked.map((t) => node('p', {}, source(reference(t), t.name + ' · Numista #' + t.katalog))),
  );
  if (!linked.length) text('links', 'Noch keine Typquellen hinterlegt.');
  groupPhotos();
  fillSheets();
  events();
  $('loading').hidden = true;
  $('welcome').hidden = !!book.size;
  if (book.size) {
    $('hero').hidden = false;
    route('compare');
  } else
    document.querySelectorAll('nav button').forEach((el) => {
      el.disabled = true;
    });
}
initialize().catch((e) => {
  $('loading').hidden = true;
  report(e);
});
