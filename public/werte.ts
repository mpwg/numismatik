// SPDX-License-Identifier: AGPL-3.0-or-later
// Öffentliche Typdaten. Schlüssel und Jahrgangstabellen siehe https://de.numista.com/<Nummer>.
export const bankUrl = 'https://www.oenb.at/themen/bargeld/bargeldservices/schilling-tausch.html';
export const fxUrl = 'https://www.ecb.europa.eu/stats/exchange/eurofxref/shared/pdf/2026/12/20261223.pdf';
export const asOf = '26.12.2026';

interface Rule {
  years: number[];
  title: string;
  detail: string;
  secondary?: boolean;
}

interface Quote {
  rate: number;
  terms: string;
  url: string;
}

interface Series {
  ats: number;
  grams: number;
  first: number;
  last: number;
  gaps?: number[];
  silver?: boolean;
  quote?: Quote;
  note: string;
  rules: Rule[];
  // Ausgewählte Katalogvergleiche für „sehr schön“, keine Einzelbewertungen.
  ss?: Record<number, number>;
}

const zinc = {
  rate: 1.5,
  terms: 'Altzink, Höchstsatz ab 5 kg',
  url: 'https://www.schrott24.at/altmetall-ankauf/zink/zink-alt/',
};
const aluminium = {
  rate: 0.3,
  terms: 'Aluschrott',
  url: 'https://www.platinen-handel.at/ankaufpreise/kabel-und-metall',
};
const silver = {
  rate: 579.99,
  terms: 'Silber 640, sortiert ab 1 kg Feinsilber, kleinere Mengen auf Anfrage',
  url: 'https://www.zimmermann-muenzen.de/ankauf/silber/',
};

// SEK je EUR, EZB vom 23.12.2026. Nur für in SEK ausgewiesene Vergleichswerte.
const sek = (amount: number) => Math.round((amount / 11.2235) * 100) / 100;
const sets = (years: number[]): Rule => ({
  years,
  title: 'Satzprägung prüfen',
  detail:
    'Kursmünzensatz oder Sonderqualität möglich. Originalverpackung und Herkunft prüfen. Einen Satz vollständig lassen.',
});
const proof = (years: number[]): Rule => ({
  years,
  title: 'Polierte Platte prüfen',
  detail:
    'Numista führt hier nur Polierte Platte (PP). Jahr, spiegelnden Grund, Relief und Herkunft prüfen. Abrieb kann den Aufpreis mindern.',
});
const early = (years: number[]): Rule => ({
  years,
  title: 'Nur bei besonderer Prägequalität',
  secondary: true,
  detail:
    'Neben der Umlaufprägung gibt es Polierte Platte (PP). Bei spiegelnden Feldern und scharfem Relief die Herkunft klären. Glanz allein genügt nicht.',
});
const overlap: Rule = {
  years: [1968],
  title: 'Silber oder Kupfernickel?',
  detail:
    'Ohne Hülle wiegen. 5,2 g sprechen für Silber 640 (3,328 g fein, kein OeNB-Tausch), 4,8 g für Kupfernickel (OeNB rund 0,36 €). Beide tragen 1968.',
};

