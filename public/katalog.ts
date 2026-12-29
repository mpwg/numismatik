// SPDX-License-Identifier: AGPL-3.0-or-later
import type { Coin, CoinType, Photo, Side } from './export.js';
import { coinPath } from './navigation.js';
import { button, node, span } from './dom.js';
import { treffer, type Merkmale, type Suchfilter } from './suche.js';

export interface Auswahl {
  sicher: Coin[];
  moeglich: Coin[];
}

interface Archiv {
  coins: () => Coin[];
  index: Map<string, Merkmale>;
  types: Map<string, CoinType>;
  seat: (a: Coin, b: Coin) => number;
  albumText: (key: string | null) => string;
  locationText: (c: Coin) => string;
  label: (c: Coin) => string;
  photoFor: (c: Coin, side: Side) => Photo | null;
  image: (p: Photo, alt: string, large: boolean) => HTMLImageElement;
  crop: (c: Coin, side: Side) => HTMLElement;
  pin: (c: Coin, side: Side) => HTMLElement | null;
  schreiben: () => boolean;
  add: (a: Auswahl) => void;
  mitBestand: (aktion: () => void) => void;
  open: (c: Coin, coins: Coin[]) => void;
}

const vergleichen = new Intl.Collator('de', { numeric: true }).compare;
const anzahl = (a: Auswahl) => a.sicher.length + a.moeglich.length;
const summe = (a: Auswahl) =>
  (a.sicher.length ? a.sicher.length + ' Stück' : 'Kein bestätigtes Stück') +
  (a.moeglich.length ? ' · ' + a.moeglich.length + ' zu prüfen' : '');

function aktion(text: string, run: () => void, cls = 'link') {
  const b = button(cls, {}, text);
  b.onclick = run;
  return b;
}

function gruppe(titel: string, zahl: string, inhalt: () => HTMLElement) {
  const d = node(
    'details',
    { class: 'bestand-gruppe' },
    node('summary', {}, span('', titel), span('bestand-zahl', zahl)),
  );
  // Auch bei großen Serien erst beim Öffnen Bilder und Untergruppen anlegen.
  d.ontoggle = () => {
    if (d.open && !d.lastElementChild?.matches('div')) d.append(inhalt());
  };
  return d;
}

