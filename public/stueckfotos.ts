// SPDX-License-Identifier: AGPL-3.0-or-later
import { api, identifier, identified, isCoin, record, RequestError, versioned } from './api.js';
import { button, node, span } from './dom.js';
import type { Coin, Side } from './export.js';
import { standort } from './labels.js';
import { coinPath } from './navigation.js';

export const arten = {
  detail: 'Detail', vorn: 'Vorderseite', hinten: 'Rückseite', rand: 'Rand', paar: 'Bildpaar',
};
type Art = keyof typeof arten;
type Seite = Exclude<Art, 'paar'>;
const themen = ['Jahrgang', 'Prägestätte', 'Erhaltung', 'Besonderheiten', 'Vollständige Neubestimmung'];
interface Zusatzfoto {
  id: string;
  art: Art;
  bilder: string[];
  erstellt: string;
  auftraege: string[];
  offen: boolean;
}
export interface Historie {
  id: string;
  version: number;
  fotos: Zusatzfoto[];
}
interface Optionen {
  schreiben: boolean;
  edit: () => void;
  refresh: () => void | Promise<void>;
  crop?: (coin: Coin, side: Side) => HTMLElement;
}

const seiten = (art: Art): Seite[] => art === 'paar' ? ['vorn', 'hinten'] : [art];
const istArt = (art: unknown): art is Art => identifier(art) && Object.hasOwn(arten, art);
const bildUrl = (id: string) => '/api/v1/fotos/' + encodeURIComponent(id);

export function istHistorie(v: unknown): v is Historie {
  return versioned(v) && Array.isArray(v.fotos) && v.fotos.every(f =>
    identified(f) && istArt(f.art) && identifier(f.erstellt) && typeof f.offen === 'boolean' &&
    Array.isArray(f.bilder) && f.bilder.length === seiten(f.art).length &&
    f.bilder[0] === f.id && f.bilder.every(identifier) && new Set(f.bilder).size === f.bilder.length &&
    Array.isArray(f.auftraege) && f.auftraege.every(t => themen.includes(t)) &&
    new Set(f.auftraege).size === f.auftraege.length) &&
    new Set(v.fotos.map(f => f.id)).size === v.fotos.length;
}

export function zusammenstellen(
  version: number, art: Art, bilder: ReadonlyMap<Seite, File>, auftraege: string[],
) {
  const daten = new FormData();
  daten.set('version', String(version));
  daten.set('auftraege', JSON.stringify(auftraege));
  for (const seite of seiten(art)) {
    const bild = bilder.get(seite);
    if (!bild?.size) throw new Error('Bitte ein Foto für „' + arten[seite] + '“ auswählen.');
    if (bild.size > 30 * 1024 ** 2) throw new Error('Jedes Bild darf höchstens 30 MiB groß sein.');
    if (!/^image\/(jpeg|png|heic|heif|avif|webp)$/i.test(bild.type) &&
      !/\.(jpe?g|png|heic|heif|avif|webp)$/i.test(bild.name))
      throw new Error('Bitte JPEG, PNG, HEIC, HEIF, AVIF oder WebP wählen.');
    daten.set(seite, bild);
  }
  return daten;
}

export function prueftext(id: string, foto: Zusatzfoto, codex: boolean) {
  const frage = foto.auftraege.length ? foto.auftraege.join(', ') : 'erkennbare Merkmale';
  return (codex
    ? 'Prüfe bei Münze ' + id + ' die Zusatzaufnahme ' + foto.bilder.join(' und ') + ' (' + arten[foto.art] + '). '
    : 'Prüfe die beigefügte Aufnahme (' + arten[foto.art] + '). ') +
    'Untersuche ' + frage + '. Begründe deine Einschätzung und kennzeichne unsichere Lesungen.' +
    (codex ? ' Zeige mir Inventarnummer, Bilder sowie bisherige und vorgeschlagene Angaben. Übernimm nur die Änderungen, die ich im Chat ausdrücklich freigebe.' : '');
}

const hinweis = (text: string) => node('p', { class: 'sf-hinweis' }, text);
function aktion(text: string, klick: () => void, wichtig = false) {
  const btn = button(wichtig ? 'sf-aktiv' : 'sf-btn', {}, text);
  btn.onclick = klick;
  return btn;
}

