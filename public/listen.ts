// SPDX-License-Identifier: AGPL-3.0-or-later

import { api, identified, identifier, record, RequestError, versioned, type WriteMethod } from './api.js';
import { button, node } from './dom.js';
import { address } from './navigation.js';

type Eintrag = { id: string; muenze: string; gefunden: boolean; version: number };
type Liste = { id: string; name: string; version: number; eintraege: Eintrag[] };
type Hooks = {
  schreiben: () => boolean;
  angezeigt: (name: string, ids: string[]) => void;
  aktualisieren: (aktuell: () => boolean) => Promise<void>;
  zeile: (id: string) => HTMLElement;
  sortieren: (a: string, b: string) => number;
  melden: (message: string) => void;
};

function knopf(text: string, aktion: () => void, klasse = 'link') {
  const el = button(klasse, {}, text);
  el.onclick = () => aktion();
  return el;
}

function haken() {
  return node('input', { type: 'checkbox', autocomplete: 'off' });
}

function namensfeld(wert = '') {
  return node('input', {
    required: true,
    pattern: '.*\\S.*',
    maxlength: 100,
    autocomplete: 'off',
    value: wert,
  });
}

function optionen(listen: Liste[]) {
  const namen = new Map<string, number>();
  for (const l of listen) namen.set(l.name, (namen.get(l.name) ?? 0) + 1);
  return listen.map(
    (l, i) => new Option(namen.get(l.name) === 1 ? l.name : l.name + ' · Liste ' + (i + 1), l.id),
  );
}

function konflikt(error: unknown) {
  return error instanceof RequestError && (error.status === 409 || error.status === 404);
}

function lesen() {
  return api('/checklisten', (v): v is { listen: Liste[] } =>
    record(v) && Array.isArray(v.listen) && v.listen.every(l =>
      versioned(l) && typeof l.name === 'string' && Array.isArray(l.eintraege) &&
      l.eintraege.every(e => versioned(e) && identifier(e.muenze) && typeof e.gefunden === 'boolean'),
    ),
  );
}

function meldung(fehler: unknown) {
  if (konflikt(fehler)) return 'Die Liste oder ein Eintrag hat sich inzwischen geändert. Bitte neu laden und prüfen.';
  return fehler instanceof Error && !(fehler instanceof TypeError)
    ? fehler.message
    : 'Keine Verbindung zum Archiv. Bitte versuche es erneut.';
}