export function katalog(a: Archiv) {
  function auswahl(filter: Suchfilter, bestand = a.coins()): Auswahl {
    const aus: Auswahl = { sicher: [], moeglich: [] };
    for (const c of bestand) {
      const status = treffer(a.index.get(c.id)!, filter);
      if (status !== 'nein') aus[status].push(c);
    }
    return aus;
  }

  function zeile(c: Coin) {
    const material = a.types.get(c.typ)?.material;
    return button(
      'fundort-zeile',
      {},
      a.crop(c, 'vorn'),
      span(
        'fundort-inhalt',
        node('strong', {}, a.label(c)),
        material && span('', c.typSicher ? material : 'Möglich · ' + material),
        span('', a.locationText(c)),
        span('id', c.id),
      ),
    );
  }

  function blatt(coins: Coin[]) {
    const root = node('div', { class: 'fundort-blatt' });
    const bilder = node('div', { class: 'fundort-fotos' });
    const liste = node('div', { class: 'fundort-reihen' });
    const marken = new Map<Coin, HTMLElement[]>();
    const zeilen = new Map<Coin, HTMLButtonElement>();
    function markieren(c: Coin) {
      for (const [coin, knopf] of zeilen) {
        knopf.setAttribute('aria-pressed', String(coin === c));
        for (const pin of marken.get(coin) ?? []) pin.classList.toggle('aktiv', coin === c);
      }
    }
    // Die Bilder belegen die Aufnahme. Der heutige Standort steht direkt am Stück.
    const fotos = new Map<Photo, HTMLElement>();
    for (const c of coins) {
      const platz = zeile(c);
      zeilen.set(c, platz);
      const pins: HTMLElement[] = [];
      for (const seite of ['vorn', 'hinten'] as const) {
        const p = a.photoFor(c, seite);
        const pin = a.pin(c, seite);
        if (!p || !pin) continue;
        let bild = fotos.get(p);
        if (!bild) {
          const alt = p.seite === 'hinten' ? 'Rückansicht' : 'Aufnahme ' + p.seite;
          bild = node('div', { class: 'sheet' }, a.image(p, alt, false));
          fotos.set(p, bild);
          const abweichend = p.album !== c.album || p.blatt !== c.blatt;
          bilder.append(
            node(
              'figure',
              {},
              bild,
              node(
                'figcaption',
                {},
                node(
                  'a',
                  { href: '/fotos/' + encodeURIComponent(p.id) },
                  abweichend
                    ? [alt, p.album, p.blatt && 'Blatt ' + p.blatt].filter(Boolean).join(' · ')
                    : alt,
                ),
              ),
            ),
          );
        }
        // In der Übersicht wählt der Bildpunkt zuerst die passende Zeile aus.
        delete pin.dataset.id;
        pin.onclick = (event) => {
          event.preventDefault();
          markieren(c);
          platz.focus();
        };
        pins.push(pin);
        bild.append(pin);
      }
      marken.set(c, pins);
      platz.onclick = () => {
        markieren(c);
        pins[0]?.scrollIntoView({ block: 'center' });
      };
      const link = node('a', { href: coinPath(c.id), 'aria-label': 'Details zu ' + c.id }, 'Details');
      link.onclick = (event) => {
        if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
        event.preventDefault();
        a.open(c, coins);
      };
      liste.append(node('div', { class: 'fundort-eintrag' }, platz, link));
    }
    markieren(coins[0]);
    root.append(bilder, liste);
    return root;
  }

  function orte(titel: string, aus: Auswahl) {
    const dialog = node('dialog', {
      class: 'fundorte',
      'aria-label': 'Standorte · ' + titel,
      closedby: 'any',
    });
    const zu = button('icon', { 'aria-label': 'Standorte schließen', autofocus: true }, '×');
    zu.onclick = () => dialog.close();
    dialog.append(node('div', { class: 'detailbar' }, node('strong', {}, titel), zu));
    const body = node('div', { class: 'fundorte-inhalt' });
    body.append(
      node(
        'div',
        { class: 'space' },
        node('strong', {}, summe(aus)),
        a.schreiben() && anzahl(aus) > 0 && aktion('Zur Liste hinzufügen', () => a.add(aus), 'outline'),
      ),
    );
    if (anzahl(aus))
      body.append(
        node(
          'p',
          { class: 'note' },
          'Die Zeilen zeigen den aktuellen Standort. Fotos zeigen die Lage bei der Aufnahme. Von vorn zählen, auch leere Fächer.',
        ),
      );
    for (const gruppeCoins of [aus.sicher, aus.moeglich]) {
      if (!gruppeCoins.length) continue;
      if (gruppeCoins === aus.moeglich) body.append(node('h3', {}, 'Zu prüfen · ' + gruppeCoins.length));
      for (const [album, alle] of Map.groupBy([...gruppeCoins].sort(a.seat), (c) => c.album)) {
        body.append(node('h3', {}, a.albumText(album) + ' · ' + alle.length + ' Stück'));
        for (const [nr, coins] of Map.groupBy(alle, (c) => c.blatt)) {
          const d = gruppe(
            nr ? 'Blatt ' + nr : album ? 'Direkt im Behälter' : 'Lose',
            coins.length + ' Stück',
            () => blatt(coins),
          );
          d.open = !body.querySelector('details');
          body.append(d);
        }
      }
    }
    dialog.append(body);
    dialog.onclose = () => dialog.remove();
    document.body.append(dialog);
    dialog.showModal();
  }

  function typName(typ: string) {
    const t = a.types.get(typ);
    return t ? [t.name, t.material].filter(Boolean).join(' · ') : 'Typ unbestimmt';
  }

  function jahre(titel: string, aus: Auswahl) {
    const inhalt = node('div', { class: 'jahrgaenge' });
    const gruppen = Map.groupBy([...aus.sicher, ...aus.moeglich], (c) => c.typ);
    const unsicher = new Set(aus.moeglich);
    for (const [typ, coins] of [...gruppen].sort(([x], [y]) => vergleichen(typName(x), typName(y)))) {
      const name = typName(typ);
      const knoepfe = node('div', { class: 'jahrknopfe' });
      const nachJahr = Map.groupBy(coins, (c) => {
        const m = a.index.get(c.id)!;
        if (unsicher.has(c) || m.jahr == null) return 0;
        return treffer(m, { typ, jahr: m.jahr }) === 'sicher' ? m.jahr : 0;
      });
      for (const [jahr, stuecke] of [...nachJahr].sort(([x], [y]) => (x || Infinity) - (y || Infinity))) {
        const text = jahr ? String(jahr) : 'Zu prüfen';
        const gruppe = jahr ? { sicher: stuecke, moeglich: [] } : { sicher: [], moeglich: stuecke };
        const b = aktion(text, () => orte(name + ' · ' + text, gruppe), 'jahrknopf');
        b.append(span('', ' × ' + stuecke.length));
        knoepfe.append(b);
      }
      inhalt.append(node('div', { class: 'ausgabe' }, node('strong', {}, name), knoepfe));
    }
    if (anzahl(aus))
      inhalt.append(
        node(
          'div',
          { class: 'find-actions' },
          aktion('Alle Standorte', () => orte(titel, aus)),
          a.schreiben() && aktion('Zur Liste hinzufügen', () => a.add(aus)),
        ),
      );
    else inhalt.append(node('p', {}, 'Kein bestätigtes Stück'));
    return inhalt;
  }

  function uebersicht(titel: string, aus: Auswahl) {
    return gruppe(titel, summe(aus), () => jahre(titel, aus));
  }

  function details(c: Coin) {
    const m = a.index.get(c.id)!;
    return node(
      'section',
      { class: 'verwandt' },
      node('h3', {}, 'Im gesamten Bestand'),
      m.nennwert
        ? uebersicht('Alle ' + m.nennwert, auswahl({ nennwert: m.nennwert }))
        : span('note', 'Nennwert unbestimmt'),
      uebersicht('Dieser Münztyp', auswahl({ typ: m.typ })),
      m.serie
        ? uebersicht('Serie · ' + m.serie, auswahl({ serie: m.serie }))
        : span('note', 'Serie noch unbestimmt'),
    );
  }

  function jahreslink(typ: string, jahr: number) {
    const b = aktion(
      String(jahr),
      () => a.mitBestand(() => orte(typName(typ) + ' · ' + jahr, auswahl({ typ, jahr }))),
      'link jahreslink',
    );
    b.setAttribute('aria-label', jahr + ' im Bestand suchen · ' + typName(typ));
    return b;
  }

  return { auswahl, details, orte, zeile, uebersicht, jahreslink };
}
