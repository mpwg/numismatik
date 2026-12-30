// SPDX-License-Identifier: AGPL-3.0-or-later
import { button, node } from './dom.js';
import type { Coin, CoinType } from './export.js';
import { haendlerliste, type Haendlerliste } from './haendler.js';

export function haendlerDialog(
  modul: string,
  odsModul: string,
  treffer: Coin[],
  alle: Coin[],
  typen: ReadonlyMap<string, CoinType>,
) {
  // Beim Wechsel des Umfangs bleiben Kürzungen erhalten, beim Schließen verfallen sie.
  const entwuerfe = new WeakMap<Coin, Haendlerliste['offen'][number]>();
  const umfang = node(
    'select',
    { autofocus: true },
    new Option('Bestätigte Suchtreffer', 'treffer'),
    new Option('Gesamte Sammlung', 'alle'),
  );
  const ausgabe = node(
    'select',
    {},
    new Option('PDF · Übersicht', 'pdf'),
    new Option('ODS · Übersicht', 'ods'),
    new Option('ODS · Komplett', 'komplett'),
  );
  const hinweis = node(
    'p',
    { class: 'meta' },
    'Prüfe die Beobachtungen auf private Angaben. Änderungen gelten nur für die Übersicht.',
  );
  const anzahl = node('strong', { role: 'status' });
  const vorschau = node('div', {
    class: 'haendler-inhalt',
    tabindex: 0,
    'aria-label': 'Vorschau',
    role: 'region',
  });
  const download = button('solid', {}, 'PDF herunterladen');
  const close = button('outline', {}, 'Schließen');
  const fehler = node('p', { role: 'alert' });
  const dialog = node(
    'dialog',
    { id: 'haendler', 'aria-labelledby': 'haendler-titel' },
    node(
      'header',
      {},
      node('div', { class: 'space' }, node('h2', { id: 'haendler-titel' }, 'Münzliste'), anzahl),
      node(
        'div',
        { class: 'haendler-auswahl' },
        node('label', {}, 'Umfang', umfang),
        node('label', {}, 'Ausgabe', ausgabe),
      ),
      hinweis,
    ),
    vorschau,
    node('div', { class: 'haendler-aktionen' }, fehler, close, download),
  );
  close.onclick = () => dialog.close();
  dialog.onclose = () => dialog.remove();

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
    const format = ausgabe.value === 'pdf' ? 'PDF' : 'ODS';
    const liste = komplett ? null : haendlerliste(items, typen, entwuerfe);
    download.disabled = !items.length;
    download.textContent = format + ' herunterladen';
    anzahl.textContent = items.length + (items.length === 1 ? ' Münze' : ' Münzen');
    fehler.textContent = '';
    hinweis.hidden = true;
    vorschau.replaceChildren();
    if (!items.length) vorschau.append('Für diese Auswahl gibt es keine Münzen.');
    else if (liste) uebersicht(liste);
    else
      vorschau.append(
        node('h3', {}, 'Komplett mit Bildern'),
        node(
          'p',
          {},
          'Diese Datei enthält private Angaben wie Standorte, Werte und Originalnotizen. Kürzungen aus der Übersicht gelten hier nicht.',
        ),
        node(
          'p',
          { class: 'haendler-stueck' },
          'Drei Tabellenblätter enthalten die einzelnen Münzen, ihre Werte und die Aufnahmen mit eingebetteten Bildern.',
        ),
      );
    vorschau.scrollTop = 0;
    download.onclick = async () => {
      download.disabled = umfang.disabled = ausgabe.disabled = vorschau.inert = true;
      download.textContent = format + ' wird erstellt …';
      fehler.textContent = '';
      try {
        let blob: Blob;
        if (format === 'PDF' && liste) {
          const renderer: typeof import('./haendler-pdf.js') = await import(modul);
          blob = await renderer.pdf(liste);
        } else {
          const ods: typeof import('./ods.js') = await import(odsModul);
          blob = liste
            ? await ods.uebersicht(liste)
            : await ods.komplett(items, (text) => {
                if (!dialog.open) throw new DOMException('Abgebrochen', 'AbortError');
                download.textContent = text;
              });
        }
        if (!dialog.open) return;
        const url = URL.createObjectURL(blob);
        node('a', {
          href: url,
          download: komplett ? 'Münzliste-Komplett.ods' : 'Münzliste.' + format.toLowerCase(),
        }).click();
        window.setTimeout(() => URL.revokeObjectURL(url), 4000);
      } catch (error) {
        fehler.textContent =
          error instanceof Error
            ? error.message
            : 'Die Datei konnte nicht erstellt werden. Bitte erneut versuchen.';
      } finally {
        download.disabled = umfang.disabled = ausgabe.disabled = vorschau.inert = false;
        download.textContent = format + ' herunterladen';
      }
    };
  }
  ausgabe.onchange = umfang.onchange = anzeigen;
  anzeigen();
  document.body.append(dialog);
  dialog.showModal();
}