const series = new Map<number, Series>([
  [
    746,
    {
      ats: 0.01,
      grams: 1.8,
      first: 1947,
      last: 1947,
      quote: zinc,
      note: 'Alle Stücke tragen 1947, auch spätere Prägungen bis 1950. Der Jahrgang allein grenzt keine seltenere Ausgabe ein. Auf unversehrte Zinkoberflächen achten.',
      rules: [],
      ss: { 1947: 0.45 },
    },
  ],
  [
    745,
    {
      ats: 0.02,
      grams: 0.9,
      first: 1950,
      last: 1994,
      quote: aluminium,
      gaps: [1953, 1955, 1956, 1958, 1959, 1960, 1961, 1963],
      note: 'Bei den letzten Satzjahrgängen ist die genaue Prägequalität gesondert zu klären.',
      rules: [
        {
          years: [1964],
          title: 'Kleine Auflage und PP',
          detail:
            '173.000 reguläre Stücke. Für eine zertifizierte PP (NGC PF66) erzielte Katz am 24.07.2024 in Auktion 133, Los 1034, 39 € vor Aufgeld.',
        },
        {
          ...proof([1967]),
          detail:
            'Nur 13.000 PP. Eine NGC PR66 erzielte bei Heritage am 11.03.2020 in Auktion 232011, Los 62206, 45 USD inkl. Aufgeld.',
        },
        proof([1969, 1970, 1971, 1990]),
        sets([1992, 1993, 1994]),
        early([1950, 1951, 1952, 1954, 1957, 1962]),
      ],
      ss: { 1964: sek(6.1), 1970: sek(2.7) },
    },
  ],
  [
    744,
    {
      ats: 0.05,
      grams: 2.5,
      first: 1948,
      last: 1994,
      quote: zinc,
      gaps: [1949, 1952, 1954, 1956, 1958, 1959, 1960],
      note: 'Bläschen im Zink sind kein Beleg für eine Überprägung.',
      rules: [
        {
          years: [1948, 1950],
          title: 'Überprägung suchen',
          detail:
            'Im Streiflicht nach Resten einer älteren Pfennigprägung unter dem Münzbild suchen, etwa weiteren Buchstaben oder Ziffern. Beide Seiten vergleichen.',
        },
        proof([1969, 1970, 1971]),
        sets([1993, 1994]),
        {
          years: [1981, 1983],
          title: 'Kleine Auflage',
          detail:
            '450.000 bzw. 501.000 Umlaufstücke. Zusätzlich gibt es PP. Oberfläche und Erhaltung vergleichen.',
        },
        early([1951, 1957, 1963]),
        {
          years: [1961],
          title: 'Erhaltung vergleichen',
          secondary: true,
          detail: '3,429 Mio. reguläre Stücke. Bei Umlaufspuren ist kein deutlicher Aufpreis belegt.',
        },
      ],
      ss: { 1948: 0.3, 1950: 0.2, 1951: 0.21, 1961: 0.22, 1981: 0.41 },
    },
  ],
  [
    654,
    {
      ats: 0.1,
      grams: 1.1,
      first: 1951,
      last: 2001,
      quote: aluminium,
      gaps: [1954, 1956, 1958, 1960],
      note: 'Großer Adler mit schmalem Rand oder kleiner Adler mit breitem Rand. Krone und Buchstaben vergleichen. Ein Aufpreis ist damit allein nicht belegt.',
      rules: [sets([1999, 2000, 2001]), early([1951, 1952, 1953, 1955, 1957, 1959, 1962, 1963])],
      ss: { 1951: sek(3.1), 1961: sek(2), 1962: sek(1.2), 1963: sek(1.5) },
    },
  ],
  [
    655,
    {
      ats: 0.5,
      grams: 3,
      first: 1959,
      last: 2001,
      note: 'Bei späten Jahrgängen die Satzprägung von der normalen Ausgabe unterscheiden, insbesondere 2000.',
      rules: [
        {
          years: [1964],
          title: 'Erhaltung und Variante prüfen',
          detail:
            '5,331 Mio. Umlaufstücke. Katz erzielte am 24.07.2024 in Auktion 133, Los 1036, 34 € vor Aufgeld. Die Erhaltung ist im Vergleich nicht angegeben, daher kein Stückwert.',
        },
        sets([1998, 1999, 2000, 2001]),
        early([1959, 1960, 1961, 1962, 1963]),
      ],
      ss: { 1959: sek(3.8), 1960: sek(2.7), 1961: sek(3.5), 1962: sek(2.8), 1963: sek(2.4), 1964: sek(3.3) },
    },
  ],
  [
    740,
    {
      ats: 1,
      grams: 4.2,
      first: 1959,
      last: 2001,
      note: 'Bei Umlaufstücken lohnt vor allem ein Blick auf die Erhaltung. 2000 gibt es auch als reguläre Prägung.',
      rules: [
        {
          years: [1983],
          title: 'Hoch stehende Jahreszahl',
          detail:
            'Abstand der Jahreszahl zum Rand mit einem zweiten Stück vergleichen. Numista führt die höhere Stellung separat, ein Aufpreis ist offen.',
        },
        sets([1999, 2001]),
        early([1959, 1960, 1961, 1962, 1963]),
      ],
      ss: { 1959: sek(3), 1960: sek(5), 1961: sek(3.9), 1962: sek(1.8), 1963: sek(2.4) },
    },
  ],
  [
    742,
    {
      ats: 5,
      grams: 4.8,
      first: 1968,
      last: 2001,
      note: 'Der erste Kupfernickel-Jahrgang sieht der Silberausgabe sehr ähnlich.',
      rules: [
        overlap,
        {
          years: [1976],
          title: 'Kleine Auflage',
          detail:
            '1,458 Mio. reguläre Stücke gegenüber 17,96 Mio. im Jahr 1974. Bei wenig Abrieb Pferd und Reiter prüfen. Auch PP ist bekannt. Numista nennt für unzirkulierte Normalprägungen rund 2,14 €.',
        },
        sets([1999, 2001]),
      ],
      ss: { 1968: sek(8.7), 1976: sek(4.8) },
    },
  ],
  [
    743,
    {
      ats: 10,
      grams: 6.25,
      first: 1974,
      last: 2001,
      note: 'Kupfernickel mit Nickelkern. Frühere Silberzehner haben andere Umtauschbedingungen.',
      rules: [
        {
          years: [1977],
          title: 'Kleine Auflage',
          detail:
            '3,804 Mio. reguläre Stücke gegenüber 13,46 Mio. im Vorjahr. Relief auf Abrieb prüfen. Eine kleinere Auflage garantiert keinen Mehrerlös.',
        },
        sets([1999, 2001]),
      ],
      ss: { 1977: sek(5.6) },
    },
  ],
  [
    741,
    {
      ats: 5,
      grams: 5.2,
      first: 1960,
      last: 1968,
      silver: true,
      quote: silver,
      note: 'Silber 640 mit 3,328 g Feinsilber. Bei gleichem Motiv das Gewicht kontrollieren.',
      rules: [overlap],
      ss: { 1968: 5 },
    },
  ],
  [
    1941,
    {
      ats: 10,
      grams: 7.5,
      first: 1957,
      last: 1973,
      silver: true,
      quote: silver,
      note: 'Silber 640 mit 4,8 g Feinsilber. Ab 1974 den anderen Typ prüfen.',
      gaps: [1960, 1961, 1962, 1963],
      rules: [
        {
          years: [1964],
          title: 'Kleine Silberauflage',
          detail: '187.000 reguläre Stücke sowie 27.000 PP. Prägequalität und Abrieb prüfen.',
        },
      ],
      ss: { 1964: sek(98) },
    },
  ],
]);

