// SPDX-License-Identifier: AGPL-3.0-or-later
import { button, node, span, type Content } from './dom.js';
import { normalize, ortFilter, seat, standort, titel, year, type Bereich, type Coin, type Collection, type Photo } from './export.js';
import { address, coinPath, icon, paths } from './navigation.js';

interface Optionen {
  crop: (coin: Coin) => HTMLElement;
  serie: (coin: Coin) => string;
  pruefen: (coin: Coin) => boolean;
}

interface Fach {
  nr: number;
  bis: number;
  coins: Coin[];
}

const vergleichen = new Intl.Collator('de', { numeric: true }).compare;
const anzahl = (n: number) => n + (n === 1 ? ' Münze' : ' Münzen');
const umfang = (n: number) => n + (n === 1 ? ' Blatt' : ' Blätter');
const fachName = (f: Fach) => f.nr === f.bis ? 'Fach ' + f.nr : 'Fächer ' + f.nr + '–' + f.bis;
const blattname = (b: Bereich) => {
  const nr = 'Blatt ' + b.blatt;
  return b.name && b.name !== nr ? nr + ' · ' + b.name : nr;
};

export function albumIndex(data: Collection) {
  const bereiche = Object.values(data.bereiche).sort((a, b) => a.blatt - b.blatt);
  return {
    blaetter: Map.groupBy(bereiche, (b) => b.album),
    jeBlatt: Map.groupBy(data.muenzen, (c) => c.bereich),
    jeAlbum: Map.groupBy(data.muenzen, (c) => c.album),
  };
}

// Fotos belegen den damaligen Aufnahmeort. Die Rasterbelegung kommt allein vom heutigen Standort.
export function blattfotos(b: Bereich, fotos: Record<string, Photo>) {
  return Object.values(fotos).filter((p) => p.album === b.album && p.blatt === b.blatt &&
    (p.seite === 'vorn' || p.seite === 'hinten'));
}

export function blattplan(coins: Coin[]) {
  const nummer = (n: number | null) => n != null && Number.isSafeInteger(n) && n > 0;
  const zeilen = Map.groupBy(coins, (c) => nummer(c.reihe) && nummer(c.fach) ? c.reihe : null);
  const ohneFach = zeilen.get(null) ?? [];
  zeilen.delete(null);
  let belegt = 0;
  let spalten = 1;
  let erstes = Infinity;
  let letztes = 0;
  const reihen = [...zeilen].map(([nr, stuecke]) => {
    const faecher: Fach[] = [];
    const plaetze = Map.groupBy(stuecke, (c) => c.fach!);
    belegt += plaetze.size;
    for (const [fach, liste] of [...plaetze].sort(([a], [b]) => a - b)) {
      erstes = Math.min(erstes, fach);
      letztes = Math.max(letztes, fach);
      // Nur innere Lücken darstellen. Auch bei sehr hohen Nummern bleibt der Aufwand pro Stück begrenzt.
      const vorher = faecher.at(-1)?.nr;
      if (vorher != null && fach > vorher + 1) {
        if (fach - vorher > 7) faecher.push({ nr: vorher + 1, bis: fach - 1, coins: [] });
        else for (let i = vorher + 1; i < fach; i++) faecher.push({ nr: i, bis: i, coins: [] });
      }
      liste.sort((a, b) => vergleichen(a.lage ?? '', b.lage ?? '') || seat(a, b));
      faecher.push({ nr: fach, bis: fach, coins: liste });
    }
    spalten = Math.max(spalten, Math.min(8, faecher.length));
    return { nr: nr!, faecher, stuecke, start: 1 };
  }).sort((a, b) => a.nr - b.nr);
  // Gleiche Fachnummern untereinander ausrichten, ohne am Rand Plätze zu erfinden.
  if (letztes - erstes < 8 && belegt > 0) {
    spalten = letztes - erstes + 1;
    for (const r of reihen) r.start = r.faecher[0].nr - erstes + 1;
  }
  return { reihen, ohneFach, belegt, spalten };
}

const link = (href: string, ...text: Content[]) => node('a', { class: 'album-link', href }, ...text);
const bar = (...inhalt: Content[]) => node('div', { class: 'album-bar' }, ...inhalt);
const notiz = (text: string) => node('p', { class: 'album-note' }, text);
const titelzeile = (text: string, zusatz: string) => node('div', {}, node('h1', {}, text), notiz(zusatz));
const liste = (cls: string, items: HTMLElement[]) =>
  node('ul', { class: cls, role: 'list' }, items.map((item) => node('li', {}, item)));

