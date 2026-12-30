// SPDX-License-Identifier: AGPL-3.0-or-later

import { node } from './dom.js';

export const paths = {
  coins: '/',
  albums: '/alben',
  reports: '/auswertungen',
  compare: '/vergleich',
  export: '/export',
  all: '/fotos',
  pages: '/blaetter',
  check: '/pruefliste',
  expert: '/begutachtung',
  values: '/werte',
  series: '/serien',
  lists: '/checklisten',
} as const;

export type View = keyof typeof paths;
export const fields = {
  q: 'q',
  box: 'aufbewahrung',
  blatt: 'blatt',
  area: 'bereich',
  typ: 'typ',
  rating: 'einschaetzung',
  status: 'jahrstatus',
  rarity: 'hinweis',
  reason: 'grund',
  sort: 'sortierung',
} as const;

export const fieldIds = Object.keys(fields) as (keyof typeof fields)[];
export const coinPath = (id: string) => '/muenzen/' + encodeURIComponent(id);

export function destination(url: URL) {
  const match = /^\/(muenzen|checklisten)\/([^/]+)$/.exec(url.pathname);
  let id = '';
  if (match) {
    try {
      id = decodeURIComponent(match[2]);
    } catch {
      return null;
    }
    if (/[\/\\\0]/.test(id)) return null;
  }
  const path = match ? '/' + match[1] : url.pathname;
  const view =
    path === '/muenzen' || path === '/index.html'
      ? 'coins'
      : (Object.keys(paths) as View[]).find((key) => path === paths[key]);
  if (!view) return null;
  const params = url.searchParams;
  const page = Number(params.get('seite'));
  return { view, id, params, page: Number.isSafeInteger(page) && page > 0 ? page - 1 : 0 };
}

export function address(view: View, params: Record<string, string>, page = 0, id = '') {
  if (view === 'coins' && id) return coinPath(id);
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value) search.set(key, value);
  }
  if (page > 0) search.set('seite', String(page + 1));
  return paths[view] + (id ? '/' + encodeURIComponent(id) : '') + (search.size ? '?' + search : '');
}

export type Role = 'lesen' | 'bearbeiten' | 'verwalten';

function section(label: string, ...entries: [[string, string], ...[string, string][]]) {
  const pages = entries.map(([href, label]) => ({ href, label }));
  return { label, start: pages[0].href, pages };
}

const collection = section(
  'Münzsammlung',
  [paths.coins, 'Übersicht'],
  [paths.albums, 'Alben'],
  [paths.series, 'Serien'],
  [paths.check, 'Zu prüfen'],
  [paths.export, 'Export'],
);
const reports = section(
  'Auswertungen',
  [paths.reports, 'Alle Auswertungen'],
  [paths.reports + '?bereich=bestand', 'Bestand'],
  [paths.reports + '?bereich=mehrfach', 'Mehrfachstücke'],
  [paths.reports + '?bereich=jahrgaenge', 'Serien & Jahrgänge'],
  [paths.reports + '?bereich=wert', 'Wert & Quellen'],
  [paths.reports + '?bereich=qualitaet', 'Erfassungsqualität'],
);
const admin = section(
  'Verwaltung',
  ['/verwaltung', 'Übersicht'],
  ['/verwaltung/sicherungen', 'Sicherungen'],
  ['/verwaltung/integritaet', 'Integrität'],
  ['/verwaltung/erstimport', 'Erstimport'],
);
const tools = section('Werkzeuge',
  ['/aufnahmen', 'Aufnahmen'],
  [paths.lists, 'Checklisten'],
  [paths.expert, 'Begutachtung'],
  ['/aufbewahrung', 'Aufbewahrung'],
);
const aliases: Record<string, string> = {
  '/index.html': paths.coins, '/muenzen': paths.coins, '/vergleich': paths.coins, '/fotos': paths.coins,
  '/bereiche': paths.albums, '/blaetter': paths.albums, '/belege': '/aufnahmen',
  '/werte': paths.reports + '?bereich=wert',
};

export function navigation(path: string, role: Role, query = '') {
  const canCreate = role !== 'lesen';
  const areas = role === 'verwalten' ? [collection, reports, admin] : [collection, reports];
  const root = '/' + path.split('/')[1];
  const key = new URLSearchParams(query).get('bereich');
  const target = root === paths.reports && key ? paths.reports + '?bereich=' + key
    : root === '/verwaltung' ? path : aliases[root] ?? root;
  const candidates = [...areas, tools];
  const area = candidates.find(a => a.pages.some(p => p.href === target))
    ?? candidates.find(a => a.start === root) ?? collection;
  const page = area.pages.find(p => p.href === target) ?? area.pages[0];
  const detail = root === '/belege' ? 'Beleg'
    : root !== '/aufnahmen' || path === '/aufnahmen' || path === '/aufnahmen/neu' ? undefined
    : path.endsWith('/entwurf') ? 'Entwurf' : 'Serie';
  return { areas, area, page, canCreate, detail };
}

