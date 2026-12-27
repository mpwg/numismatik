// SPDX-License-Identifier: AGPL-3.0-or-later

import { node } from './dom.js';

export const paths = {
  compare: '/vergleich',
  coins: '/muenzen',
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
  sort: 'sortierung',
} as const;

export const fieldIds = Object.keys(fields) as (keyof typeof fields)[];
export const coinPath = (id: string) => paths.coins + '/' + encodeURIComponent(id);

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
    path === '/' || path === '/index.html'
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
  'Sammlung',
  [paths.coins, 'Münzen'],
  [paths.compare, 'Vergleich'],
  [paths.series, 'Prägeserien'],
  [paths.all, 'Fotos'],
  [paths.pages, 'Blätter'],
  [paths.lists, 'Checklisten'],
);
const review = section(
  'Prüfen',
  [paths.check, 'Prüfliste'],
  [paths.expert, 'Begutachtung'],
  [paths.values, 'Wert & Quellen'],
);
const storage = section('Aufbewahrung', ['/aufbewahrung', 'Behälter']);
const intake = section('Aufnahmen', ['/aufnahmen', 'Eingang'], ['/aufnahmen/neu', 'Neue Aufnahme']);
const admin = section(
  'Verwaltung',
  ['/verwaltung', 'Übersicht'],
  ['/verwaltung/sicherungen', 'Sicherungen'],
  ['/verwaltung/integritaet', 'Integrität'],
  ['/verwaltung/erstimport', 'Erstimport'],
);

export function navigation(path: string, role: Role) {
  const canCreate = role === 'bearbeiten' || role === 'verwalten';
  const areas = [
    collection,
    review,
    storage,
    canCreate ? intake : { ...intake, pages: intake.pages.slice(0, 1) },
  ];
  if (role === 'verwalten') areas.push(admin);

  // Detailseiten behalten ihre übergeordnete Übersicht, unabhängig von der HTML-Vorlage.
  const [, root] = path.split('/');
  const parent = root === 'bereiche' ? storage.start : root === 'belege' ? intake.start : '/' + root;
  const area = areas.find((a) => a.pages.some((p) => p.href === parent)) ?? collection;
  const page =
    area.pages.find((p) => p.href === path) ?? area.pages.find((p) => p.href === parent) ?? area.pages[0];
  // Auch bei reinem Lesezugriff muss der Eingang von der Detailseite aus wählbar sein.
  let detail: string | undefined;
  if (root === 'belege') detail = 'Beleg';
  else if (root === 'aufnahmen' && path !== page.href && path !== '/aufnahmen/neu')
    detail = path.endsWith('/entwurf') ? 'Entwurf' : 'Serie';
  return { areas, area, page, canCreate, detail };
}

function selector(label: string, nav: Element, detail?: string) {
  const select = node('select', { 'aria-label': label });
  const links = Array.from(nav.querySelectorAll('a'));
  for (const link of links) {
    const current = !detail && link.hasAttribute('aria-current');
    select.add(new Option(link.textContent, link.pathname, current, current));
  }
  if (detail) {
    const option = new Option(detail, '', true, true);
    option.disabled = true;
    select.add(option);
  }
  select.disabled = select.length === 1;
  const current = select.selectedIndex;
  select.onchange = () => {
    const target = select.selectedIndex;
    // Dieselben Links und dieselbe Verlassenswarnung wie am Desktop benutzen.
    // Bei Abbruch und Rückkehr aus dem Browsercache bleibt die Anzeige korrekt.
    select.selectedIndex = current;
    if (target !== current) links[target]?.click();
  };
  return select;
}

export function mountNavigation(role: Role, path = location.pathname) {
  const header = document.querySelector('header')!;
  const main = header.querySelector('.areas')!;
  const sub = header.querySelector('.subpages')!;
  const compact = header.querySelector('.compact')!;
  const create = header.querySelector<HTMLAnchorElement>('.create')!;
  const { areas, area, page, canCreate, detail } = navigation(path, role);
  create.hidden = !canCreate || location.pathname === create.pathname;
  main.replaceChildren(
    ...areas.map(({ start: href, label }) =>
      node('a', { href, 'aria-current': href === area.start && 'true' }, label),
    ),
  );
  sub.setAttribute('aria-label', area.label);
  sub.replaceChildren(
    ...area.pages.map(({ href, label }) => {
      const link = node('a', { href, 'aria-current': href === page.href && 'page' }, label);
      if (href === create.pathname && href === path) link.onclick = (event) => event.preventDefault();
      return link;
    }),
  );
  compact.replaceChildren(
    selector('Hauptbereich', main),
    node('span', { 'aria-hidden': 'true' }, '›'),
    selector('Unterseite', sub, detail),
  );
  return page.label;
}

export function reviewCount(count: number) {
  const link = document.querySelector<HTMLAnchorElement>('.subpages a[href="/begutachtung"]');
  if (link) link.replaceChildren('Begutachtung ', node('span', { class: 'count' }, String(count)));
}