function auftrag(vorgabe: string[] = []) {
  const wahl = themen.map(text => node('input', {
    type: 'checkbox', name: 'auftraege', value: text, checked: vorgabe.includes(text),
  }));
  const feld = node('fieldset', {}, node('legend', {}, 'Prüfauftrag'),
    hinweis('Optional. Du kannst die Frage auch später im Chat stellen.'),
    node('div', { class: 'sf-zeile' }, wahl.map(input =>
      node('label', {}, input, span('', input.value)))));
  return { feld, werte: () => wahl.filter(x => x.checked).map(x => x.value) };
}

function antwortfehler(fehler: unknown) {
  return fehler instanceof Error ? fehler.message : 'Das Archiv hat keine gültige Antwort gesendet.';
}

// Pro Auftrag wird nur die ausgewählte Aufnahme übergeben. Weder der Chat
// noch die Zwischenablage werden beim Speichern eines Bildes kontaktiert.
function chat(id: string, foto: Zusatzfoto) {
  const feld = node('textarea', { rows: 5, readonly: true, 'aria-label': 'Auftragstext', id: 'auftrag-' + foto.id });
  const status = node('span', { role: 'status' });
  const kopieren = button('sf-btn', { command: '--copy', commandfor: feld.id }, 'Auftrag kopieren');
  let timer: number | undefined;
  const kopie = async () => {
    clearTimeout(timer);
    try {
      await navigator.clipboard.writeText(feld.value);
      status.textContent = 'Auftrag kopiert.';
    } catch {
      feld.select();
      status.textContent = 'Bitte den markierten Text manuell kopieren.';
    }
    timer = window.setTimeout(() => { status.textContent = ''; }, 4500);
  };
  if ('commandForElement' in HTMLButtonElement.prototype) feld.addEventListener('command', kopie);
  else kopieren.onclick = kopie;
  const codex = node('input', { type: 'radio', name: 'ziel-' + foto.id, value: 'codex', checked: true });
  const extern = node('input', { type: 'radio', name: codex.name, value: 'extern' });
  const bilder = node('div', { class: 'sf-zeile' }, foto.bilder.map((bild, i) => {
    const seite = seiten(foto.art)[i];
    return node('a', { href: bildUrl(bild), download: seite + '.avif' }, arten[seite] + ' laden');
  }));
  const anleitung = hinweis('');
  const wechseln = () => {
    feld.value = prueftext(id, foto, codex.checked);
    status.textContent = '';
    bilder.hidden = codex.checked;
    anleitung.textContent = codex.checked
      ? 'In Codex mit Archivzugang einfügen. Änderungen erst nach dem Vergleich im Chat freigeben.'
      : 'Nur die ausgewählte Aufnahme in ChatGPT hochladen. Das Ergebnis mit der Inventarnummer in Codex prüfen und freigeben.';
  };
  feld.onkeydown = ev => ev.stopPropagation();
  codex.onchange = extern.onchange = wechseln;
  wechseln();
  return node('details', {}, node('summary', {}, 'Im Chat prüfen'),
    node('fieldset', {}, node('legend', {}, 'Auftrag vorbereiten'),
      node('div', { class: 'sf-zeile' }, node('label', {}, codex, span('', 'Codex')),
        node('label', {}, extern, span('', 'ChatGPT ohne Archivzugang')))),
    anleitung, bilder, feld, node('div', { class: 'sf-zeile' }, kopieren, status));
}

function auswahl(seite: Seite, dateien: Map<Seite, File>, melden: () => void) {
  const titel = arten[seite];
  const vorschau = node('div', { class: 'sf-lokal' });
  const datei = node('input', {
    type: 'file', name: seite,
    accept: 'image/jpeg,image/png,image/webp,image/heic,image/heif,image/avif,.heic,.heif,.avif',
    class: 'sf-datei', 'aria-label': titel + ' aus Datei wählen',
  });
  const kamera = node('input', { type: 'file', name: seite + '-kamera',
    accept: 'image/*', capture: 'environment', hidden: true });
  const abbild = () => {
    const file = dateien.get(seite);
    vorschau.replaceChildren();
    if (!file) return;
    const url = URL.createObjectURL(file);
    const bild = node('img', { alt: 'Vorschau · ' + titel });
    bild.onload = () => URL.revokeObjectURL(url);
    bild.onerror = () => {
      URL.revokeObjectURL(url);
      bild.replaceWith(hinweis('Der Browser kann für dieses Bild keine Vorschau anzeigen.'));
    };
    bild.src = url;
    vorschau.append(bild, node('div', { class: 'sf-zeile' },
      span('', file.name), aktion('Entfernen', () => {
        dateien.delete(seite);
        melden();
        abbild();
        datei.focus();
      })));
  };
  for (const feld of [datei, kamera]) {
    feld.onchange = () => {
      const file = feld.files?.[0];
      if (!file) return;
      dateien.set(seite, file);
      melden();
      feld.value = '';
      abbild();
    };
  }
  abbild();
  const aufnehmen = aktion('Kamera', () => kamera.click());
  aufnehmen.setAttribute('aria-label', titel + ' mit Kamera aufnehmen');
  return node('fieldset', {}, node('legend', {}, titel), vorschau,
    node('div', { class: 'sf-zeile' }, aufnehmen, kamera,
      node('label', { class: 'sf-btn' }, datei, span('', 'Datei wählen'))));
}