const icons = {
  collection: 'M3 4h5v16H3z M8 4h5v16H8z M15 5l4-1 3 15-4 1z M5 16h1 M10 16h1',
  reports: 'M4 20V4m0 16h17M9 15V9m5 6V5m5 10v-4',
  admin: 'M4 7h8m4 0h4M4 17h3m4 0h9M16 7a2 2 0 1 1-4 0 2 2 0 0 1 4 0M11 17a2 2 0 1 1-4 0 2 2 0 0 1 4 0',
  albums: 'M5 3h14a1 1 0 0 1 1 1v17H6a3 3 0 0 1-3-3V5a2 2 0 0 1 2-2z M8 3v13M3 18q0-2 3-2h14M12 7h4',
  series: 'm12 3 10 5-10 5L2 8Z M2 12l10 5 10-5M2 16l10 5 10-5',
  review: 'M15.5 15.5 21 21M18 10A8 8 0 1 1 2 10a8 8 0 0 1 16 0M6.5 10l2.2 2.2L13 8',
  search: 'M16 16l5 5M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0',
  coins: 'M19 5c0 3.5-16 3.5-16 0S19 1.5 19 5M3 5v4c0 3.5 16 3.5 16 0V5M3 9v4q0 2 6 2.5M3 13v4q0 2 7 2.5M22 16a5 5 0 1 1-10 0 5 5 0 0 1 10 0',
  star: 'm12 2 2.8 6.3 6.8.7-5 4.8 1.5 7-6.1-3.5-6.1 3.5 1.5-7-5-4.8 6.8-.7z',
  check: 'm3 6 2 2 4-5M12 6h9M3 13l2 2 4-5M12 13h9M3 20l2 2 4-5M12 20h9',
  camera: 'M3 6h4l2-3h6l2 3h4q1 0 1 2v10q0 2-2 2H4q-2 0-2-2V8q0-2 1-2zM16 13a4 4 0 1 1-8 0 4 4 0 0 1 8 0',
  arrow: 'M4 12h16m-6-6 6 6-6 6', right: 'm9 6 6 6-6 6', plus: 'M4 12h16M12 4v16',
  menu: 'M3 6h18M3 12h18M3 18h18',
};

export function icon(name: keyof typeof icons) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  const shape = document.createElementNS(ns, 'path');
  svg.setAttribute('class', 'mx-icon');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  shape.setAttribute('d', icons[name]);
  svg.append(shape);
  return svg;
}

export function mountNavigation(role: Role, path = location.pathname) {
  const header = document.querySelector<HTMLElement>('.archive-header')!;
  const main = header.querySelector('.areas')!;
  const toggle = header.querySelector<HTMLButtonElement>('.menu-toggle')!;
  const create = header.querySelector<HTMLAnchorElement>('.create')!;
  const { areas, area, page, canCreate } = navigation(path, role, location.search);
  create.hidden = !canCreate || path === create.pathname || path === paths.coins;
  const menu = (open: boolean) => {
    toggle.setAttribute('aria-expanded', String(open));
    toggle.replaceChildren(icon('menu'), open ? 'Schließen' : 'Menü');
    header.classList.toggle('expanded', open);
  };
  menu(false);
  toggle.onclick = () => {
    menu(!header.classList.contains('expanded'));
    toggle.focus({ preventScroll: true });
  };
  header.onkeydown = event => {
    if (event.key === 'Escape' && header.classList.contains('expanded')) {
      menu(false);
      toggle.focus();
    }
  };
  main.replaceChildren();
  for (const section of areas) {
    const active = section === area;
    const glyph = section === collection ? 'collection' : section === reports ? 'reports' : 'admin';
    main.append(node('a', { href: section.start, 'aria-current': active && 'true' }, icon(glyph), section.label));
    if (active) {
      main.append(node('div', { class: 'subpages ' + glyph }, section.pages.map(({ href, label }) =>
        node('a', { href, 'data-export': href === paths.export, 'aria-current': href === page.href && 'page' }, label),
      )));
    }
  }
  const glyphs = ['camera', 'check', 'star', 'albums'] as const;
  header.querySelector('.tool-links')!.replaceChildren(...tools.pages.map(({ href, label }, i) =>
    node('a', { href, 'aria-current': href === page.href && 'page' }, icon(glyphs[i]), label),
  ));
  return page.label;
}

export function reviewCount(count: number) {
  const link = document.querySelector('.tool-links a[href="/begutachtung"]');
  if (link) link.replaceChildren(icon('star'), 'Begutachtung', node('span', { class: 'count' }, String(count)));
}