function suche(label: string, ziel: string, query = '', album?: string) {
  const id = 'album-suche';
  return node('search', {}, node('form', { class: 'album-search', method: 'get', action: ziel },
    node('label', { for: id }, label),
    album && node('input', { type: 'hidden', name: 'aufbewahrung', value: ortFilter(album) }),
    node('input', {
      type: 'search', name: 'q', id, value: query, maxlength: 2048, enterkeyhint: 'search',
      autocorrect: 'off', autocapitalize: 'none', spellcheck: 'false',
    }),
    node('button', { type: 'submit' }, icon('search'), 'Suchen')));
}

function miniatur(coins: Coin[], crop: Optionen['crop']) {
  const plan = blattplan(coins);
  const mini = node('span', { class: 'album-mini', 'aria-hidden': 'true' });
  if (!plan.reihen.length) {
    mini.append(coins.length ? crop(coins[0]) : icon('albums'));
    return mini;
  }
  // Bei großen Blättern nur den Ausschnitt der ersten vier Reihen bebildern.
  mini.style.setProperty('--album-cols', String(plan.spalten));
  for (const r of plan.reihen.slice(0, 4)) {
    const zeile = span('album-micro', r.faecher.slice(0, plan.spalten).map((f) =>
      f.coins.length ? crop(f.coins[0]) : span('album-gap')));
    zeile.style.setProperty('--album-start', String(r.start));
    mini.append(zeile);
  }
  return mini;
}