type Schreiben = (pfad: string, methode: 'PATCH' | 'POST', daten: object) => Promise<void>;

async function stueck(id: string) {
  const antwort = await api(coinPath(id), (v): v is { muenze: Coin } =>
    record(v) && isCoin(v.muenze) && v.muenze.id === id);
  return antwort.muenze;
}

export function fotoVergleich(alt: Coin, neu: Coin) {
  if (neu.id !== alt.id || neu.version < alt.version) throw new Error('Der Archivstand passt nicht zur Aufnahme.');
  // Auch eine bereits vorhandene Datei liefert 409, aber keine neue Stückversion.
  if (neu.version === alt.version) return;
  const angaben = (c: Coin) => new Map<string, unknown>([
    ['Münztyp', c.typ], ['Bestimmung sicher', c.typSicher], ['Land', c.land],
    ['Jahrgang', c.jahr], ['Lesesicherheit', c.jahrStatus], ['Prägestätte', c.praegestaette],
    ['Erhaltung', c.erhaltung], ['Prägequalität', c.praegequalitaet], ['Gegenansicht', c.paarung],
    ['Standort', standort(c)], ['Vorderseite', c.fotoVorn], ['Rückseite', c.fotoHinten],
    ['Offene Aufnahmen', c.neueFotos ?? 0], ['Fotoprüfung', c.fotoAuftraege?.join(', ')],
    ['Beobachtung', c.beobachtung], ['Einschätzung', c.einschaetzung], ['Prüfauftrag', c.pruefen],
    ['Zur Begutachtung', c.ausgewaehlt], ['Frage zur Begutachtung', c.frage],
    ['Wert von (€)', c.wertMin], ['Wert bis (€)', c.wertMax], ['Quelle', c.wertQuelle], ['Stand', c.wertStand],
  ]);
  const text = (wert: unknown) => typeof wert === 'boolean' ? (wert ? 'Ja' : 'Nein') : String(wert ?? '') || '–';
  const vorher = angaben(alt);
  return [...angaben(neu)].flatMap(([name, wert]) => {
    const bisher = text(vorher.get(name));
    const aktuell = text(wert);
    return bisher === aktuell ? [] : [{ name, bisher, aktuell }];
  });
}

