// SPDX-License-Identifier: AGPL-3.0-or-later
import { button, node } from './dom.js';
import type { Coin, CoinType } from './export.js';
import { haendlerliste, type Haendlerliste } from './haendler.js';

async function serverExport(
  items: Coin[],
  hoch: boolean,
  signal: AbortSignal,
  fortschritt: (mb: number) => void,
) {
  const typ = 'application/vnd.oasis.opendocument.spreadsheet';
  const antwort = await fetch('/api/v1/export.ods', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Numismatik': '1' },
    body: JSON.stringify({ muenzen: items.map(({ id, version }) => ({ id, version })), hoch }),
    redirect: 'manual',
    cache: 'no-store',
    signal,
  });
  if (!antwort.ok || !antwort.body || antwort.headers.get('Content-Type') !== typ) {
    const fehler = await antwort.json().catch(() => null);
    throw new Error(typeof fehler?.error === 'string' ? fehler.error : 'Export fehlgeschlagen. Bitte neu laden.');
  }
  let bytes = 0;
  const stream = antwort.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(teil, controller) {
      bytes += teil.byteLength;
      fortschritt(Math.floor(bytes / 1_000_000));
      controller.enqueue(teil);
    },
  }));
  return new Response(stream, { headers: { 'Content-Type': typ } }).blob();
}