export function seriesFor(id?: number | null) {
  return id ? series.get(id) : undefined;
}

export interface Issue {
  name?: string;
  motiv?: string;
  praegeserie?: string;
  katalog?: number | null;
}

// Öffentliche Typdaten nach https://de.numista.com/<Nummer>.
// Die Jahrgänge beziehen sich auf den Typ, nicht auf jedes einzelne Stück.
const historical = new Map<number, string>([
  [4962, 'Österreichischer Gulden · 1868–1872'],
  [7003, 'Österreichische Krone · 1912–1916'],
  [9781, 'Erster Schilling · 1924–1926'],
  [6223, 'Erster Schilling · 1925–1932'],
  [1944, 'Erster Schilling · 1925–1938'],
  [10087, 'Erster Schilling · 1934–1935'],
  [739, 'Zweiter Schilling · 1946–1957'],
  [2586, 'Reichsmark · Zink · 1940–1945'],
  [1917, 'Reichsmark · Zink · 1940–1944'],
  [1929, 'Reichsmark · Zink · 1940–1945'],
]);

export function seriesYears(id: number) {
  const series = seriesFor(id);
  if (!series) return '';
  return series.first === series.last ? String(series.first) : series.first + '–' + series.last;
}

function description(t: Issue | undefined, id: number | null) {
  if (typeof t?.praegeserie === 'string' && t.praegeserie.trim()) return t.praegeserie.trim();
  if (!id) return undefined;
  const range = seriesYears(id);
  return range ? 'Zweiter Schilling · ' + range : historical.get(id);
}

// Für Gruppen nur belegte Serien verwenden, ohne den Zeitraum des einzelnen Typs.
export function seriesName(t?: Issue) {
  const name = description(t, t?.katalog ?? null) ?? '';
  return name.replace(/(?:\s*·\s*\d{4}|(?:\s*·)?\s+\(?\d{4}\s*[-–—]\s*\d{4}\)?)$/, '').trim();
}

const numista = 'https://de.numista.com/';
const link = (id: number, metal?: string) => ({
  id,
  url: numista + id,
  label: 'Numista #' + id + (metal ? ' · ' + metal + ' ' + seriesYears(id) : ''),
});

