// SPDX-License-Identifier: AGPL-3.0-or-later
import { vergleich } from './vergleich.js';
import { node, span } from './dom.js';
import { bewertung, standort, titel, year, type Coin, type Collection } from './export.js';
import { address, coinPath, paths } from './navigation.js';
import { merkmale, treffer } from './suche.js';

const berichte = {
  bestand: ['Bestand', 'Länder, Nennwerte, Jahrzehnte und Alben'],
  mehrfach: ['Mehrfachstücke', 'Gleichen Typ und Jahrgang vergleichen'],
  jahrgaenge: ['Serien & Jahrgänge', 'Bestätigte Jahrgänge je Prägeserie'],
  wert: ['Wert & Quellen', 'OeNB, Sammler, Material und Einzelwerte'],
  qualitaet: ['Erfassungsqualität', 'Fotos, Typen und Jahrgänge'],
} as const;
type Bereich = keyof typeof berichte;
interface Gruppe {
  key: string;
  name: string;
  coins: Coin[];
}

const sortieren = new Intl.Collator('de', { numeric: true }).compare;
const euro = new Intl.NumberFormat('de-AT', { style: 'currency', currency: 'EUR' });
const anzahl = (n: number) => n + (n === 1 ? ' Münze' : ' Münzen');
const jahrOffen = 'Jahrgang unsicher';
const gruppe = (key: string, name: string, coins: Coin[]): Gruppe => ({ key, name, coins });

function belegt(c: Coin) {
  return c.wertMin != null && c.wertMax != null && c.wertMin >= 0 && c.wertMin <= c.wertMax &&
    Number.isFinite(c.wertMax) && !!c.wertQuelle.trim() && !!c.wertStand;
}