export function renderExport(
  root: HTMLElement,
  treffer: Coin[],
  alle: Coin[],
  typen: ReadonlyMap<string, CoinType>,
  zurueck: string,
  filter: Record<string, string>,
  csv: (items: Coin[]) => Promise<void>,
) {
  // Beim Wechsel des Umfangs bleiben Kürzungen erhalten, beim Verlassen der Seite verfallen sie.
  const gefiltert = Object.keys(filter).some((key) => key !== 'sortierung');
  const entwuerfe = new WeakMap<Coin, Haendlerliste['offen'][number]>();
  const umfang = node(
    'select',
    {},
    gefiltert && new Option('Bestätigte Suchtreffer', 'treffer'),
    new Option('Gesamte Sammlung', 'alle'),
  );
  const ausgabe = node(
    'select',
    {},
    new Option('PDF · Übersicht', 'pdf'),
    new Option('ODS · Übersicht', 'ods'),
    new Option('ODS · Komplett', 'komplett'),
    new Option('CSV · Münzindex', 'csv'),
  );
  const hinweis = node(
    'p',
    { class: 'meta' },
    'Prüfe die Beobachtungen auf private Angaben. Änderungen gelten nur für die Übersicht.',
  );
  const anzahl = node('strong', { role: 'status' });
  const vorschau = node('div', {
    class: 'haendler-inhalt',
    'aria-label': 'Vorschau',
    role: 'region',
  });
  const hoch = node('input', { type: 'checkbox' });
  const abbrechen = button('link', { hidden: true }, 'Abbrechen');
  const fortschritt = node('span', { 'aria-live': 'polite' });
  const download = button('solid', {}, 'PDF herunterladen');
  const suche = node(
    'a',
    { class: 'link', href: zurueck },
    gefiltert ? 'Zurück zur Suche' : 'Münzen auswählen',
  );
  const fehler = node('p', { role: 'alert' });
  const seite = node(
    'section',
    { id: 'haendler', 'aria-labelledby': 'haendler-titel' },
    node('div', { class: 'kicker' }, 'Export'),
    node('div', { class: 'space' }, node('h1', { id: 'haendler-titel' }, 'Münzliste'), anzahl),
    node(
      'div',
      { class: 'export-kontext' },
      node(
        'span',
        {},
        gefiltert
          ? (filter.pruefliste ? 'Zu prüfen' : 'Bestätigte Suchtreffer') +
              (filter.q ? ' · „' + filter.q + '“' : '') +
              ' · alle Seiten'
          : 'Grenze die Auswahl bei Bedarf in der Übersicht ein.',
      ),
      suche,
    ),
    node(
      'div',
      { class: 'haendler-auswahl' },
      node('label', {}, 'Umfang', umfang),
      node('label', {}, 'Ausgabe', ausgabe),
      download,
    ),
    node('div', { class: 'export-kontext' }, fortschritt, abbrechen),
    fehler,
    hinweis,
    vorschau,
  );
  root.replaceChildren(seite);

  function uebersicht(liste: Haendlerliste) {
    for (const g of liste.gruppen) {
      vorschau.append(
        node('h3', {}, g.titel),
        ...g.details.map((text) => node('p', { class: 'haendler-typ' }, text)),
        node(
          'ul',
          {},
          g.zeilen.map((text) => node('li', {}, text)),
        ),
      );
    }
    if (liste.offen.length) {
      vorschau.append(node('h3', {}, 'Noch nicht eindeutig bestimmt'));
    }
    hinweis.hidden = !liste.offen.some((c) => c.beobachtung !== undefined);
    for (const c of liste.offen) {
      const row = node('div', { class: 'haendler-stueck' }, c.beschreibung);
      if (c.beobachtung !== undefined) {
        const input = node('textarea', { rows: 2 }, c.beobachtung);
        input.oninput = () => {
          c.beobachtung = input.value;
        };
        row.append(node('label', {}, 'Beobachtung', input));
      }
      vorschau.append(row);
    }
  }

  function anzeigen() {
    const items = umfang.value === 'alle' ? alle : treffer;
    const komplett = ausgabe.value === 'komplett';
    const index = ausgabe.value === 'csv';
    const format = index ? 'CSV' : ausgabe.value === 'pdf' ? 'PDF' : 'ODS';
    const liste = komplett || index ? null : haendlerliste(items, typen, entwuerfe);
    download.disabled = !items.length;
    download.textContent = format + ' herunterladen';
    anzahl.textContent = items.length + (items.length === 1 ? ' Münze' : ' Münzen');
    fehler.textContent = '';
    hinweis.hidden = true;
    vorschau.replaceChildren();
    if (!items.length) vorschau.append('Für diese Auswahl gibt es keine Münzen.');
    else if (liste) {
      vorschau.append(node('h2', {}, 'Vorschau'));
      uebersicht(liste);
    } else if (index)
      vorschau.append(
        node('h2', {}, 'Münzindex ohne Bilder'),
        node(
          'p',
          {},
          'Eine Zeile pro Münze mit Standorten, Werten und Originalnotizen. Kürzungen aus der Übersicht gelten hier nicht.',
        ),
      );
    else
      vorschau.append(
        node('h2', {}, 'Komplett mit Bildern'),
        node(
          'p',
          {},
          'Diese Datei enthält private Angaben wie Standorte, Werte und Originalnotizen. Kürzungen aus der Übersicht gelten hier nicht.',
        ),
        node(
          'p',
          { class: 'haendler-stueck' },
          'Der Server erstellt drei Tabellenblätter mit Münzen, Werten und Aufnahmen. Alle Bilder sind eingebettet.',
        ),
        node('label', { class: 'export-hoch' }, hoch, 'Hohe Bildauflösung'),
        node('p', { class: 'meta' }, 'Standardmäßig sind die Bilder für die Tabelle optimiert. Hohe Auflösung bis 1024 Pixel dauert länger und vergrößert die Datei.'),
      );
    vorschau.scrollTop = 0;
    download.onclick = async () => {
      download.disabled = umfang.disabled = ausgabe.disabled = vorschau.inert = true;
      download.textContent = format + ' wird erstellt …';
      fehler.textContent = '';
      const abbruch = new AbortController();
      abbrechen.onclick = () => abbruch.abort();
      try {
        if (index) return await csv(items);
        let blob: Blob;
        if (!liste) {
          abbrechen.hidden = false;
          fortschritt.textContent = 'Der Server erstellt die Datei …';
          let zuletzt = 0;
          blob = await serverExport(items, hoch.checked, abbruch.signal, (mb) => {
            if (!seite.isConnected) abbruch.abort();
            if (mb > zuletzt) fortschritt.textContent = 'Vom Server empfangen · ' + mb + ' MB';
            zuletzt = mb;
          });
        } else if (format === 'PDF') {
          const renderer: typeof import('./haendler-pdf.js') = await import(root.dataset.module!);
          blob = await renderer.pdf(liste);
        } else {
          const ods: typeof import('./ods.js') = await import(root.dataset.ods!);
          blob = await ods.uebersicht(liste);
        }
        if (!seite.isConnected || abbruch.signal.aborted) return;
        const url = URL.createObjectURL(blob);
        node('a', {
          href: url,
          download: komplett ? 'Münzliste-Komplett.ods' : 'Münzliste.' + format.toLowerCase(),
        }).click();
        window.setTimeout(() => URL.revokeObjectURL(url), 4000);
      } catch (error) {
        if (abbruch.signal.aborted) return;
        fehler.textContent =
          error instanceof Error
            ? error.message
            : 'Die Datei konnte nicht erstellt werden. Bitte erneut versuchen.';
      } finally {
        abbrechen.hidden = true;
        fortschritt.textContent = '';
        download.disabled = umfang.disabled = ausgabe.disabled = vorschau.inert = false;
        download.textContent = format + ' herunterladen';
      }
    };
  }
  ausgabe.onchange = umfang.onchange = anzeigen;
  anzeigen();
}