function aufnahme(root: HTMLElement, coin: Coin, schreiben: Schreiben, crop: Optionen['crop']) {
  const { id } = coin;
  let bezug = { ...coin };
  const dateien = new Map<Seite, File>();
  const melden = () => root.toggleAttribute('data-foto-offen', dateien.size > 0);
  const pruefung = auftrag();
  const auswahlfelder = node('div', { class: 'sf-spalten' });
  const fehler = node('p', { role: 'alert' });
  const meldung = node('p', { role: 'status' });
  const ausschnitt = hinweis('Für Hauptbilder zeigt das Archiv den mittigen Ausschnitt. Münze mittig und formatfüllend fotografieren.');
  const speichern = node('button', { type: 'submit', class: 'sf-aktiv' }, 'Speichern und später prüfen');
  const vergleich = node('section', { class: 'sf-konflikt', hidden: true, tabindex: -1 });
  const bestaetigt = node('input', { type: 'checkbox', name: 'abgleich', required: true });
  bestaetigt.onchange = () => { speichern.disabled = !bestaetigt.checked; };
  async function abgleichen(konflikt: RequestError) {
    formular.inert = true;
    meldung.textContent = 'Aktuellen Stand laden …';
    fehler.textContent = '';
    try {
      const aktuell = await stueck(id);
      const unterschiede = fotoVergleich(bezug, aktuell);
      if (!unterschiede) {
        fehler.textContent = konflikt.message;
        if (vergleich.contains(bestaetigt)) speichern.disabled = !bestaetigt.checked;
        else {
          vergleich.hidden = true;
          speichern.disabled = false;
        }
        return;
      }
      bestaetigt.checked = false;
      speichern.disabled = true;
      speichern.textContent = 'Mit Version ' + aktuell.version + ' speichern';
      vergleich.hidden = false;
      vergleich.replaceChildren(
        node('h2', {}, id + ' wurde geändert'),
        hinweis('Version ' + bezug.version + ' → ' + aktuell.version +
          '. Deine Aufnahme bleibt ausgewählt. Die aktuellen Angaben bleiben beim Speichern erhalten.'),
        unterschiede.length ? node('dl', {}, unterschiede.flatMap(({ name, bisher, aktuell }) => [
          node('dt', {}, name), node('dd', {}, span('', 'Bisher · ' + bisher), span('', 'Jetzt · ' + aktuell)),
        ])) : hinweis('Die angezeigten Angaben stimmen überein.'),
        node('label', {}, bestaetigt, span('', 'Ich habe den aktuellen Stand geprüft. Das Foto gehört zu ' + id + '.')));
      // Ausschließlich der nächste ausdrücklich bestätigte Upload verwendet
      // diesen Stand. Der Katalog behält bis zum Neuladen seine eigene Version.
      bezug = aktuell;
    } catch (error) {
      speichern.disabled = true;
      vergleich.hidden = false;
      vergleich.replaceChildren(hinweis('Deine Aufnahme bleibt ausgewählt. ' + antwortfehler(error)),
        aktion('Aktuellen Stand laden', () => void abgleichen(konflikt)));
    } finally {
      meldung.textContent = '';
      formular.inert = false;
      if (!vergleich.hidden) vergleich.focus();
      if (fehler.textContent) fehler.scrollIntoView({ block: 'nearest' });
    }
  }
  let art: Art = 'detail';
  const anzeigen = () => {
    ausschnitt.hidden = art !== 'paar';
    auswahlfelder.replaceChildren(...seiten(art).map(s => auswahl(s, dateien, melden)));
    fehler.textContent = '';
  };
  const motiv = node('fieldset', {}, node('legend', {}, 'Aufnahme'),
    node('div', { class: 'sf-zeile' }, Object.keys(arten).filter(istArt).map(key => {
      const input = node('input', { type: 'radio', name: 'art', value: key, checked: key === art });
      input.onchange = () => {
        // Ein Einzelfoto kann auch nach der Aufnahme noch beschriftet werden.
        if (art !== 'paar' && key !== 'paar') {
          const datei = dateien.get(art);
          dateien.clear();
          if (datei) dateien.set(key, datei);
        } else {
          const entfallen = [...dateien.keys()].filter(s => !seiten(key).includes(s));
          if (entfallen.length && !confirm('Nicht mehr benötigte Fotos verwerfen?')) {
            const vorher = motiv.querySelector<HTMLInputElement>('input[value="' + art + '"]')!;
            vorher.checked = true;
            vorher.focus();
            return;
          }
          entfallen.forEach(s => dateien.delete(s));
        }
        art = key;
        melden();
        anzeigen();
      };
      return node('label', {}, input, span('', arten[key]));
    })));
  const formular = node('form', {
    method: 'post', action: '/api/v1' + coinPath(id) + '/zusatzfotos',
    enctype: 'multipart/form-data', 'aria-labelledby': 'sf-titel',
  });
  const dialog = node('dialog', { class: 'sf-dialog', 'aria-labelledby': 'sf-titel' },
    node('div', { class: 'sf-zeile sf-vergleich' },
      crop?.(coin, 'vorn'), coin.hinten && crop?.(coin, 'hinten'),
      node('h1', { id: 'sf-titel' }, 'Foto aufnehmen · ' + id)), formular, meldung, fehler);
  const verwerfen = () => !formular.inert && (!dateien.size || confirm('Ausgewählte Fotos verwerfen?'));
  const abbrechen = aktion('Abbrechen', () => { if (verwerfen()) dialog.close(); });
  formular.append(motiv, auswahlfelder, ausschnitt,
    hinweis('JPEG, PNG, HEIC, HEIF, AVIF oder WebP. Höchstens 30 MiB und 55 Megapixel je Bild.'),
    pruefung.feld, vergleich, node('div', { class: 'sf-zeile' }, speichern, abbrechen));
  formular.onsubmit = async ev => {
    ev.preventDefault();
    if (formular.inert || speichern.disabled || (!vergleich.hidden && !bestaetigt.checked)) return;
    fehler.textContent = '';
    try {
      const daten = zusammenstellen(bezug.version, art, dateien, pruefung.werte());
      formular.inert = true;
      meldung.textContent = 'Aufnahme wird gesichert …';
      await schreiben('/zusatzfotos', 'POST', daten);
      dialog.close();
    } catch (error) {
      if (error instanceof RequestError && error.status === 409) return abgleichen(error);
      formular.inert = false;
      meldung.textContent = '';
      fehler.textContent = antwortfehler(error);
      fehler.scrollIntoView({ block: 'nearest' });
    }
  };
  dialog.oncancel = ev => { if (!verwerfen()) ev.preventDefault(); };
  // Pfeiltasten und Klicks gehören nur zum oberen Dialog.
  for (const event of ['keydown', 'pointerdown', 'pointerup'])
    dialog.addEventListener(event, ev => ev.stopPropagation());
  dialog.onclose = () => {
    root.removeAttribute('data-foto-offen');
    dialog.remove();
  };
  anzeigen();
  root.append(dialog);
  dialog.showModal();
}