export function renderAlben(root: HTMLElement, data: Collection, params: URLSearchParams, options: Optionen): void {
  const { crop, pruefen, serie } = options;
  const { blaetter, jeBlatt, jeAlbum } = albumIndex(data);
  const body = node('div', { class: 'album-body' });
  root.replaceChildren(body);
  const id = params.get('bereich');
  const blatt = id && Object.hasOwn(data.bereiche, id) ? data.bereiche[id] : undefined;
  const key = blatt?.album ?? params.get('album');
  const album = key && Object.hasOwn(data.alben, key) ? data.alben[key] : undefined;
  const kachel = (href: string, text: string, details: string, coins: Coin[], zuletzt = false) =>
    node('a', { href, class: zuletzt ? 'album-card album-recent' : 'album-card' },
      miniatur(coins, crop), node('strong', {}, text),
      node('small', {}, details, zuletzt && ' · Zuletzt geöffnet'));

  if (!id && !key) {
    const q = params.get('q') ?? '';
    const begriffe = normalize(q).split(/\s+/);
    const alben = Object.values(data.alben).filter((a) => {
      if (a.art !== 'Album') return false;
      const text = normalize([a.id, a.name, a.land].join(' '));
      return begriffe.every((wort) => text.includes(wort));
    }).sort((a, b) => vergleichen(a.name, b.name));
    const n = alben.reduce((summe, a) => summe + (blaetter.get(a.id)?.length ?? 0), 0);
    body.append(titelzeile('Alben', (alben.length === 1 ? '1 Album' : alben.length + ' Alben') + ' · ' + umfang(n)),
      suche('Alben nach Name, Kennung oder Land suchen', paths.albums, q));
    if (q) body.append(link(paths.albums, 'Alle Alben anzeigen'));
    if (!alben.length) body.append(notiz(q ? 'Keine passenden Alben gefunden.' : 'Noch keine Alben angelegt.'));
    body.append(liste('album-cards', alben.map((a) => {
      const seiten = blaetter.get(a.id) ?? [];
      const coins = jeAlbum.get(a.id) ?? [];
      const erste = seiten.find((b) => jeBlatt.has(b.id));
      return kachel(address('albums', { album: a.id }), a.name, umfang(seiten.length) + ' · ' + anzahl(coins.length),
        erste ? jeBlatt.get(erste.id)! : coins);
    })));
    body.append(node('h2', {}, 'Weitere Aufbewahrung'), bar(
      link(address('coins', { aufbewahrung: ortFilter(null) }), 'Lose Münzen · ' + (jeAlbum.get(null)?.length ?? 0)),
      link('/aufbewahrung', 'Weitere Behälter'), link(paths.pages, 'Blattfotos')));
    return;
  }

  if (!album || (id && !blatt)) {
    body.append(link(paths.albums, 'Alle Alben'),
      titelzeile(id ? 'Blatt nicht gefunden' : 'Album nicht gefunden', 'Bitte die aktuelle Übersicht öffnen.'));
    return;
  }
  const pruefung = params.get('pruefen') === '1';
  const prueffilter = pruefung ? '1' : '';
  const seiten = blaetter.get(album.id) ?? [];
  const alle = jeAlbum.get(album.id) ?? [];
  const ziel = (b: Bereich, ansicht = '') => address('albums', { bereich: b.id, pruefen: prueffilter, ansicht });
  const ausgewaehlt = history.state?.focus || params.get('muenze');
  function muenze(c: Coin, cls: string, ...inhalt: Content[]) {
    return node('a', {
      href: coinPath(c.id), 'data-id': c.id, class: cls,
      'aria-current': c.id === ausgewaehlt && 'true',
    }, ...inhalt);
  }
  const stueck = (c: Coin) => muenze(c, 'album-item', crop(c),
    span('album-label', node('strong', {}, titel(c, data.ausgaben[c.typ]) + ' · ' + year(c)),
      node('small', {}, c.id + ' · ' + standort(c))), icon('right'));
  function filter(ort: Record<string, string>, coins: Coin[]) {
    const auswahl = (wert: boolean, text: string) => node('a', {
      class: 'album-chip', 'aria-current': pruefung === wert && 'page',
      href: address('albums', { ...ort, pruefen: wert ? '1' : '' }),
    }, text);
    return bar(auswahl(false, 'Alle · ' + coins.length),
      auswahl(true, 'Zu prüfen · ' + coins.filter(pruefen).length));
  }
  if (!blatt) {
    const zuletzt = params.get('zuletzt') ?? history.state?.blatt;
    body.append(link(paths.albums, 'Alle Alben'), titelzeile(album.name, umfang(seiten.length) + ' · ' + anzahl(alle.length)),
      bar(link(address('coins', { aufbewahrung: ortFilter(album.id) }), 'Alle Münzen dieses Albums'),
        link('/aufbewahrung/' + encodeURIComponent(album.id), 'Aufbewahrung')),
      suche('Münzen in diesem Album suchen', pruefung ? paths.check : paths.coins, '', album.id),
      filter({ album: album.id }, alle));
    const kacheln: HTMLElement[] = [];
    for (const b of seiten) {
      const coins = jeBlatt.get(b.id) ?? [];
      const offen = coins.filter(pruefen).length;
      if (pruefung && !offen) continue;
      const info = anzahl(coins.length) + (offen ? ' · ' + offen + ' zu prüfen' : '');
      const a = kachel(ziel(b), blattname(b), info, coins, b.id === zuletzt);
      a.onclick = (event) => {
        if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey)
          history.replaceState({ ...history.state, blatt: b.id }, '');
      };
      kacheln.push(a);
    }
    const direkt = alle.filter((c) => !c.bereich && (!pruefung || pruefen(c)));
    if (kacheln.length) body.append(liste('album-cards', kacheln));
    else if (!direkt.length) body.append(notiz(pruefung ? 'Keine offenen Prüfungen.' : 'Noch keine Blätter erfasst.'));
    if (direkt.length) body.append(node('h2', {}, 'Ohne Blatt'), liste('album-list', direkt.map(stueck)));
    return;
  }

  const coins = jeBlatt.get(blatt.id) ?? [];
  const plan = blattplan(coins);
  const position = seiten.indexOf(blatt);
  const ansicht = params.get('ansicht') === 'liste' ? 'liste' : '';
  const zurueck = seiten[position - 1];
  const weiter = seiten[position + 1];
  const ort = { bereich: blatt.id, ansicht, muenze: params.get('muenze') ?? '' };
  const blaettern = (b: Bereich, vorher: boolean) => node('a', {
    href: ziel(b, ansicht), class: vorher ? 'album-prev' : 'album-next',
    'aria-label': vorher ? 'Vorheriges Blatt' : 'Nächstes Blatt',
  }, icon('right'));
  body.append(bar(
    link(address('albums', { album: album.id, zuletzt: blatt.id, pruefen: prueffilter }), 'Zum Album · ' + album.name),
    span('album-turns', zurueck && blaettern(zurueck, true), weiter && blaettern(weiter, false))),
    titelzeile(blattname(blatt), anzahl(coins.length) + ' · ' + plan.belegt +
      (plan.belegt === 1 ? ' belegtes Fach' : ' belegte Fächer')));
  const umschalten = filter(ort, coins);
  umschalten.append(link(address('albums', { ...ort, ansicht: ansicht ? '' : 'liste', pruefen: prueffilter }),
    ansicht ? 'Fächer' : 'Liste'));
  body.append(umschalten);
  const serien = [...new Set(coins.map(serie).filter(Boolean))].sort(vergleichen);
  if (serien.length) body.append(bar(serien.map((q) => link(address('series', { q }), q, icon('right')))));
  if (ort.muenze && !coins.some((c) => c.id === ort.muenze))
    body.append(notiz('Die gewählte Münze ist diesem Blatt nicht mehr zugeordnet.'));

  const auswahl = pruefung ? coins.filter(pruefen) : coins;
  if (!auswahl.length) body.append(notiz(pruefung ? 'Keine offenen Prüfungen.' : 'Auf diesem Blatt ist keine Münze erfasst.'));
  else if (ansicht) body.append(liste('album-list', [...auswahl].sort(seat).map(stueck)));
  else {
    const sichtbar = new Set(auswahl);
    function fach(f: Fach) {
      const beschriftung = node('small', {}, fachName(f));
      if (!f.coins.length) return span('album-cell album-unknown',
        beschriftung, span('album-gap', '?'), node('small', {}, 'Nicht erfasst'));
      const treffer = f.coins.filter((c) => sichtbar.has(c));
      if (!treffer.length) return span('album-cell album-unknown', beschriftung, node('small', {}, 'Kein Prüfhinweis'));
      const c = treffer[0];
      if (f.coins.length === 1)
        return muenze(c, 'album-cell', beschriftung, crop(c), node('strong', {}, year(c)),
          node('small', {}, titel(c, data.ausgaben[c.typ])));
      const offen = treffer.some((m) => m.id === ausgewaehlt);
      return node('details', { class: 'album-stack', open: offen },
        node('summary', {}, beschriftung, crop(c), node('strong', {}, f.coins.length + ' Stück')),
        treffer.map((m) => muenze(m, 'album-layer', crop(m),
          span('album-label', node('strong', {}, m.lage || m.id), node('small', {}, year(m) + ' · ' + m.id)))));
    }

    const reihen = plan.reihen.filter((r) => r.stuecke.some((c) => sichtbar.has(c)));
    const aktiv = reihen.find((r) => r.stuecke.some((c) => c.id === ausgewaehlt)) ?? reihen[0];
    const raster = node('div', { class: 'album-sheet' + (plan.spalten > 3 && reihen.length > 1 ? ' album-wide' : '') });
    raster.style.setProperty('--album-cols', String(plan.spalten));
    const matrix = node('div', { class: 'album-matrix' });
    raster.append(matrix);
    for (const r of reihen) {
      const titel = 'Reihe ' + r.nr;
      const nummer = 'album-reihe-' + r.nr;
      const zeile = node('section', { class: 'album-row', id: nummer },
        node('h2', {}, titel), liste('album-slots', r.faecher.map(fach)));
      const punkte = node('span', { class: 'album-dots', 'aria-hidden': 'true' },
        r.faecher.map((f) => span(!f.coins.length ? 'album-gap' :
          f.coins.some((c) => c.id === ausgewaehlt) ? 'album-mark' : 'album-dot')));
      const wahl = button('album-pick', { 'aria-controls': nummer }, titel, punkte);
      zeile.style.setProperty('--album-start', String(r.start));
      punkte.style.setProperty('--album-start', String(r.start));
      function markieren(gewaehlt: boolean) {
        zeile.classList.toggle('album-active', gewaehlt);
        wahl.setAttribute('aria-pressed', String(gewaehlt));
      }
      markieren(r === aktiv);
      wahl.onclick = () => {
        raster.querySelector('.album-active')?.classList.remove('album-active');
        matrix.querySelector('[aria-pressed="true"]')?.setAttribute('aria-pressed', 'false');
        markieren(true);
        zeile.scrollIntoView({ block: 'nearest' });
      };
      matrix.append(wahl);
      raster.append(zeile);
    }
    body.append(raster);
    const ohne = plan.ohneFach.filter((c) => sichtbar.has(c));
    if (ohne.length) body.append(node('h2', {}, 'Ohne Fachangabe'), liste('album-list', ohne.map(stueck)));
  }
  const fotos = blattfotos(blatt, data.fotos);
  if (fotos.length) body.append(node('details', { class: 'album-original' },
    node('summary', {}, 'Originalfotos des Blatts'),
    notiz('Die Fotos zeigen den Aufnahmezeitpunkt. Für die aktuelle Belegung gilt die Fachansicht.'),
    bar(fotos.map((p, i) => link('/fotos/' + encodeURIComponent(p.id),
      (p.seite === 'vorn' ? 'Vorderseite' : 'Rückseite') + ' · Foto ' + (i + 1))))));
  if (ort.muenze && !history.state?.focus) {
    body.querySelector('a[data-id][aria-current]')?.scrollIntoView({ block: 'nearest' });
  }
}
