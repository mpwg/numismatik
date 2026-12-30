// SPDX-License-Identifier: AGPL-3.0-or-later
// Auf langsamen Verbindungen sind die ersten echten Fundorte als normale
// Links nutzbar, während die Anwendung für Dialoge und Filter noch lädt.
import { pageSize, readStart, session, type StartPage } from './api.js';
import { node, span } from './dom.js';
import { standort, titel, year } from './labels.js';
import { address, coinPath, mountNavigation, paths, type Role } from './navigation.js';

function present(data: StartPage, role: Role) {
  const element = (id: string) => document.getElementById(id)!;
  const query = document.querySelector<HTMLInputElement>('#q')!;
  const list = element('comparison');
  mountNavigation(role, paths.coins);
  document.body.dataset.navigation = role;
  element('albumName').textContent = 'Bestandsübersicht';
  element('heading').textContent = 'Meine Sammlung';
  element('meta').textContent = data.gesamt + (data.gesamt === 1 ? ' Münze' : ' Münzen');
  element('hero').hidden = element('catalog').hidden = false;
  element('intro').hidden = true;
  element('catalog').querySelectorAll<HTMLInputElement>('button,select,input:not(#q)')
    .forEach(control => { control.disabled = true; });
  const exportLink = document.querySelector<HTMLAnchorElement>('#archive-nav a[data-export]');
  const updateQuery = () => {
    if (exportLink) exportLink.href = address('export', { q: query.value });
    list.hidden = !!query.value.trim();
    element('hits').textContent = list.hidden ? 'Die Suche startet, sobald der Katalog geladen ist …' : 'Suche wird vorbereitet …';
  };
  query.oninput = updateQuery;
  updateQuery();
  list.replaceChildren(
    node('div', { class: 'line labels' },
      ['Wahl', 'Beide Seiten', 'Münze und Fundort', 'Fotoeindruck und Besonderheiten', 'Sammlerwert'].map(t => span('', t))),
    ...data.muenzen.map(c => {
      const link = { href: coinPath(c.id), 'data-id': c.id };
      return node('article', { class: 'line' },
        span('picker', c.ausgewaehlt ? '✓' : ''),
        node('a', { ...link, class: 'pair', 'aria-label': 'Fotos und Details für ' + c.id },
          span('crop'), span('crop')),
        node('div', { class: 'entry' }, node('a', link,
          span('id', c.id), node('strong', {}, titel(c, data.ausgaben[c.typ]) + ' · ' + year(c)),
          span('place', [c.land, standort(c)].filter(Boolean).join(' · ')))),
        node('a', { ...link, class: 'observ' }, span('tag', c.einschaetzung),
          c.erhaltung && span('quality', c.erhaltung), span('comment', c.beobachtung)),
        node('div', { class: 'money' }, node('a', { ...link, 'aria-label': 'Details zu ' + c.id }, 'Details ↗')));
    }),
  );
  element('loading').hidden = true;
  performance.mark('start-bereit');
}

// Die beiden Module teilen nur die laufende Anfrage dieses Dokuments.
// Ist das Hauptmodul bereits angekommen, kann es direkt selbst rendern.
const pending = Promise.all([session(), readStart(pageSize).catch(() => null)]);
window.archivStart = pending;
void pending.then(async ([{ rolle }, data]) => {
  if (document.readyState === 'loading') {
    await new Promise<void>(resolve => {
      document.addEventListener('readystatechange', () => resolve(), { once: true });
    });
  }
  if (window.archivStart === pending && data?.muenzen.length) present(data, rolle);
}).catch(() => {
  // Das Hauptmodul meldet Fehler über dieselbe Promise ohne neue Anfrage.
});