export function seriesDetails(t?: Issue, confirmed = true) {
  const n = t?.katalog;
  const id = typeof n === 'number' && Number.isInteger(n) && n > 0 && n <= 10_000_000_000 ? n : null;
  const name = description(t, id);
  const links = id ? [link(id)] : [{ id: null, url: numista, label: 'Numista' }];
  if (name) return { name, confirmed, links };

  // Nur Vergleichstypen, nie als Bestimmung oder zur Wertberechnung verwenden.
  const title = typeof t?.name === 'string' ? t.name : '';
  const motif = typeof t?.motiv === 'string' ? t.motiv.trim() : '';
  if (!id) {
    const five = /^5\s+Schilling\b/i.test(title) && /Lipizzaner/i.test(motif);
    const ten = /^10\s+Schilling\b/i.test(title) && /Goldhaube/i.test(motif);
    if (five || ten) {
      return {
        name: 'Zweiter Schilling · Legierung offen', confirmed: false,
        links: [link(five ? 741 : 1941, 'Silber'), link(five ? 742 : 743, 'Kupfernickel')],
      };
    }
    if (/Franz Joseph I\b/i.test(title)) {
      if (/^1\s+Gulden\b/i.test(title)) return { name: 'Österreichischer Gulden', confirmed: false, links };
      if (/^1\s+Forint\b/i.test(title)) return { name: 'Ungarischer Gulden', confirmed: false, links };
      if (/^1\s+Korona\b/i.test(title)) return { name: 'Ungarische Krone', confirmed: false, links };
    }
  }
  return { name: '', confirmed: false, links };
}

export function seriesInfo(t?: Issue, confirmed = true) {
  const details = seriesDetails(t, confirmed);
  const motif = typeof t?.motiv === 'string' ? t.motiv.trim() : '';
  const text = details.name
    ? (details.confirmed ? 'Serie' : 'Mögliche Serie') + ' · ' + details.name
    : 'Serie offen · ' + (motif || 'Münztyp prüfen');
  return { text, links: details.links };
}

export function seriesLine(t?: Issue, confirmed = true) {
  const info = seriesInfo(t, confirmed);
  const line = document.createElement('div');
  line.className = 'issue';
  const text = document.createElement('span');
  text.textContent = info.text;
  line.append(text);
  for (const { url, label } of info.links) {
    const a = document.createElement('a');
    a.href = url;
    a.textContent = label;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    line.append(a);
  }
  return line;
}

export function perPiece(grams: number, rate: number) {
  return (grams / 1000) * rate;
}

// Der eingebettete JS-Interpreter hat kein Intl. Für die wenigen festen
// Preisformate dieselbe Dezimaldarstellung wie in der Webansicht verwenden.
const euros = typeof Intl === 'undefined'
  ? {format: (n: number) => n.toFixed(5).replace(/(\.\d{2}.*?)0+$/, '$1').replace('.', ',')}
  : new Intl.NumberFormat('de-AT', { maximumFractionDigits: 5, minimumFractionDigits: 2 });
export const amount = (value: number) => euros.format(value) + ' €';

interface Specimen {
  land: string;
  jahr: number | null;
  jahrStatus: string;
  typSicher: boolean;
}

export function assess(c: Specimen, id?: number | null, nominalConflict = false) {
  const type = seriesFor(id);
  if (!type || (c.land && !/^(österreich|austria|at)$/i.test(c.land.trim()))) return null;
  const y = c.jahr;
  const conflict = nominalConflict || (y != null && (y < type.first || y > type.last || !!type.gaps?.includes(y)));
  const rule = conflict ? undefined : type.rules.find((r) => y != null && r.years.includes(y));
  const certain = c.typSicher && c.jahrStatus === 'abgelesen' && y != null && !conflict;
  const title = nominalConflict
    ? 'Nennwert und Typ widersprechen sich'
    : conflict
      ? 'Jahr passt nicht zum Typ'
      : (rule?.title ?? (type.silver ? 'Silbergehalt prüfen' : ''));
  const detail = nominalConflict
    ? 'Nennwert, Typbezeichnung und Katalognummer am Original abgleichen.'
    : conflict
      ? 'Jahreszahl, Motiv und Material am Original abgleichen.'
      : (rule?.detail ?? type.note);
  const bank =
    !c.typSicher || conflict ? null : type.silver ? 'Umtauschfrist abgelaufen' : amount(type.ats / 13.7603);
  const quote = type.quote;
  const metal = !bank
    ? null
    : quote
      ? amount(perPiece(type.grams, quote.rate)) + ' bei ' + amount(quote.rate) + '/kg · ' + quote.terms
      : 'Ankauf offen. Gleichstand mit OeNB bei ' +
        amount(Math.round((((type.ats / 13.7603) * 1000) / type.grams) * 100) / 100) +
        '/kg.';
  const ss = certain ? type.ss?.[y] : undefined;
  const alternatives = rule === overlap;
  const priority = !title ? 0 : rule?.secondary ? 1 : 2;
  const hint = title && !certain && !conflict ? 'Möglich · ' + title : title;
  return { type, hint, detail, priority, bank, metal, ss, conflict, certain, alternatives };
}