export function checklisten(root: HTMLElement, hooks: Hooks) {
  let aktiv = false;
  let listen: Liste[] = [];
  let auswahl = '';
  let stand = 0;
  let schreibt = 0;
  let nachladen = false;
  let geladen = false;

  const uebersicht = node('ul', { class: 'listen-links' });
  const zurueck = node('a', { href: '/checklisten' }, 'Alle Checklisten');
  const titel = node('h2', {}, 'Checklisten');
  const neu = knopf('Neue Liste', () => bearbeiten(), 'solid');
  const auswahlfeld = node('select', {});
  const wahl = node('label', { class: 'listen-wahl' }, 'Liste auswählen', auswahlfeld);
  const aendern = knopf('Umbenennen', () => bearbeiten(aktuell()));
  const loeschen = knopf('Liste löschen', () => entfernen(aktuell()));
  const werkzeuge = node('div', { class: 'listen-leiste' }, wahl, aendern, loeschen);
  const nurOffen = haken();
  const fortschritt = node('progress', { 'aria-label': 'Gefundene Münzen' });
  const standText = node('strong', { role: 'status' });
  const listenName = node('span', { class: 'listen-name' });
  const status = node(
    'div',
    { class: 'listen-status' },
    node('div', {}, listenName, standText, fortschritt),
    node('label', { class: 'listen-haken' }, nurOffen, 'Nur offene'),
  );
  const zeilen = node('div', {});
  const hinweis = node('p', { class: 'note' }, 'Listen werden geladen …');
  const fehler = node('div', { class: 'check', role: 'alert' });
  fehler.hidden = werkzeuge.hidden = status.hidden = true;
  root.classList.add('checklisten');
  neu.hidden = zurueck.hidden = true;
  root.append(
    zurueck,
    node('div', { class: 'space' }, titel, neu),
    uebersicht,
    werkzeuge,
    status,
    fehler,
    hinweis,
    zeilen,
  );

  function aktuell() {
    return listen.find((l) => l.id === auswahl);
  }

  function eintrag(id: string) {
    const box = haken();
    const label = node('label', { class: 'listen-haken' }, box, 'Gefunden');
    box.setAttribute('aria-label', 'Gefunden · ' + id);
    const weg = button('link', { 'aria-label': 'Entfernen · ' + id }, 'Entfernen');
    const zeile = node('div', { class: 'listen-eintrag' }, label, hooks.zeile(id), weg);
    if (!hooks.schreiben()) {
      label.replaceChildren();
      weg.remove();
    }
    return { zeile, label, box, weg };
  }

  const reihen = new Map<string, ReturnType<typeof eintrag>>();

  function anzeigen(bestand = false) {
    const liste = aktuell();
    titel.textContent = liste?.name ?? (auswahl ? 'Checkliste nicht gefunden' : 'Checklisten');
    zurueck.hidden = !auswahl;
    neu.hidden = aendern.hidden = loeschen.hidden = !hooks.schreiben();
    uebersicht.hidden = !!auswahl;
    uebersicht.replaceChildren(
      ...optionen(listen).map((option) =>
        node('li', {}, node('a', { href: address('lists', {}, 0, option.value) }, option.text)),
      ),
    );
    listenName.textContent = liste?.name ?? '';
    werkzeuge.hidden = !liste;
    auswahlfeld.replaceChildren(...optionen(listen));
    auswahlfeld.value = auswahl;
    const alle = liste?.eintraege ?? [];
    const listeId = auswahl;
    const gefunden = alle.filter((e) => e.gefunden).length;
    status.hidden = !alle.length;
    standText.textContent =
      gefunden + ' von ' + alle.length + ' gefunden · ' + (alle.length - gefunden) + ' offen';
    fortschritt.max = alle.length || 1;
    fortschritt.value = gefunden;
    hinweis.hidden = alle.length > 0 && (!nurOffen.checked || gefunden < alle.length);
    hinweis.textContent = !alle.length
      ? hooks.schreiben()
        ? 'Füge Münzen aus den Suchergebnissen oder der Detailansicht hinzu.'
        : 'Diese Liste enthält noch keine Münzen.'
      : 'Alle Münzen gefunden. Deaktiviere „Nur offene“, um die Einträge zu sehen.';

    if (!liste) {
      hinweis.hidden = !!auswahl || listen.length > 0;
      hinweis.textContent = 'Noch keine Checklisten vorhanden.';
    }

    // Beim Abhaken bleibt der Fokus auf der Münze oder rückt zum nächsten offenen Eintrag.
    const fokus = document.activeElement;
    const alt = fokus?.closest<HTMLElement>('.listen-eintrag');
    const index = alt ? Array.from(zeilen.children).indexOf(alt) : -1;
    const schalter = alt?.querySelectorAll('a, button, input');
    const position = schalter && fokus ? Array.from(schalter).indexOf(fokus) : 0;
    const sichtbar = alle
      .filter((e) => !nurOffen.checked || !e.gefunden)
      .sort((a, b) => hooks.sortieren(a.muenze, b.muenze));
    // Beim Abhaken bleiben die vorhandenen Bilder, Beschriftungen und Bedienelemente erhalten.
    if (bestand) {
      reihen.clear();
      zeilen.replaceChildren();
    }
    const ids = new Set(sichtbar.map((e) => e.id));
    for (const [id, reihe] of reihen) {
      if (ids.has(id)) continue;
      reihe.zeile.remove();
      reihen.delete(id);
    }
    for (const [i, e] of sichtbar.entries()) {
      const reihe = reihen.get(e.id) ?? eintrag(e.muenze);
      reihen.set(e.id, reihe);
      const { zeile, label, box, weg } = reihe;
      if (!hooks.schreiben()) label.textContent = e.gefunden ? 'Gefunden' : 'Offen';
      zeile.dataset.eintrag = e.id;
      if (zeilen.children[i] !== zeile) zeilen.insertBefore(zeile, zeilen.children.item(i));
      weg.onclick = () => entfernen(liste, e);
      box.checked = e.gefunden;
      box.onchange = () => {
        void speichern(pfad(listeId, e), 'PATCH', { gefunden: box.checked, version: e.version }).catch(
          (error) => {
            box.checked = e.gefunden;
            melden(error, e.muenze);
          },
        );
      };
    }
    if (alt && index >= 0 && !alt.contains(document.activeElement)) {
      const ziel =
        reihen.get(alt.dataset.eintrag!)?.zeile ?? zeilen.children[Math.min(index, sichtbar.length - 1)];
      const feld = ziel?.querySelectorAll<HTMLElement>('a, button, input')[position];
      (feld ?? (alle.length ? nurOffen : neu)).focus({ preventScroll: true });
    }
    hooks.angezeigt(
      titel.textContent,
      sichtbar.map((e) => e.muenze),
    );
  }

  function melden(error: unknown, id?: string) {
    fehler.replaceChildren(
      id ? id + ' · Haken nicht bestätigt. ' : '',
      meldung(error),
      ' ',
      knopf('Neu laden', laden),
    );
    fehler.hidden = false;
    fehler.scrollIntoView({ block: 'nearest' });
  }

  async function laden(bestand = true) {
    if (!aktiv) return;
    if (schreibt || document.querySelector('dialog[open]')) {
      nachladen = true;
      return;
    }
    nachladen = false;
    const start = ++stand;
    const aktuell = () => {
      if (stand !== start) return false;
      if (!document.querySelector('dialog[open]')) return true;
      nachladen = true;
      return false;
    };
    try {
      const [daten] = await Promise.all([
        lesen(),
        bestand && hooks.aktualisieren(aktuell),
      ]);
      if (!aktuell()) return;
      listen = daten.listen;
      geladen = true;
      if (bestand) fehler.hidden = true;
      anzeigen(bestand);
    } catch (error) {
      if (stand !== start) return;
      hinweis.hidden = true;
      melden(error);
    }
  }

  function pfad(id: string, e?: Eintrag) {
    return '/' + encodeURIComponent(id) + (e ? '/' + encodeURIComponent(e.id) : '');
  }

  async function speichern(ziel: string, methode: WriteMethod, daten: object, text?: string) {
    schreibt++;
    ++stand;
    root.setAttribute('aria-busy', 'true');
    try {
      const { id } = await api('/checklisten' + ziel, identified, methode, daten);
      if (text) hooks.melden(text);
      if (aktiv && !document.getElementById('detail')?.hasAttribute('open')) {
        if (methode === 'POST') wechseln(id);
        if (methode === 'DELETE' && ziel === pfad(auswahl)) wechseln('', true);
      }
      nachladen = true;
    } finally {
      schreibt--;
      if (!schreibt) {
        root.removeAttribute('aria-busy');
        if (nachladen) await laden(false);
      }
    }
  }

  function dialog(titel: string, aktion: string) {
    const kopf = node('h1', { id: 'listen-dialog-titel' }, titel);
    const inhalt = node('div', { class: 'listen-inhalt' });
    const senden = node('button', { type: 'submit', class: 'solid' }, aktion);
    const abbrechen = knopf('Abbrechen', () => fenster.close());
    const warnung = node('div', { class: 'check', role: 'alert', hidden: true });
    const form = node(
      'form',
      {},
      kopf,
      inhalt,
      warnung,
      node('div', { class: 'listen-leiste' }, abbrechen, senden),
    );
    const fenster = node('dialog', { class: 'listen-dialog' }, form);
    fenster.setAttribute('aria-labelledby', kopf.id);
    form.setAttribute('aria-labelledby', kopf.id);
    fenster.onclose = () => fenster.remove();
    document.body.append(fenster);

    function oeffnen(sichern: () => Promise<void>) {
      form.onsubmit = async (event) => {
        event.preventDefault();
        if (senden.disabled) return;
        senden.disabled = true;
        inhalt.inert = true;
        try {
          await sichern();
          fenster.close();
        } catch (error) {
          warnung.textContent = meldung(error);
          warnung.hidden = false;
          if (konflikt(error)) {
            abbrechen.textContent = 'Schließen und neu laden';
            nachladen = true;
          } else {
            inhalt.inert = false;
            senden.disabled = false;
          }
        }
      };
      fenster.showModal();
    }
    return { inhalt, senden, abbrechen, oeffnen, fenster };
  }

  function entfernen(liste?: Liste, e?: Eintrag) {
    if (!liste) return;
    const d = dialog(e ? 'Eintrag entfernen?' : 'Liste löschen?', e ? 'Entfernen' : 'Liste löschen');
    d.abbrechen.autofocus = true;
    const anzahl = liste.eintraege.length;
    d.inhalt.append(
      node(
        'p',
        {},
        e
          ? e.muenze + ' aus „' + liste.name + '“ entfernen?'
          : '„' + liste.name + '“ mit ' + anzahl + (anzahl === 1 ? ' Eintrag' : ' Einträgen') + ' löschen?',
      ),
      node('p', {}, 'Die Sammlung und andere Listen bleiben unverändert.'),
    );
    d.oeffnen(() => speichern(pfad(liste.id, e), 'DELETE', { version: (e ?? liste).version }));
  }

  function bearbeiten(liste?: Liste) {
    const d = dialog(liste ? 'Liste umbenennen' : 'Neue Liste', liste ? 'Speichern' : 'Liste anlegen');
    const name = namensfeld(liste?.name);
    name.autofocus = true;
    d.inhalt.append(node('label', {}, 'Name der Liste', name));
    d.oeffnen(() =>
      liste
        ? speichern(pfad(liste.id), 'PATCH', { name: name.value.trim(), version: liste.version })
        : speichern('', 'POST', { name: name.value.trim(), muenzen: [] }, 'Liste angelegt'),
    );
  }

  function hinzufuegen(sicher: string[], moeglich: string[]) {
    const d = dialog('Zur Liste hinzufügen', 'Hinzufügen');
    const ziel = node('select', {});
    const name = namensfeld();
    const bezeichnung = node('label', {}, 'Name der Liste', name);
    const unsicher = haken();
    const vorschau = node('p', { role: 'status' });
    let vorhanden: Liste[] = [];
    let muenzen: string[] = [];

    function zaehlen() {
      const liste = vorhanden.find((l) => l.id === ziel.value);
      bezeichnung.hidden = name.disabled = !!liste;
      const enthalten = new Set(liste?.eintraege.map((e) => e.muenze));
      const treffer = new Set(unsicher.checked ? sicher.concat(moeglich) : sicher);
      muenzen = [...treffer].filter((id) => !enthalten.has(id));
      d.senden.disabled = !muenzen.length;
      d.senden.textContent = liste ? 'Hinzufügen' : 'Liste anlegen';
      vorschau.textContent =
        muenzen.length + ' neu · ' + (treffer.size - muenzen.length) + ' bereits enthalten';
    }

    async function laden() {
      d.inhalt.textContent = 'Listen werden geladen …';
      d.senden.disabled = true;
      try {
        vorhanden = (await lesen()).listen;
        if (!d.fenster.open) return;
        ziel.replaceChildren(new Option('Neue Liste', ''), ...optionen(vorhanden));
        if (vorhanden.some((liste) => liste.id === auswahl)) ziel.value = auswahl;
        d.inhalt.replaceChildren(node('label', {}, 'Ziel', ziel), bezeichnung);
        if (moeglich.length)
          d.inhalt.append(
            node(
              'label',
              { class: 'listen-haken' },
              unsicher,
              'Unsichere Treffer einbeziehen (' + moeglich.length + ')',
            ),
          );
        d.inhalt.append(vorschau);
        zaehlen();
        (vorhanden.length ? ziel : name).focus();
      } catch (error) {
        d.inhalt.replaceChildren(meldung(error), knopf('Erneut versuchen', laden));
      }
    }

    ziel.onchange = unsicher.onchange = zaehlen;
    d.oeffnen(() =>
      ziel.value
        ? speichern(pfad(ziel.value), 'PATCH', { muenzen }, 'Liste ergänzt')
        : speichern('', 'POST', { name: name.value.trim(), muenzen }, 'Liste angelegt'),
    );
    void laden();
  }

  function wechseln(id: string, ersetzen = false) {
    auswahl = id;
    nurOffen.checked = false;
    const url = address('lists', {}, 0, id);
    if (ersetzen) history.replaceState(null, '', url);
    else history.pushState(null, '', url);
  }

  auswahlfeld.onchange = () => {
    wechseln(auswahlfeld.value);
    anzeigen();
  };
  nurOffen.onchange = () => {
    history.pushState(null, '', address('lists', { offen: nurOffen.checked ? '1' : '' }, 0, auswahl));
    anzeigen();
  };
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) void laden();
  });
  document.addEventListener(
    'close',
    () => {
      if (nachladen) void laden();
    },
    true,
  );
  return {
    oeffnen(id: string, offen: boolean) {
      aktiv = true;
      auswahl = id;
      nurOffen.checked = offen;
      if (geladen) anzeigen(true);
      return laden(false);
    },
    schliessen() {
      aktiv = false;
      ++stand;
    },
    hinzufuegen,
  };
}