function fotoLink(id: string, label: string, ausschnitt?: HTMLElement) {
  const bild = ausschnitt ?? node('img', {
    src: '/api/v1/vorschau/' + encodeURIComponent(id), alt: '', loading: 'lazy', decoding: 'async',
  });
  if (!ausschnitt) bild.onerror = () => bild.replaceWith(hinweis('Vorschau fehlt'));
  return node('a', { href: bildUrl(id), class: 'sf-bild', target: '_blank', rel: 'noopener' }, bild, label);
}

function vormerkung(foto: Zusatzfoto, speichern: (offen: boolean, themen: string[]) => void) {
  const wahl = auftrag(foto.auftraege);
  const formular = node('form', { method: 'post', 'aria-label': 'Prüfauftrag anpassen' }, wahl.feld,
    node('button', { type: 'submit', class: 'sf-btn' }, foto.offen ? 'Prüfauftrag speichern' : 'Erneut vormerken'));
  formular.onsubmit = ev => {
    ev.preventDefault();
    speichern(true, wahl.werte());
  };
  return node('details', {}, node('summary', {}, foto.offen ? 'Prüfauftrag ändern' : 'Erneut prüfen'), formular);
}

function zeitraum(erstellt: string) {
  // SQLite liefert CURRENT_TIMESTAMP in UTC.
  const datum = new Date(erstellt.replace(' ', 'T') + 'Z');
  return Number.isNaN(datum.valueOf()) ? erstellt :
    datum.toLocaleString('de-AT', { dateStyle: 'medium', timeStyle: 'short' });
}