// Kennzahlen und Treffer verwenden dieselben Gruppen aus dem vollständigen Katalog.
export function statistik(daten: Collection) {
  const alle = daten.muenzen;
  const eigenschaften = new Map(alle.map((c) => {
    const t = daten.ausgaben[c.typ];
    const { nominal, preis } = bewertung(c, t);
    const m = merkmale(c, t, nominal);
    const jahr = c.jahr != null && treffer(m, { jahr: c.jahr }) === 'sicher' ? c.jahr : null;
    return [c, { ...m, jahr, preis }];
  }));
  const info = (c: Coin) => eigenschaften.get(c)!;
  const beschriftung = (c: Coin) => titel(c, daten.ausgaben[c.typ]) + ' · ' + year(c);

  function verteilung(key: string, name: string, feld: (c: Coin) => string, offen: string, label: (id: string) => string = String) {
    const gruppen = [...Map.groupBy(alle, feld)]
      .sort(([a], [b]) => Number(!a) - Number(!b) || sortieren(label(a), label(b)))
      .map(([id, coins]) => gruppe(key + ':' + id, id ? label(id) : offen, coins));
    return { name, gruppen };
  }
  const bestand = [
    verteilung('land', 'Länder', (c) => c.land.trim(), 'Land unbekannt'),
    verteilung('nennwert', 'Nennwerte', (c) => info(c).nennwertSicher ? info(c).nennwert : '', 'Nennwert unklar'),
    verteilung('jahrzehnt', 'Jahrzehnte', (c) => {
      const jahr = info(c).jahr;
      return jahr == null ? '' : Math.floor(jahr / 10) * 10 + 'er-Jahre';
    }, jahrOffen),
    verteilung('album', 'Aufbewahrung', (c) => c.album ?? '', 'Lose Münzen',
      (id: string) => daten.alben[id]?.name ? daten.alben[id].name + ' · ' + id : id),
  ];

  const schluessel = (c: Coin) => {
    const m = info(c);
    return m.typSicher && m.jahr != null ? c.typ + ':' + m.jahr : '';
  };
  const typen = Map.groupBy(alle, schluessel);
  const unsicher = gruppe('unsicher', 'Typ oder Jahrgang unsicher', typen.get('') ?? []);
  const mehrfach = [...typen]
    .filter(([id, coins]) => id && coins.length > 1)
    .map(([id, coins]) => gruppe('typ:' + id, beschriftung(coins[0]), coins))
    .sort((a, b) => sortieren(a.name, b.name));

  // Ein Jahr kann in einer Serie für mehrere Typen vorkommen.
  const nachSerie = Map.groupBy(alle, (c) => info(c).serieSicher ? info(c).serie : '');
  const ohneSerie = gruppe('ohne-serie', 'Serie unbestimmt oder unsicher', nachSerie.get('') ?? []);
  nachSerie.delete('');
  const serien = [...nachSerie].map(([name, coins]) => {
    const sortiert = Map.groupBy(coins, (c) => info(c).jahr);
    const jahre = [...sortiert]
      .sort(([a], [b]) => (a ?? Infinity) - (b ?? Infinity))
      .map(([jahr, liste]) => gruppe('jahr:' + (jahr ?? '') + ':' + name, jahr ? String(jahr) : jahrOffen, liste));
    return { ...gruppe('serie:' + name, name, coins), jahre, bestaetigt: jahre.length - Number(sortiert.has(null)) };
  }).sort((a, b) => sortieren(a.name, b.name));

  const bewertet = gruppe('bewertungen', 'Belegte Einzelwerte', alle.filter(belegt)
    .sort((a, b) => b.wertMin! - a.wertMin! || b.wertMax! - a.wertMax!));
  const unbewertet = gruppe('ohne-wert', 'Ohne belegten Einzelwert', alle.filter((c) => !belegt(c)));
  const katalog = gruppe('katalog', 'Katalogrichtwerte', alle.filter((c) => info(c).preis != null));
  const summe = bewertet.coins.length ? (['wertMin', 'wertMax'] as const).map((feld) =>
    Math.round(bewertet.coins.reduce((betrag, c) => betrag + c[feld]!, 0) * 100) / 100) : null;

  const paar = (c: Coin) => !!(c.fotoVorn && c.vorn && c.fotoHinten && c.hinten);
  const qualitaet = [
    gruppe('bildpaar', 'Vollständiges Hauptbildpaar', alle.filter(paar)),
    gruppe('jahr', 'Jahrgang abgelesen', alle.filter((c) => info(c).jahr != null)),
    gruppe('typ', 'Münztyp bestätigt', alle.filter((c) => info(c).typSicher)),
    gruppe('bildpaar-fehlt', 'Hauptbildpaar unvollständig', alle.filter((c) => !paar(c))),
    gruppe('jahr-unsicher', jahrOffen, alle.filter((c) => info(c).jahr == null)),
    gruppe('typ-unsicher', 'Münztyp unsicher', alle.filter((c) => !info(c).typSicher)),
    gruppe('neue-fotos', 'Neue Fotos zur Auswertung', alle.filter((c) => (c.neueFotos ?? 0) > 0)),
  ];
  return { bestand, mehrfach, unsicher, serien, ohneSerie, bewertet, unbewertet, katalog, summe, qualitaet, info, beschriftung };
}

function spanne(min: number, max: number) {
  return min === max ? euro.format(min) : euro.formatRange(min, max);
}

const link = (href: string, text: string) => node('a', { class: 'stats-link', href }, text);
const hinweis = (text: string) => node('p', { class: 'stats-info' }, text);
const liste = (zeilen: HTMLElement[]) =>
  node('ul', { class: 'stats-list', role: 'list' }, zeilen.map((z) => node('li', {}, z)));

function zeile(href: string, name: string, zusatz = '', zahl = '', bild?: HTMLElement) {
  return node(
    'a', { class: 'stats-row', href },
    bild,
    span('stats-caption', node('strong', {}, name), zusatz && node('small', {}, zusatz)),
    zahl && span('stats-count', zahl),
    node('span', { class: 'stats-arrow', 'aria-hidden': 'true' }, '›'),
  );
}

function symbol(bereich: Bereich) {
  const d = {
    bestand: 'M4 20V4m0 16h17M9 16v-6m5 6V5m5 11v-4',
    mehrfach: 'M16 9a6 6 0 1 1-12 0 6 6 0 1 1 12 0ZM20 15a6 6 0 0 1-12 1m11-5 1 1',
    jahrgaenge: 'M3 5h18v16H3zM3 10h18M8 3v4m8-4v4M8 15h1m5 0h1',
    wert: 'M19 6a8 8 0 1 0 0 12M4 10h11m-11 4h10',
    qualitaet: 'M4 4h16v16H4zM8 12l3 3 6-7',
  };
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', d[bereich]);
  svg.append(path);
  return span('stats-symbol', svg);
}

