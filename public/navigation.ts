// SPDX-License-Identifier: AGPL-3.0-or-later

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
      ? 'compare'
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