export function renderStueckfotos(root: HTMLElement, coin: Coin, option: Optionen): void {
  const { id, version } = coin;
  const basis = coinPath(id);
  const gueltig = (v: unknown): v is Historie => istHistorie(v) && v.id === id;
  const status = node('p', { role: 'status' }, 'Aufnahmen laden …');
  const fehler = node('div', { role: 'alert' });
  const eintraege = node('div', { class: 'sf-liste' });
  const aufnehmen = aktion('Foto aufnehmen', () => aufnahme(root, coin, schreiben, option.crop), true);
  root.classList.add('sf');
  root.replaceChildren(node('div', { class: 'sf-zeile' },
    node('h3', {}, 'Fotohistorie'), option.schreiben && aufnehmen), status, fehler, eintraege);
  let aktiv = false;
  function melden(error: unknown) {
    if (!fehler.isConnected) return;
    fehler.replaceChildren(hinweis(antwortfehler(error)),
      aktion('Aktualisieren', () => void option.refresh()));
    fehler.scrollIntoView({ block: 'nearest' });
  }
  async function schreiben(pfad: string, methode: 'PATCH' | 'POST', daten: object) {
    if (aktiv || !option.schreiben || !eintraege.isConnected) throw new Error('Fotoauftrag nicht verfügbar.');
    if (root.closest('dialog')?.querySelector('#editor')) throw new Error('Bitte die Bearbeitung zuerst beenden.');
    aktiv = true;
    root.setAttribute('data-foto-offen', '');
    eintraege.inert = true;
    aufnehmen.disabled = true;
    fehler.replaceChildren();
    status.textContent = 'Wird gespeichert …';
    try {
      await api(basis + pfad, gueltig, methode, daten);
    } catch (error) {
      aktiv = aufnehmen.disabled = eintraege.inert = false;
      if (!root.querySelector('dialog[open]')) root.removeAttribute('data-foto-offen');
      status.textContent = '';
      throw error;
    }
    // Nach einer erfolgreichen Mutation niemals denselben Auftrag erneut
    // absenden, auch wenn der anschließende Abruf des Katalogs scheitert.
    status.textContent = 'Gespeichert.';
    root.removeAttribute('data-foto-offen');
    try {
      await option.refresh();
    } catch {
      melden(new Error('Gespeichert. Aktueller Stand konnte nicht geladen werden.'));
    }
  }
  function hauptbilder(vorn: string, hinten?: string | null) {
    if (!hinten) return hinweis('Einzelaufnahme');
    if (vorn === coin.fotoVorn && hinten === coin.fotoHinten) return span('sf-marke', 'Hauptbilder');
    if (!option.schreiben) return null;
    return aktion('Als Hauptbilder verwenden', () => {
      void schreiben('/hauptbilder', 'POST', { version, fotoVorn: vorn, fotoHinten: hinten }).catch(melden);
    });
  }
  function zusatz(foto: Zusatzfoto) {
    const bearbeiten = (offen: boolean, auftraege: string[]) =>
      void schreiben('/zusatzfotos/' + encodeURIComponent(foto.id), 'PATCH',
        { version, offen, auftraege }).catch(melden);
    const ziel = foto.auftraege.join(' · ');
    const details = node('details', { class: 'sf-eintrag', open: foto.offen },
      node('summary', {}, node('span', {}, node('strong', {}, arten[foto.art]), ' · ', zeitraum(foto.erstellt)),
        foto.offen && span('sf-marke', 'Zu prüfen')),
      node('div', { class: 'sf-spalten' }, seiten(foto.art).map((s, i) => fotoLink(foto.bilder[i], arten[s]))),
      node('div', { class: 'sf-zeile' }, hauptbilder(foto.bilder[0], foto.bilder[1])),
      ziel && hinweis(ziel),
      option.schreiben && node('div', { class: 'sf-auftraege' },
        node('div', { class: 'sf-zeile' }, aktion('Manuell prüfen', option.edit),
          foto.offen && aktion('Als geprüft markieren', () => bearbeiten(false, foto.auftraege))),
        foto.offen && chat(id, foto), vormerkung(foto, bearbeiten)));
    return details;
  }
  function ursprung() {
    const aufz = node('details', { class: 'sf-eintrag' },
      node('summary', {}, 'Frühere Aufnahmeserien'));
    const liste = node('div', { class: 'sf-liste' });
    aufz.append(liste);
    aufz.ontoggle = async () => {
      if (!aufz.open || liste.hasChildNodes()) return;
      liste.textContent = 'Aufnahmen laden …';
      try {
        const c = coin.aufnahmen.length ? coin : await stueck(id);
        if (c.version !== version) throw new Error('Münze wurde geändert. Bitte neu laden.');
        liste.replaceChildren(...c.aufnahmen.map(a => {
          const ausschnitt = (seite: Side) => a[seite] && option.crop?.({ ...c, ...a }, seite);
          return node('div', { class: 'sf-serie' },
            node('a', { href: '/aufnahmen/' + encodeURIComponent(a.serie) }, 'Serie ' + a.serie),
            node('div', { class: 'sf-spalten' },
              fotoLink(a.fotoVorn, 'Vorderseite', ausschnitt('vorn') ?? undefined),
              a.fotoHinten && fotoLink(a.fotoHinten, 'Rückseite', ausschnitt('hinten') ?? undefined)),
            !a.fotoHinten ? hinweis('Rückseite fehlt') : a.vorn && a.hinten
              ? hauptbilder(a.fotoVorn, a.fotoHinten) : hinweis('Kein vollständiges Bildpaar.'));
        }));
        if (!c.aufnahmen.length) liste.textContent = 'Keine früheren Aufnahmeserien.';
      } catch (error) {
        liste.replaceChildren();
        melden(error);
      }
    };
    return aufz;
  }
  void api(basis + '/zusatzfotos', gueltig).then(daten => {
    if (aktiv) return;
    if (daten.version !== version) throw new RequestError('Münze wurde geändert. Bitte aktualisieren.', 409);
    status.textContent = '';
    eintraege.replaceChildren(...daten.fotos.map(zusatz), ursprung());
  }).catch(error => {
    if (aktiv) return;
    status.textContent = '';
    aufnehmen.disabled = true;
    melden(error);
  });
}
