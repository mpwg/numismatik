// SPDX-License-Identifier: AGPL-3.0-or-later
import { node, span } from './dom.js';
import { titel, weiterePruefung, year, type Coin, type Collection } from './export.js';
import { address, coinPath, icon, paths } from './navigation.js';

interface Anzeige {
  schreiben: boolean;
  serien: number;
  pruefen: (coin: Coin) => boolean;
  crop: (coin: Coin) => HTMLElement;
}

export function sammlungsstand(data: Collection, pruefen: Anzeige['pruefen']) {
  const coins = data.muenzen;
  const offen = coins.filter(pruefen);
  const letzte = [...coins].sort((a, b) => Number(b.id.slice(1)) - Number(a.id.slice(1))).slice(0, 4);
  return {
    letzte,
    alben: Object.values(data.alben).filter((a) => a.art === 'Album').length,
    offen: offen.length,
    fotos: offen.filter((c) => c.neueFotos).length,
    jahr: offen.filter((c) => c.jahrStatus !== 'abgelesen').length,
    weitere: offen.filter(weiterePruefung).length,
    typ: offen.filter((c) => !c.typSicher).length,
  };
}

export function renderSammlung(root: HTMLElement, data: Collection, option: Anzeige) {
  const stand = sammlungsstand(data, option.pruefen);
  const zahl = new Intl.NumberFormat('de-AT');
  const mehr = (href: string, label: string) => node('a', { href }, label, icon('arrow'));
  const kennzahl = (href: string, symbol: Parameters<typeof icon>[0], n: number, label: string) =>
    node('a', { href }, icon(symbol), span('', node('strong', {}, zahl.format(n)), label));
  const pruefgrund = (grund: string, n: number, text: string) =>
    node('a', { href: address('check', { grund }) }, text, span('', zahl.format(n)), icon('right'));
  const recent = stand.letzte.map((c) =>
    node(
      'a',
      { href: coinPath(c.id), 'data-id': c.id },
      span('home-photo', option.crop(c)),
      node('strong', {}, titel(c, data.ausgaben[c.typ])),
      span('', [c.land, year(c)].filter(Boolean).join(' · ')),
    ),
  );
  root.replaceChildren(
    node(
      'div',
      { class: 'home' },
      node(
        'div',
        { class: 'home-top' },
        node('h1', {}, 'Meine Sammlung'),
        option.schreiben &&
          node('a', { class: 'home-new', href: '/aufnahmen/neu' }, icon('plus'), 'Neue Aufnahme'),
      ),
      node(
        'nav',
        { class: 'home-counts', 'aria-label': 'Sammlungsübersicht' },
        kennzahl('#catalog', 'coins', data.muenzen.length, data.muenzen.length === 1 ? 'Münze' : 'Münzen'),
        kennzahl(paths.albums, 'albums', stand.alben, stand.alben === 1 ? 'Album' : 'Alben'),
        kennzahl(paths.series, 'series', option.serien, option.serien === 1 ? 'Serie' : 'Serien'),
        kennzahl(paths.check, 'review', stand.offen, 'Zu prüfen'),
      ),
      node(
        'details',
        { class: 'home-details' },
        node('summary', {}, 'Zuletzt erfasst und offene Prüfungen'),
        node(
          'div',
          { class: 'home-panels' },
          node(
            'section',
            {},
            node('div', { class: 'home-top' }, node('h2', {}, 'Zuletzt erfasst')),
            recent.length
              ? node('div', { class: 'home-recent' }, recent)
              : node('p', {}, 'Bisher sind keine Münzen erfasst.'),
          ),
          node(
            'section',
            {},
            node(
              'div',
              { class: 'home-top' },
              node('h2', {}, 'Zu prüfen'),
              mehr(paths.check, 'Alle offenen Prüfungen'),
            ),
            stand.offen
              ? node(
                  'div',
                  { class: 'home-tasks' },
                  pruefgrund('fotos', stand.fotos, 'Neue Fotos zur Auswertung'),
                  pruefgrund('jahr', stand.jahr, 'Jahrgang unsicher'),
                  pruefgrund('typ', stand.typ, 'Bestimmung unsicher'),
                  stand.weitere > 0 && pruefgrund('weitere', stand.weitere, 'Weitere offene Prüfungen'),
                )
              : node('p', {}, 'Keine offenen Prüfungen.'),
          ),
        ),
      ),
    ),
  );
}
