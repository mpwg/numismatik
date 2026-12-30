// SPDX-License-Identifier: AGPL-3.0-or-later
import { button, node } from './dom.js';
import type { Coin, CoinType } from './export.js';
import { haendlerliste, type Haendlerliste } from './haendler.js';

export function haendlerDialog(
  modul: string,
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
  const hinweis = node(
    'p',
    { class: 'meta' },
    'Prüfe die Beobachtungen auf private Angaben. Änderungen gelten nur für dieses PDF.',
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
      node('h2', { id: 'haendler-titel' }, 'Münzliste'),
      node('div', { class: 'space' }, node('label', {}, 'Umfang ', umfang), anzahl),
      hinweis,
    ),
    vorschau,
    node('div', { class: 'haendler-aktionen' }, fehler, close, download),
  );
  close.onclick = () => dialog.close();
  dialog.onclose = () => dialog.remove();

  function anzeigen() {
    const liste = haendlerliste(umfang.value === 'alle' ? alle : treffer, typen, entwuerfe);
    download.disabled = !liste.anzahl;
    anzahl.textContent = liste.anzahl + (liste.anzahl === 1 ? ' Münze' : ' Münzen');
    fehler.textContent = '';
    vorschau.replaceChildren();
    if (!liste.anzahl) vorschau.append('Für diese Auswahl gibt es keine Münzen.');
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
    vorschau.scrollTop = 0;
    download.onclick = async () => {
      download.disabled = umfang.disabled = vorschau.inert = true;
      download.textContent = 'PDF wird erstellt …';
      fehler.textContent = '';
      try {
        const renderer: typeof import('./haendler-pdf.js') = await import(modul);
        const blob = await renderer.pdf(liste);
        if (!dialog.open) return;
        const url = URL.createObjectURL(blob);
        node('a', { href: url, download: 'Münzliste.pdf' }).click();
        window.setTimeout(() => URL.revokeObjectURL(url), 4000);
      } catch {
        fehler.textContent = 'Das PDF konnte nicht erstellt werden. Bitte erneut versuchen.';
      } finally {
        download.disabled = umfang.disabled = vorschau.inert = false;
        download.textContent = 'PDF herunterladen';
      }
    };
  }
  umfang.onchange = anzeigen;
  anzeigen();
  document.body.append(dialog);
  dialog.showModal();
}