export function renderStatistik(
  root: HTMLElement,
  daten: Collection,
  params: URLSearchParams,
  open: (id: string) => void,
  crop: (c: Coin) => HTMLElement,
): void {
  const s = statistik(daten);
  const total = daten.muenzen.length;
  const bereiche = Object.keys(berichte) as Bereich[];
  const bereich = bereiche.find((b) => b === params.get('bereich'));
  const container = node('div', { class: 'stats-body' });
  root.replaceChildren(container);
  function kopf(name: string, text: string) {
    container.append(node('h1', {}, name), hinweis(text));
  }
  function abschnitt(name: string, zeilen: HTMLElement[]) {
    container.append(node('section', { class: 'stats-group' }, node('h2', {}, name), liste(zeilen)));
  }
  if (!bereich) {
    const zahlen = {
      bestand: anzahl(total),
      mehrfach: s.mehrfach.length === 1 ? '1 Gruppe' : s.mehrfach.length + ' Gruppen',
      jahrgaenge: s.serien.length === 1 ? '1 Serie' : s.serien.length + ' Serien',
      wert: daten.muenzen.filter(c => c.vergleichStand).length + ' mit Preisvergleich',
      qualitaet: '',
    };
    kopf('Auswertungen', 'Gesamter Bestand · ' + anzahl(total));
    container.append(liste(bereiche.map((b) =>
      zeile(address('reports', { bereich: b }), berichte[b][0], berichte[b][1], zahlen[b], symbol(b)))));
    return;
  }

  const [name, text] = berichte[bereich];
  const ziel = (filter = '', seite = 0) => address('reports', { bereich, filter }, seite);
  const filter = params.get('filter');
  const pfad = node('nav', { class: 'stats-nav', 'aria-label': 'Pfad der Auswertung' },
    link(paths.reports, 'Auswertungen'), filter && link(ziel(), name));
  container.append(pfad);

  function kennzahl(g: Gruppe, anteil = false, zusatz = '', bild?: HTMLElement) {
    const n = g.coins.length;
    const zeileLink = zeile(ziel(g.key), g.name, zusatz, anteil ? n + ' / ' + total : anzahl(n), bild);
    if (anteil && total) {
      const balken = span('stats-fill');
      balken.style.inlineSize = (100 * n / total) + '%';
      zeileLink.querySelector('.stats-caption')!.append(
        node('span', { class: 'stats-scale', 'aria-hidden': 'true' }, balken),
      );
    }
    return zeileLink;
  }

  function stueck(c: Coin) {
    const m = s.info(c);
    const angaben = [c.id, standort(c)];
    let betrag = '';
    if (bereich === 'mehrfach') {
      angaben.push('Prägestätte ' + (c.praegestaette || 'offen'), 'Prägequalität ' + c.praegequalitaet,
        'Erhaltung ' + c.erhaltung);
    }
    if (bereich === 'wert') {
      if (filter === s.katalog.key && m.preis != null) {
        betrag = euro.format(m.preis);
        angaben.push('Katalog · sehr schön');
      } else if (belegt(c)) {
        betrag = spanne(c.wertMin!, c.wertMax!);
        angaben.push(c.wertQuelle, c.wertStand.split('-').reverse().join('.'));
      }
    }
    if (m.jahrKonflikt) angaben.push('Jahr passt nicht zum Typ');
    const a = zeile(coinPath(c.id), s.beschriftung(c), angaben.join(' · '), betrag, crop(c));
    a.dataset.id = c.id;
    a.onclick = (event) => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button !== 0) return;
      event.preventDefault();
      open(c.id);
    };
    return a;
  }

  if (filter) {
    const gruppen = {
      bestand: s.bestand.flatMap((b) => b.gruppen),
      mehrfach: [...s.mehrfach, s.unsicher],
      jahrgaenge: [s.ohneSerie, ...s.serien, ...s.serien.flatMap((g) => g.jahre)],
      wert: [s.bewertet, s.unbewertet, s.katalog],
      qualitaet: s.qualitaet,
    };
    const auswahl = gruppen[bereich].find((g) => g.key === filter);
    if (!auswahl) {
      kopf('Auswahl nicht gefunden', 'Dieser Filter hat im aktuellen Bestand keine Treffer.');
      return;
    }
    const serie = s.serien.find((g) => g === auswahl || g.jahre.includes(auswahl));
    if (serie && serie !== auswahl) pfad.append(link(ziel(serie.key), serie.name));
    kopf(auswahl.name, anzahl(auswahl.coins.length));
    if (serie) {
      const jahre = node('nav', { class: 'stats-years', 'aria-label': 'Jahrgang auswählen' });
      for (const g of [serie, ...serie.jahre]) {
        const a = link(ziel(g.key), (g === serie ? 'Alle' : g.name) + ' · ' + g.coins.length);
        if (g === auswahl) a.setAttribute('aria-current', 'page');
        jahre.append(a);
      }
      container.append(jahre);
    }
    if (!auswahl.coins.length) {
      container.append(hinweis('In dieser Gruppe gibt es derzeit keine Münzen.'));
      return;
    }
    const seiten = Math.ceil(auswahl.coins.length / 32);
    const nr = Number(params.get('seite'));
    const seite = Number.isSafeInteger(nr) && nr > 0 ? Math.min(nr, seiten) - 1 : 0;
    container.append(liste(auswahl.coins.slice(seite * 32, (seite + 1) * 32).map(stueck)));
    if (seiten > 1) {
      container.append(node('nav', { class: 'stats-nav', 'aria-label': 'Ergebnisseiten' },
        seite > 0 && link(ziel(filter, seite - 1), 'Zurück'),
        'Seite ' + (seite + 1) + ' von ' + seiten,
        seite + 1 < seiten && link(ziel(filter, seite + 1), 'Weiter')));
    }
    return;
  }

  kopf(name, text);
  switch (bereich) {
    case 'bestand':
      if (!total) container.append(hinweis('Noch keine Münzen erfasst.'));
      else for (const b of s.bestand) abschnitt(b.name, b.gruppen.map((g) => kennzahl(g, true)));
      break;
    case 'mehrfach':
      container.append(hinweis('Nur bestätigte Typen und Jahrgänge. Prägestätte, Variante und Erhaltung können abweichen.'));
      if (s.mehrfach.length) {
        abschnitt(s.mehrfach.length === 1 ? '1 Vergleichsgruppe' : s.mehrfach.length + ' Vergleichsgruppen',
          s.mehrfach.map((g) => {
            const c = g.coins[0];
            return kennzahl(g, false, [c.land, daten.ausgaben[c.typ].material, c.typ].filter(Boolean).join(' · '), crop(c));
          }));
      } else container.append(hinweis('Keine bestätigten Mehrfachstücke gefunden.'));
      abschnitt('Zu prüfen', [kennzahl(s.unsicher)]);
      break;
    case 'jahrgaenge':
      container.append(liste(s.serien.map((g) => kennzahl(g, false,
        g.bestaetigt === 1 ? '1 bestätigter Jahrgang' : g.bestaetigt + ' bestätigte Jahrgänge', crop(g.coins[0])))));
      abschnitt('Zu prüfen', [kennzahl(s.ohneSerie)]);
      break;
    case 'wert':
      container.append(vergleich(daten, open));
      container.append(node('a', { class: 'stats-sum', href: ziel(s.bewertet.key) },
        'Summe der belegten Einzelwerte',
        node('strong', {}, s.summe ? spanne(s.summe[0], s.summe[1]) : 'Noch keine Belege'),
        s.bewertet.coins.length + ' von ' + anzahl(total) + ' bewertet',
        span('stats-link', 'Bewertungen ansehen')));
      container.append(liste([kennzahl(s.unbewertet)]));
      if (s.bewertet.coins.length) {
        abschnitt('Höchste Einzelwerte', s.bewertet.coins.slice(0, 4).map(stueck));
        container.append(hinweis('Nach dem unteren Betrag der belegten Spanne sortiert.'));
      }
      abschnitt('Katalog und Quellen', [kennzahl(s.katalog)]);
      container.append(hinweis('Katalogrichtwerte für „sehr schön“ sind in der Summe nicht enthalten.'),
        link(paths.values, 'Wertvergleich und Quellen öffnen'));
      break;
    case 'qualitaet':
      abschnitt('Dokumentation', s.qualitaet.slice(0, 3).map((g) => kennzahl(g, true)));
      abschnitt('Offene Angaben', s.qualitaet.slice(3).map((g) => kennzahl(g)));
      container.append(link(paths.check, 'Zu prüfen'));
      break;
  }
}
