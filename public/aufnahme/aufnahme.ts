// SPDX-License-Identifier: AGPL-3.0-or-later
import { api, identified, identifier, isPhoto, readCatalog, readPlaces, record, RequestError, session } from '../api.js';
import type { Album, Collection } from '../export.js';
import { mountNavigation } from '../navigation.js';
import { type Issue, seriesLine } from '../werte.js';

import {
  type Location, type Piece, type PhotoSet, changeType, coinText, identify, kindOf,
  legacyTarget, locationText, pieceText, positionText, queuePage, samePhotos, verifyPhotos
} from './zuordnung.js';

type Side = 'vorn' | 'hinten' | 'detail';
type Mode = 'umblättern' | 'wenden' | 'einseitig';

type Container = Pick<Album, 'id' | 'name' | 'art'>;

interface Series {
  id: string;
  album: string | null;
  art: Container['art'] | null;
  bereich: string | null;
  belege: Receipt[];
  bestand: number;
  erstellt: string;
  name: string | null;
  blatt: number | null;
  modus: Mode;
  status: 'offen' | 'erfasst';
  anzahl: number | null;
  notiz: string;
  nachtrag: boolean;
  fotosatz: PhotoSet;
  fotos: {id: string; seite: Side; url: string; vorschau?: string; breite: number; hoehe: number}[];
}

interface DraftResult {
  serie: string;
  fotosatz?: PhotoSet;
  muenzen: Piece[];
  ausgaben?: Record<string, Issue>;
}
type Catalog = Pick<Collection, 'muenzen' | 'alben' | 'bereiche'>;

interface Draft {
  ausgaben?: Record<string, Issue>;
  vorhanden?: (Location & {id: string})[];
  bildbelegung?: (Location & {id: string})[];
  abgleich?: (Location & {id: string; version: number})[];
  serie: Series;
  version: number;
  ergebnis: DraftResult;
  notiz: string;
}

interface Assignment {
  neu: number;
  bekannt: number;
  vorschau: string;
  anzahl: number;
  fotosatz: PhotoSet;
  zuordnungen: {id: string | null; neu: boolean; ort: Location | null;
    aufnahmeziel?: {album: string; blatt: number}}[];
}

interface Receipt extends Partial<Omit<Assignment, 'vorschau'>> {
  id: string;
  serie: string;
  erstellt: string;
  nummern?: string[];
  sicherung?: string;
  unvollstaendig?: boolean;
  plaetze?: {reihe: number; fach: number; anzahl: number}[];
}

interface Slot {
  files: File[];
  urls: string[];
  input: HTMLInputElement;
  render: () => void;
}

const tags = {
  resume:'dialog', resumeTitle:'h2', resumeInfo:'p', resumeForm:'form', dismissResume:'button',
  resumeError:'p', resumeStatus:'p', occupied:'div',
  heading:'h1', section:'p', object:'div', eingang:'section', guide:'aside',
  draft:'section', draftInfo:'span', draftForm:'form', draftFields:'fieldset', toSeries:'a',
  types:'datalist', removePiece:'button', sheet:'label', pager:'nav',
  draftNote:'textarea', draftPhotos:'div', draftStatus:'p', draftError:'p', piece:'select',
  pieceFields:'div', addPiece:'button', checkDraft:'button', advanced:'details', rawDraft:'textarea',
  resultFile:'input', applyRaw:'button', compare:'div', serverDraft:'textarea', reconcile:'button',
  aufnahme: 'form', fields: 'fieldset', album: 'input', name: 'input', blatt: 'input',
  choice: 'select', art: 'select', modus: 'select', existing: 'label', kind: 'label',
  new: 'div', front: 'div', back: 'div', details: 'div', list: 'div',
  slot: 'template', countEditor: 'template', review: 'dialog', places: 'ol', counter: 'p',
  submit: 'button', reload: 'button', confirm: 'button', cancel: 'button',
  hint: 'p', error: 'p', saved: 'p', loadStatus: 'p', reviewCount: 'p', importError: 'p',
} as const;

function find<K extends keyof HTMLElementTagNameMap>(root: ParentNode, tag: K, selector = '') {
  const found = root.querySelector<HTMLElementTagNameMap[K]>(tag + selector);
  if (!found) throw new Error('Element fehlt: ' + tag + selector);
  return found;
}

function $<K extends keyof typeof tags>(id: K) {
  return find(document, tags[id], '#' + id);
}

const form = $('aufnahme');
const base = '/aufnahmen';
let canEdit = false;
const hints: Record<Mode, string> = {
  'umblättern': 'Fotografiere zuerst die Vorderseite. Blättere dann wie in einem Buch um. Die Fächer liegen jetzt spiegelverkehrt.',
  'wenden': 'Drehe jede Münze einzeln um. Lass sie dabei an ihrem Platz und behalte die Blickrichtung bei.',
  'einseitig': 'Fotografiere alle Münzen von oben. Die Rückseite bleibt offen.'
};
let containers: Container[] = [];
let pending: {path: string; body: {serie: string; version: number; vorschau: string}} | undefined;

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text: string, className?: string) {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
}

function notice(target: HTMLElement, text = '') {
  target.textContent = text;
  target.hidden = !text;
}

function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function assignments(items: unknown) {
  return Array.isArray(items) && items.every(item => record(item) && typeof item.neu === 'boolean' &&
    (identifier(item.id) || (item.neu && item.id === null)) && (item.ort === null || record(item.ort)));
}

function isReceipt(v: unknown): v is Receipt {
  return identified(v) && identifier(v.serie) && identifier(v.erstellt) &&
    (v.nummern == null || (Array.isArray(v.nummern) && v.nummern.every(identifier))) &&
    (v.zuordnungen == null || assignments(v.zuordnungen));
}

function isSeries(v: unknown): v is Series {
  return identified(v) && (v.status === 'offen' || v.status === 'erfasst') &&
    typeof v.nachtrag === 'boolean' && Number.isSafeInteger(v.bestand) &&
    record(v.fotosatz) && v.fotosatz.modus === v.modus &&
    (v.status === 'erfasst' || identifier(v.fotosatz.vorn)) &&
    Array.isArray(v.belege) && v.belege.every(identified) &&
    Array.isArray(v.fotos) && v.fotos.every(isPhoto);
}

const seriesResponse = (v: unknown): v is {serie: Series} => record(v) && isSeries(v.serie);

function isDraft(v: unknown): v is Draft {
  return record(v) && isSeries(v.serie) && Number.isSafeInteger(v.version) &&
    typeof v.notiz === 'string' && record(v.ergebnis) && v.ergebnis.serie === v.serie.id &&
    Array.isArray(v.ergebnis.muenzen) && v.ergebnis.muenzen.every(record) &&
    (v.ausgaben == null || record(v.ausgaben)) &&
    [v.vorhanden, v.bildbelegung, v.abgleich].every(list => list == null || (Array.isArray(list) && list.every(identified)));
}

function photo(url: string, label: string, full = url, first = false) {
  const link = element('a', '');
  link.href = full;
  link.target = '_blank';
  link.rel = 'noopener';
  const frame = element('span', '', 'image');
  const img = new Image();
  img.alt = label + ' vergrößern';
  if (first) img.fetchPriority = 'high';
  else img.loading = 'lazy';
  img.decoding = 'async';
  img.onerror = () => { frame.textContent = 'Vorschau nicht verfügbar'; };
  img.src = url;
  frame.append(img);
  link.append(frame, label);
  return link;
}

// Aufnahme und Entwurf sind getrennte Seiten. Nur solange Änderungen offen sind,
// ist beim Neuladen oder Schließen eine Browserwarnung nötig.
let dirty = false;
function warn(event: BeforeUnloadEvent) {
  event.preventDefault();
  event.returnValue = true;
}

function setDirty(value: boolean) {
  dirty = value;
  if (dirty) window.addEventListener('beforeunload', warn);
  else window.removeEventListener('beforeunload', warn);
}

document.addEventListener('click', event => {
  if (!dirty || event.defaultPrevented || event.button !== 0 ||
      event.ctrlKey || event.shiftKey || event.altKey || event.metaKey) return;
  const link = event.target instanceof Element && event.target.closest('a');
  if (!link || link.target || link.hasAttribute('download') || link.hash) return;
  if (!confirm('Seite verlassen und ungespeicherte Änderungen verwerfen?')) {
    event.preventDefault();
    return;
  }
  // Keine zweite Nachfrage beim anschließenden Entladen.
  window.removeEventListener('beforeunload', warn);
});
window.addEventListener('pageshow', () => setDirty(dirty));

function captureValues() {
  const fields = form.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(
    'input:not([type=file]), select, textarea'
  );
  return JSON.stringify(Array.from(fields, field => field.value));
}

let initialValues = '';
function checkCapture() {
  setDirty(Object.values(slots).some(slot => slot.files.length > 0) || captureValues() !== initialValues);
}

function sizeError() {
  const files = Object.values(slots).flatMap(slot => slot.input.disabled ? [] : slot.files);
  if (files.some(file => !file.size || file.size > 30 * 1024 ** 2)) return 'Wähle Bilder mit bis zu 30 MiB und ohne leere Dateien.';
  if (files.reduce((sum, file) => sum + file.size, 0) > 120 * 1024 ** 2) return 'Die Bilder dürfen zusammen höchstens 120 MiB groß sein.';
  return '';
}

function addSlot(id: 'front' | 'back' | 'details', name: Side, title: string, limit = 1): Slot {
  const container = $(id);
  container.append($('slot').content.cloneNode(true));
  const input = find(container, 'input');
  const pick = find(container, 'button', '.pick');
  const previews = find(container, 'div', '.previews');
  const slot: Slot = {files: [], urls: [], input, render};
  input.name = name;
  input.multiple = limit > 1;
  pick.onclick = () => input.click();
  input.onchange = () => {
    const files = Array.from(input.files ?? []);
    input.value = '';
    if (!files.length) return;
    if (files.some(f => !/\.(jpe?g|png|webp|heic|heif|avif)$/i.test(f.name) && !/^image\/(jpeg|png|webp|heic|heif|avif)$/i.test(f.type))) {
      return notice($('error'), 'Bitte wähle nur JPEG-, PNG-, HEIC-, WebP- oder AVIF-Bilder.');
    }
    const previous = slot.files;
    slot.files = limit === 1 ? files : [...previous, ...files];
    const error = slot.files.length > limit ? 'Bitte wähle insgesamt höchstens vier Detailfotos.' : sizeError();
    if (error) slot.files = previous;
    notice($('error'), error);
    notice($('saved'));
    render();
    checkCapture();
  };
  function render() {
    slot.urls.forEach(url => URL.revokeObjectURL(url));
    slot.urls = [];
    previews.replaceChildren();
    container.classList.toggle('filled', slot.files.length > 0);
    pick.hidden = limit > 1 && slot.files.length === limit;
    find(pick, 'strong').textContent = title + (limit > 1 ? ' hinzufügen' : slot.files.length ? ' ändern' : '');
    find(pick, 'span').textContent = limit > 1 ? 'optional · bis 4' : 'Kamera / Fotos';
    slot.files.forEach((file, i) => {
      const url = URL.createObjectURL(file);
      slot.urls.push(url);
      const label = limit > 1 ? title + ' ' + (i + 1) : title;
      const item = element('figure', '', 'preview');
      const caption = element('figcaption', '');
      const remove = element('button', 'Entfernen', 'link');
      remove.type = 'button';
      remove.setAttribute('aria-label', label + ' entfernen');
      remove.onclick = () => {
        slot.files.splice(i, 1);
        notice($('error'));
        render();
        checkCapture();
        pick.focus();
      };
      caption.append(remove);
      item.append(photo(url, label), caption);
      previews.append(item);
    });
  }
  render();
  return slot;
}

function updateMode() {
  const mode = $('modus').value;
  if (mode !== 'einseitig' && mode !== 'umblättern' && mode !== 'wenden') return;
  const single = mode === 'einseitig';
  $('hint').textContent = hints[mode];
  $('back').hidden = single;
  slots.hinten.input.disabled = single;
  notice($('error'), sizeError());
}

function selectContainer(keepMode = false) {
  const value = $('choice').value;
  const selected = containers.find(c => c.id === value);
  const loose = !value;
  $('new').hidden = $('kind').hidden = value !== '$new';
  $('sheet').hidden = loose;
  $('album').disabled = $('name').disabled = $('art').disabled = $('blatt').disabled = loose;
  $('album').value = selected?.id ?? '';
  $('name').value = selected?.name ?? '';
  $('art').value = selected?.art ?? 'Album';
  if (!keepMode) {
    $('blatt').value = '';
    $('modus').value = !loose && $('art').value === 'Album' ? 'umblättern' : 'wenden';
  }
  updateMode();
}

function setContainers(items: Container[], current = '') {
  containers = items;
  $('choice').replaceChildren(
    new Option('Ohne Behälter', ''),
    ...items.map(c => new Option(c.id + ' · ' + c.name, c.id)),
    new Option('Neuer Behälter …', '$new')
  );
  $('choice').value = current;
  selectContainer(!!current);
}

function countEditor(s: Series, path: string, info: HTMLParagraphElement) {
  const fragment = document.importNode($('countEditor').content, true);
  const panel = find(fragment, 'details');
  const summary = find(panel, 'summary');
  const editor = find(panel, 'form');
  const fields = find(editor, 'fieldset');
  const input = find(editor, 'input', '[name="anzahl"]');
  const remove = find(editor, 'button', '[type="button"]');
  const failure = find(editor, 'p', '[role="alert"]');
  const status = find(fragment, 'p', '[role="status"]');
  function reset() {
    input.value = String(s.anzahl ?? '');
    remove.hidden = s.anzahl == null;
    summary.textContent = remove.hidden ? 'Kontrollzahl ergänzen' : 'Kontrollzahl ändern';
    notice(failure);
  }
  reset();
  panel.ontoggle = () => {
    if (panel.open) notice(status);
    else if (!fields.disabled) reset();
  };
  remove.onclick = () => {
    input.value = '';
    editor.requestSubmit();
  };
  editor.onsubmit = async event => {
    event.preventDefault();
    if (fields.disabled) return;
    const anzahl = input.value ? input.valueAsNumber : null;
    fields.disabled = true;
    notice(failure);
    try {
      const {serie} = await api(path, seriesResponse, 'PATCH', {anzahl, bisher:s.anzahl ?? null});
      s.anzahl = serie.anzahl;
      info.textContent = seriesInfo(s);
      reset();
      panel.open = false;
      summary.focus({preventScroll:true});
      notice(status, s.anzahl == null ? 'Kontrollzahl gelöscht.' : 'Kontrollzahl gespeichert.');
    } catch (error) {
      panel.open = true;
      notice(failure, errorText(error));
      if (error instanceof RequestError && (error.status === 409 || error.status === 404)) {
        const reload = element('button', 'Seite aktualisieren', 'link');
        reload.type = 'button';
        reload.onclick = () => location.reload();
        failure.append(' ', reload);
        reload.focus({preventScroll:true});
      }
    } finally {
      fields.disabled = false;
    }
  };
  return fragment;
}

function seriesInfo(s: Series) {
  return [s.name, s.erstellt, s.modus, s.anzahl && s.anzahl + ' Stück'].filter(Boolean).join(' · ');
}

function resumeSeries({serie:s, version}: Draft) {
  const dialog = $('resume');
  const editor = $('resumeForm');
  const fields = find(editor, 'fieldset');
  const mode = find(editor, 'select');
  const front = find(editor, 'input', '[name=vorn]');
  const back = find(editor, 'input', '[name=hinten]');
  const count = find(editor, 'input', '[name=anzahl]');
  editor.reset();
  mode.replaceChildren(...Array.from($('modus').options, option => option.cloneNode(true)));
  mode.value = s.modus;
  function update() {
    mode.disabled = !front.files?.length;
    count.min = mode.disabled ? String(Math.max(1, s.bestand)) : '1';
    if (mode.disabled) mode.value = s.modus;
    back.disabled = mode.disabled || mode.value === 'einseitig';
    back.required = !back.disabled;
    if (back.disabled) back.value = '';
  }
  front.onchange = mode.onchange = update;
  update();
  $('resumeTitle').textContent = 'Wieder öffnen · ' + seriesTitle(s);
  $('resumeInfo').textContent = 'Serie ' + s.id + ' · ' + s.bestand + ' Stück bleiben im Katalog. Nach der Sicherung kannst du weitere Stücke in einem neuen Entwurf hinzufügen.';
  notice($('resumeError'));
  notice($('resumeStatus'));
  $('dismissResume').onclick = () => dialog.close();
  dialog.oncancel = event => { if (fields.disabled) event.preventDefault(); };
  editor.onsubmit = async event => {
    event.preventDefault();
    if (fields.disabled) return;
    const body = new FormData();
    for (const [key, value] of Object.entries({wiederaufnahme:s.id, version, album:s.album,
      name:s.name, art:s.art, blatt:s.blatt, notiz:s.notiz, modus:mode.value})) {
      if (value != null) body.set(key, String(value));
    }
    if (count.value) body.set('anzahl', String(count.valueAsNumber));
    for (const input of [front, back]) {
      const file = input.files?.[0];
      if (!input.disabled && file) body.set(input.name, file);
    }
    fields.disabled = true;
    notice($('resumeError'));
    notice($('resumeStatus'), 'Sicherung und Entwurf werden angelegt …');
    try {
      await api(base, seriesResponse, 'POST', body);
      dialog.close();
      location.assign(seriesUrl(s.id) + '/entwurf');
    } catch (error) {
      notice($('resumeError'), errorText(error));
    } finally {
      notice($('resumeStatus'));
      fields.disabled = false;
    }
  };
  dialog.showModal();
}

function anchor(label: string, href: string) {
  const link = element('a', label);
  link.href = href;
  return link;
}

const seriesUrl = (id: string) => '/aufnahmen/' + encodeURIComponent(id);
const receiptUrl = (id: string) => '/belege/' + encodeURIComponent(id);
const coinUrl = (id: string) => '/muenzen/' + encodeURIComponent(id);

function seriesTitle(s: Series) {
  return [s.album || 'Ohne Behälter', s.blatt && 'Blatt ' + s.blatt].filter(Boolean).join(' · ');
}

function title(text: string, section = 'Fotoaufnahme') {
  document.title = text + ' · ' + section + ' · Münzarchiv';
  $('section').textContent = section;
  $('heading').textContent = text;
}

function photoStrip(s: Series, first: boolean) {
  let detail = 0;
  return s.fotos.map((f, index) => {
    const label = f.seite === 'vorn' ? 'Vorderseite' : f.seite === 'hinten' ? 'Rückseite' : 'Detail ' + (++detail);
    return photo(f.vorschau || f.url, label, f.url, first && index === 0);
  });
}

function seriesCard(s: Series, first: boolean, data?: Draft) {
  const url = seriesUrl(s.id);
  const card = element('article', '');
  const line = element('div', '', 'row');
  const open = s.status === 'offen';
  const heading = element('h2', '');
  heading.append(data ? 'Serie ' + s.id : anchor(seriesTitle(s), url));
  line.append(heading, element('span', open ? 'Offen' : 'Erfasst', open ? 'status open' : 'status'));
  const info = element('p', seriesInfo(s), 'muted');
  card.append(line, info);
  if (!data) card.append(anchor('Serie ' + s.id, url));
  if (s.notiz) card.append(element('p', s.notiz, 'note'));
  const strip = element('div', '', 'strip');
  strip.append(...photoStrip(s, first));
  card.append(strip);
  const actions = element('div', '', 'actions');
  actions.append(anchor(!open ? 'Abschluss ansehen' : canEdit ? 'Entwurf bearbeiten' : 'Entwurf ansehen', url + '/entwurf'));
  if (data && canEdit) {
    if (open) card.append(countEditor(s, base + '/' + encodeURIComponent(s.id), info));
    else {
      const resume = element('button', 'Wieder öffnen', 'link');
      resume.type = 'button';
      resume.onclick = () => resumeSeries(data);
      actions.append(resume);
    }
  }
  const link = anchor('AVIF-Fotos laden (.tar.gz)', '/api/v1' + url + '/export');
  link.download = '';
  actions.append(link);
  card.append(actions);
  if (data) {
    if (s.bereich) card.append(anchor('Bereich ' + s.bereich, '/bereiche/' + encodeURIComponent(s.bereich)));
    else if (s.album) card.append(anchor('Behälter ' + s.album, '/aufbewahrung/' + encodeURIComponent(s.album)));
    showOccupancy(card, data);
  }
  return card;
}

function showOccupancy(host: HTMLElement, data: Draft) {
  if (!data.abgleich?.length) return;
  const counted = new Set(data.vorhanden?.map(c => c.id));
  const marked = new Map(data.bildbelegung?.map(c => [c.id, c]));
  const list = element('ul', '');
  for (const coin of data.abgleich) {
    const item = element('li', '');
    const link = anchor(coin.id, coinUrl(coin.id));
    link.target = '_blank';
    link.rel = 'noopener';
    const place = marked.get(coin.id);
    item.append(link, ' · Heute ' + locationText(coin),
      place ? ' · Auf dem Foto ' + (positionText(place) || 'markiert') : '',
      counted.has(coin.id) ? ' · mitgezählt' : ' · nur zum Abgleich');
    list.append(item);
  }
  host.append(element('h3', 'Bisherige Stücke abgleichen'),
    element('p', 'Bekannte Stücke über ihre Inventarnummer zuordnen. Das gilt auch für lose und umgelagerte Münzen.', 'muted'), list);
}

function showQueue(series: Series[], url: URL) {
  $('eingang').hidden = false;
  const page = queuePage(url, series.length);
  $('counter').textContent = series.length ?
    series.filter(s => s.status === 'offen').length + ' offen · ' + series.length + ' insgesamt' : 'Noch keine Aufnahmen.';
  $('list').replaceChildren(...series.slice(page.offset, page.offset + 8).map((s, i) => seriesCard(s, i === 0)));
  const pager = $('pager');
  pager.hidden = page.last === 1;
  if (page.previous) pager.append(anchor('Zurück', page.previous));
  pager.append(element('span', 'Seite ' + page.current + ' von ' + page.last));
  if (page.next) pager.append(anchor('Weiter', page.next));
}

function showSeries(data: Draft, draft: boolean) {
  const s = data.serie;
  const closed = s.status === 'erfasst';
  const view = $('object');
  view.hidden = false;
  title(seriesTitle(s), draft ? (closed ? 'Abgeschlossener Entwurf' : 'Gespeicherter Entwurf') : 'Aufnahmeserie');
  if (draft) {
    view.append(anchor('Zur Serie ' + s.id, seriesUrl(s.id)));
    if (closed) view.append(element('p', 'Diese Serie ist abgeschlossen.'));
    else {
      view.append(element('p', data.version ? 'Version ' + data.version : 'Noch kein Entwurf gespeichert.'));
      const strip = element('div', '', 'strip');
      strip.append(...photoStrip(s, true));
      view.append(strip);
      if (data.notiz) view.append(element('p', data.notiz, 'note'));
      const items = element('ol', '');
      for (const [i, piece] of data.ergebnis.muenzen.entries()) {
        const item = element('li', pieceText(piece, i));
        if (piece.bestand) item.append(' ', anchor('Exemplar ansehen', coinUrl(piece.bestand)));
        if (piece.ort !== undefined) item.append(' · Ziel ' + locationText(piece.ort));
        items.append(item);
      }
      const details = element('details', '');
      details.append(element('summary', 'Alle Angaben als JSON'), element('pre', JSON.stringify(data.ergebnis, null, 2)));
      view.append(items, details);
    }
  } else {
    view.append(seriesCard(s, true, data));
    if (!closed) view.append(element('p', data.version ?
      'Entwurf · Version ' + data.version + ' · ' + data.ergebnis.muenzen.length + ' Stück' : 'Noch kein Entwurf gespeichert.'));
  }
  if (s.belege?.length || closed) {
    view.append(element('h2', 'Übernahmebelege'));
    if (!s.belege?.length) view.append(element('p', 'Zu diesem Abschluss ist kein Beleg überliefert.'));
    for (const receipt of s.belege ?? []) {
      const entry = element('p', '');
      entry.append(anchor('Beleg ' + receipt.id, receiptUrl(receipt.id)), ' · ' + receipt.erstellt);
      view.append(entry);
    }
  }
}

function previewImages(series: Series, piece: Piece) {
  const views = element('div', '', 'review-images');
  for (const side of ['vorn', 'hinten'] as const) {
    const source = series.fotos.find(p => p.id === series.fotosatz[side]);
    const coords = piece[side];
    if (!source || !Array.isArray(coords) || coords.length !== 4 || !coords.every(Number.isFinite)) continue;
    const [x, y, d, angle] = coords as number[];
    const label = side === 'vorn' ? 'Vorderseite' : 'Rückseite';
    const link = anchor('', source.url);
    link.target = '_blank';
    link.rel = 'noopener';
    const frame = element('span', '', 'review-crop');
    const img = new Image();
    img.alt = label + ' im Gesamtfoto öffnen';
    img.decoding = 'async';
    img.loading = 'lazy';
    img.onerror = () => { frame.textContent = 'Foto öffnen'; };
    const size = d * 1.1;
    Object.assign(img.style, {
      aspectRatio: source.breite + ' / ' + source.hoehe,
      width: 100 * source.breite / size + '%',
      left: 50 - 100 * x / size + '%',
      top: 50 - 100 * y / size + '%',
      transformOrigin: 100 * x / source.breite + '% ' + 100 * y / source.hoehe + '%',
      transform: 'rotate(' + angle + 'deg)',
    });
    img.src = source.vorschau || source.url;
    frame.append(img);
    link.append(frame, label);
    views.append(link);
  }
  return views;
}

function assignmentList(stats: Pick<Assignment, 'zuordnungen'>, draft?: Piece[], series?: Series) {
  return stats.zuordnungen.map((entry, index) => {
    const piece = draft?.[index];
    const row = element('li', entry.neu ? 'Neu' : 'Zusätzliche Fotos');
    if (entry.id && (!draft || !entry.neu)) row.append(' ', anchor(entry.id, coinUrl(entry.id)));
    if (piece) {
      const details = [piece.typ, piece.typ && (piece.typSicher ? 'Typ sicher' : 'Typ unsicher'),
        piece.jahr, piece.jahrStatus || (entry.neu && 'Jahr offen'), positionText(piece)].filter(Boolean);
      if (details.length) row.append(' · ' + details.join(' · '));
      if (series) row.append(previewImages(series, piece));
    }
    const action = piece && !entry.neu && piece.ort === undefined ? 'Ort bleibt' : 'Ziel';
    row.append(element('div', action + ' · ' + locationText({...entry.ort, ...entry.aufnahmeziel}), 'muted'));
    return row;
  });
}

function showReceipt(receipt: Receipt) {
  const view = $('object');
  title('Beleg ' + receipt.id, 'Übernahme');
  view.hidden = false;
  view.append(element('p', receipt.erstellt), anchor('Serie ' + receipt.serie, seriesUrl(receipt.serie)));
  if (receipt.fotosatz) {
    const photos = element('p', receipt.fotosatz.modus + ' · ');
    photos.append(anchor('Vorderseite', '/fotos/' + encodeURIComponent(receipt.fotosatz.vorn)));
    if (receipt.fotosatz.hinten) photos.append(' · ', anchor('Rückseite', '/fotos/' + encodeURIComponent(receipt.fotosatz.hinten)));
    view.append(photos);
  }
  if (receipt.sicherung) view.append(element('p', 'Vor der Übernahme wurde eine Sicherung erstellt.'));
  if (receipt.unvollstaendig) view.append(element('p', 'Dieser ältere Beleg ist nur teilweise erhalten.', 'warn'));
  if (receipt.anzahl != null) view.append(element('p', receipt.anzahl + ' Stück in der Serie'));
  if (receipt.neu != null) view.append(element('p', receipt.neu + ' neue Stücke'));
  if (receipt.bekannt != null) view.append(element('p', receipt.bekannt + ' bekannte Stücke mit zusätzlichen Fotos'));
  const rows = element('ol', '');
  if (receipt.zuordnungen?.length) {
    rows.append(...assignmentList({zuordnungen: receipt.zuordnungen}));
  } else {
    for (const id of receipt.nummern ?? []) {
      const item = element('li', '');
      item.append(anchor(id, coinUrl(id)));
      rows.append(item);
    }
    for (const place of receipt.plaetze ?? []) rows.append(element('li', positionText(place) + ' · ' + place.anzahl + ' Stück'));
  }
  if (rows.children.length) view.append(element('h2', 'Zuordnung bei der Übernahme'), rows);
}

async function start(url: URL) {
  const redirect = legacyTarget(url);
  if (redirect) return location.replace(redirect);
  const {rolle} = await session();
  canEdit = rolle === 'bearbeiten' || rolle === 'verwalten';
  mountNavigation(rolle);
  notice($('loadStatus'));
  if (url.pathname === '/aufnahmen') {
    title('Eingang');
    const {serien} = await api(base, (v): v is {serien: Series[]} =>
      record(v) && Array.isArray(v.serien) && v.serien.every(isSeries));
    return showQueue(serien, url);
  }
  if (url.pathname === '/aufnahmen/neu') {
    title('Fotos aufnehmen', 'Neue Serie');
    if (!canEdit) throw new Error('Zum Aufnehmen von Fotos brauchst du Bearbeitungsrechte.');
    setContainers(Object.values((await readPlaces()).alben));
    initialValues = captureValues();
    form.addEventListener('input', checkCapture);
    form.addEventListener('change', checkCapture);
    form.hidden = $('guide').hidden = false;
    return;
  }
  const receipt = /^\/belege\/([^/]+)$/.exec(url.pathname);
  if (receipt) {
    const value = await api(url.pathname, isReceipt);
    if (value.id !== decodeURIComponent(receipt[1])) throw new Error('Beleg nicht gefunden.');
    return showReceipt(value);
  }
  const match = /^\/aufnahmen\/([^/]+)(\/entwurf)?$/.exec(url.pathname);
  if (!match) throw new Error('Aufnahme nicht gefunden.');
  const data = await api(url.pathname, isDraft);
  if (data.serie.id !== decodeURIComponent(match[1])) throw new Error('Serie nicht gefunden.');
  if (match[2] && canEdit && data.serie.status === 'offen') {
    const catalog = await readCatalog('/katalog');
    return editDraft(data, base + '/' + match[1], catalog);
  }
  showSeries(data, !!match[2]);
}

$('review').onclose = () => { pending = undefined; };
$('cancel').onclick = () => $('review').close();
$('review').oncancel = event => { if ($('cancel').disabled) event.preventDefault(); };
$('confirm').onclick = async () => {
  if (!pending || $('confirm').disabled) return;
  $('cancel').disabled = $('confirm').disabled = true;
  try {
    const result = await api(pending.path + '/uebernehmen', isReceipt, 'POST', pending.body);
    $('review').close();
    location.replace(receiptUrl(result.id));
  } catch (error) {
    notice($('importError'), errorText(error));
    if (error instanceof RequestError && error.status === 409) {
      pending = undefined;
      notice($('importError'), errorText(error) + ' Schließe die Vorschau und prüfe den Entwurf erneut.');
    }
  } finally {
    $('cancel').disabled = false;
    $('confirm').disabled = !pending;
  }
};

form.onsubmit = async event => {
  event.preventDefault();
  if ($('fields').disabled) return;
  const invalidSize = sizeError();
  if (invalidSize) return notice($('error'), invalidSize);
  if (!slots.vorn.files.length) {
    notice($('error'), 'Bitte wähle ein Foto der Vorderseite.');
    return find($('front'), 'button').focus();
  }
  if ($('modus').value !== 'einseitig' && !slots.hinten.files.length) {
    notice($('error'), 'Wähle ein Foto der Rückseite oder stelle auf „Nur die Vorderseite“ um.');
    return find($('back'), 'button').focus();
  }
  const data = new FormData(form);
  for (const key of ['album','name','notiz']) {
    const entry = data.get(key);
    const value = typeof entry === 'string' ? entry.trim() : '';
    if (value) data.set(key, value);
    else data.delete(key);
  }
  // Das Zahlenfeld erlaubt auch Exponenten. Die API erwartet ganze Dezimalzahlen.
  for (const key of ['blatt','anzahl']) {
    const field = find(form, 'input', '[name="' + key + '"]');
    if (!field.disabled && field.value) data.set(key, String(field.valueAsNumber));
    else data.delete(key);
  }
  for (const [name, slot] of Object.entries(slots)) {
    data.delete(name);
    if (!slot.input.disabled) slot.files.forEach(file => data.append(name, file));
  }
  notice($('error'));
  notice($('saved'));
  $('fields').disabled = true;
  $('submit').textContent = 'Fotos werden gespeichert …';
  try {
    const {serie} = await api(base, seriesResponse, 'POST', data);
    for (const slot of Object.values(slots)) {
      slot.files = [];
      slot.render();
    }
    find(form, 'input', '[name="anzahl"]').value = '';
    find(form, 'textarea', '[name="notiz"]').value = '';
    if (serie.album && serie.name && serie.art && !containers.some(c => c.id === serie.album)) {
      containers.push({id: serie.album, name: serie.name, art: serie.art});
    }
    setContainers(containers, serie.album ?? '');
    $('blatt').value = serie.blatt ? String(Math.min(99999, serie.blatt + 1)) : '';
    initialValues = captureValues();
    setDirty(false);
    notice($('saved'), 'Serie gespeichert. ');
    $('saved').append(anchor('Serie ansehen', seriesUrl(serie.id)), ' · ',
      anchor('Entwurf bearbeiten', seriesUrl(serie.id) + '/entwurf'));
    $('saved').focus();
  } catch (error) {
    notice($('error'), errorText(error));
  } finally {
    $('fields').disabled = false;
    $('submit').textContent = 'Serie speichern';
  }
};

const slots: Record<Side, Slot> = {
  vorn: addSlot('front', 'vorn', 'Vorderseite'),
  hinten: addSlot('back', 'hinten', 'Rückseite'),
  detail: addSlot('details', 'detail', 'Detailfoto', 4),
};
$('modus').onchange = updateMode;
$('art').onchange = () => {
  $('modus').value = $('art').value === 'Album' ? 'umblättern' : 'wenden';
  updateMode();
};
$('choice').onchange = () => selectContainer();
$('reload').onclick = () => location.reload();

function editDraft(data: Draft, path: string, catalog: Catalog) {
  const select = $('piece');
  const raw = $('rawDraft');
  const fields = $('draftFields');
  const id = data.serie.id;
  const known = new Map(catalog.muenzen.map(c => [c.id, c]));
  const knownOptions = element('optgroup', '');
  knownOptions.label = 'Vorhandenes Exemplar · Fotos ergänzen';
  for (const c of catalog.muenzen) knownOptions.append(new Option(coinText(c), c.id));
  const places = element('optgroup', '');
  places.label = 'Behälter und Bereiche';
  for (const c of Object.values(catalog.alben)) {
    places.append(new Option(c.id + ' · ' + c.name, 'album:' + c.id));
    for (const area of Object.values(catalog.bereiche).filter(b => b.album === c.id)) {
      places.append(new Option([c.id, 'Blatt ' + area.blatt, area.name, area.id].filter(Boolean).join(' · '),
        'bereich:' + area.id));
    }
  }
  if (data.serie.status !== 'offen') throw new Error('Serie bereits erfasst. Eingang aktualisieren.');
  let result = data.ergebnis;
  if (!data.serie.nachtrag && result.fotosatz === undefined) result.fotosatz = data.serie.fotosatz;
  const newTypes = new Set<string>();
  let version = data.version;
  let rawChanged = false;
  const message = (text: string) => notice($('draftStatus'), text);
  const failure = (text = '') => notice($('draftError'), text);
  const changed = () => {
    setDirty(true);
    message('Noch nicht gespeichert');
  };
  const clean = () => {
    setDirty(false);
    message('Version ' + version + ' · ' + result.muenzen.length + ' Stück im Entwurf');
  };

  function updateRaw() {
    // Nur in diesem Formular angelegte, verwaiste Typen entfernen.
    for (const key of newTypes) {
      if (!result.muenzen.some(piece => piece.typ === key)) {
        delete result.ausgaben?.[key];
        newTypes.delete(key);
        refreshTypes();
      }
    }
    raw.value = JSON.stringify(result, null, 2);
    rawChanged = false;
    $('pieceFields').inert = false;
    select.disabled = $('removePiece').disabled = !result.muenzen.length;
    const i = select.selectedIndex;
    if (i !== -1) select.options[i].text = pieceText(result.muenzen[i], i);
    $('addPiece').disabled = false;
  }

  function showPiece() {
    const panel = $('pieceFields');
    panel.replaceChildren();
    const index = select.selectedIndex;
    const coin = result.muenzen[index];
    if (!coin) {
      panel.append(element('p', 'Füge ein Stück hinzu oder lies eine Ergebnisdatei ein.', 'wide muted'));
      return;
    }
    const kind = kindOf(coin);
    const current = coin.bestand ? known.get(coin.bestand) : undefined;
    const identity = element('select', '');
    identity.id = 'identify';
    identity.name = 'zuordnung';
    identity.append(new Option('Ungeklärt', 'offen'), new Option('Neues Stück', 'neu'), knownOptions);
    if (coin.bestand && !current) identity.add(new Option('Unbekannte Nummer · ' + coin.bestand, coin.bestand));
    const selected = coin.bestand || kind;
    identity.value = selected;
    const label = element('label', 'Zuordnung', 'wide');
    label.append(identity);
    panel.append(label);
    const choose = () => {
      const value = identity.value;
      const next = value === 'offen' || value === 'neu' ? value : 'bestand';
      const other = identify(coin, next, known.get(value));
      const losing = Object.keys(coin).some(key => !['bestand', 'version'].includes(key) && !Object.hasOwn(other, key));
      if (losing && !confirm('Zuordnung ändern? Abweichende Katalogangaben und das gewählte Ziel werden zurückgesetzt.')) {
        identity.value = selected;
        return;
      }
      result.muenzen[index] = other;
      changed();
      render(index);
      find(panel, 'select', '#identify').focus();
    };
    identity.onchange = choose;
    if (current) {
      const info = element('p', '', 'wide muted');
      const detail = anchor('Exemplar ansehen', coinUrl(current.id));
      detail.target = '_blank';
      detail.rel = 'noopener';
      info.append(detail, ' · ' + coinText(current));
      panel.append(info);
      if (current.version !== coin.version) {
        const refresh = element('button', 'Aktuelle Fassung zuordnen', 'link');
        refresh.type = 'button';
        refresh.onclick = choose;
        panel.append(element('p', 'Dieses Exemplar wurde geändert. Prüfe die Zuordnung.', 'wide warn'), refresh);
      }
    }
    if (kind === 'offen') panel.append(element('p', 'Lege vor der Übernahme fest, ob dieses Stück schon im Katalog ist.', 'wide muted'));
    const preview = element('div', '', 'wide muted');
    preview.setAttribute('aria-live', 'polite');
    const typeLabel = element('label', 'Name des neuen Münztyps', 'wide');
    const typeName = element('input', '');
    const confirmed = element('input', '');
    confirmed.type = 'checkbox';
    confirmed.name = 'typSicher';
    confirmed.checked = coin.typSicher === true;
    confirmed.onchange = () => {
      coin.typSicher = confirmed.checked;
      updateSeries();
      changed();
      updateRaw();
    };
    typeName.name = 'typName';
    typeName.maxLength = 2000;
    typeLabel.append(typeName);
    function updateSeries() {
      const key = String(coin.typ ?? '');
      const inDraft = Object.hasOwn(result.ausgaben ?? {}, key);
      const inCatalog = Object.hasOwn(data.ausgaben ?? {}, key);
      const type = inDraft ? result.ausgaben?.[key] : inCatalog ? data.ausgaben?.[key] : undefined;
      typeLabel.hidden = inCatalog || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/.test(key) ||
        key === 'constructor' || key === 'prototype';
      typeName.value = type?.name ?? '';
      if (type) preview.replaceChildren(type.name || key, seriesLine(type, coin.typSicher === true));
      else preview.textContent = 'Wähle einen Typ oder vergib eine neue Kennung mit bis zu 40 Zeichen (A–Z, a–z, 0–9, Bindestrich, Unterstrich).';
    }
    typeName.oninput = () => {
      if (typeLabel.hidden) return;
      const key = String(coin.typ);
      const definitions = result.ausgaben ??= {};
      if (!Object.hasOwn(definitions, key)) newTypes.add(key);
      if (newTypes.has(key) && !typeName.value) delete definitions[key];
      else definitions[key] = {...definitions[key], name: typeName.value};
      changed();
      updateRaw();
    };
    typeName.onchange = () => { refreshTypes(); updateSeries(); };
    function field(key: string, title: string, kind = 'text', wide = false, target?: Location) {
      const source: Record<string, unknown> = target ? target as Record<string, unknown> : coin;
      const label = element('label', title, wide ? 'wide' : '');
      const input = element('input', '');
      input.type = kind;
      input.name = (target ? 'ort-' : '') + key;
      if (kind === 'number') {
        input.min = '1';
        input.max = key === 'jahr' ? '3000' : '99999';
        input.inputMode = 'numeric';
      }
      if (key === 'typ') {
        input.setAttribute('list', 'types');
        input.spellcheck = false;
        input.autocapitalize = 'none';
      }
      input.value = String(source[key] ?? '');
      input.oninput = () => {
        if (key === 'typ') {
          changeType(coin, input.value);
          confirmed.checked = coin.typSicher === true;
          updateSeries();
        } else if (kind === 'number') {
          if (input.value) source[key] = input.valueAsNumber;
          else if (key === 'jahr') source[key] = null;
          else delete source[key];
        } else if (input.value) source[key] = input.value;
        else delete source[key];
        changed();
        updateRaw();
      };
      label.append(input);
      panel.append(label);
    }
    panel.append(element('h2', 'Bildlage', 'wide'),
      element('p', 'Reihe und Fach sind optional. Verwende die Zählung auf dem Foto.', 'wide muted'));
    field('reihe', 'Reihe', 'number');
    field('fach', 'Fach', 'number');
    field('lage', 'Lage im Fach', 'text', true);
    if (kind === 'neu') {
      panel.append(element('h2', 'Neues Stück', 'wide'));
      field('typ', 'Typkennung', 'text', true);
      updateSeries();
      const confirmation = element('label', '', 'confirm-type wide');
      confirmation.append(confirmed, 'Münztyp sicher bestimmt');
      panel.append(preview, typeLabel, confirmation);
      field('jahr', 'Jahr', 'number');
      const label = element('label', 'Jahrstatus');
      const status = element('select', '');
      status.name = 'jahrStatus';
      for (const value of ['offen', 'vermutet', 'abgelesen']) status.add(new Option(value, value));
      status.value = String(coin.jahrStatus ?? 'offen');
      status.onchange = () => { coin.jahrStatus = status.value; changed(); updateRaw(); };
      label.append(status);
      panel.append(label);
      field('beobachtung', 'Beobachtung', 'text', true);
      field('pruefen', 'Zu prüfen', 'text', true);
    }
    if (kind !== 'offen') {
      const destination = element('select', '');
      destination.id = 'destination';
      destination.name = 'ort';
      destination.append(new Option(kind === 'bestand' ? 'Bisherigen Ort beibehalten' :
        (data.serie.album ? 'Aufnahmeort und Bildlage verwenden' : 'Lose wie bei der Aufnahme'), ''),
        new Option('Lose aufbewahren', 'lose'), places);
      const target = coin.ort;
      const value = target === undefined ? '' : target === null ? 'lose' :
        target.bereich ? 'bereich:' + target.bereich : 'album:' + target.album;
      destination.value = value;
      if (destination.selectedIndex === -1) {
        destination.add(new Option('Unbekanntes Ziel · ' + value, value));
        destination.value = value;
      }
      destination.onchange = () => {
        const [type, to] = destination.value.split(':');
        if (type === 'album') coin.ort = {album: to};
        else if (type === 'bereich') coin.ort = {bereich: to};
        else if (type === 'lose') coin.ort = null;
        else delete coin.ort;
        changed();
        updateRaw();
        showPiece();
        find(panel, 'select', '#destination').focus();
      };
      const label = element('label', 'Aufbewahrung nach der Übernahme', 'wide');
      label.append(destination);
      panel.append(label);
      if (target && typeof target === 'object') {
        field('reihe', 'Zielreihe (optional)', 'number', false, target);
        field('fach', 'Zielfach (optional)', 'number', false, target);
        field('lage', 'Lage im Zielfach (optional)', 'text', true, target);
      }
    }
    panel.append(element('h2', 'Bildausschnitte', 'wide'));
    for (const key of data.serie.modus === 'einseitig' ? ['vorn'] : ['vorn', 'hinten']) {
      const group = element('fieldset', '', 'wide');
      group.append(element('legend', (key === 'vorn' ? 'Vorderseite' : 'Rückseite') + ' · Originalpixel', 'muted'));
      const coords = element('div', '', 'coords');
      const current = coin[key];
      const values: unknown[] = Array.isArray(current) ? [...current] : [null, null, null, 0];
      ['Mitte X', 'Mitte Y', 'Durchmesser', 'Winkel °'].forEach((name, i) => {
        const label = element('label', name);
        const input = element('input', '');
        input.type = 'number';
        input.step = 'any';
        input.name = key + i;
        input.value = String(values[i] ?? '');
        input.oninput = () => {
          values[i] = input.value ? input.valueAsNumber : null;
          coin[key] = values;
          changed();
          updateRaw();
        };
        label.append(input);
        coords.append(label);
      });
      group.append(coords);
      panel.append(group);
    }
  }

  function refreshTypes() {
    $('types').replaceChildren(...Object.entries({...data.ausgaben, ...result.ausgaben})
      .map(([key, issue]) => new Option(issue?.name || key, key)));
  }

  function render(index = 0) {
    select.replaceChildren(...result.muenzen.map((coin, i) => new Option(pieceText(coin, i), String(i))));
    refreshTypes();
    select.selectedIndex = index;
    updateRaw();
    showPiece();
  }

  function parse(text: string) {
    const candidate: unknown = JSON.parse(text);
    if (!candidate || typeof candidate !== 'object' || !('serie' in candidate) || candidate.serie !== id ||
        !('muenzen' in candidate) || !Array.isArray(candidate.muenzen) ||
        !candidate.muenzen.every((c: unknown) => c && typeof c === 'object' && !Array.isArray(c))) {
      throw new Error('Die Ergebnisdatei passt nicht zu dieser Serie.');
    }
    verifyPhotos(data.serie.fotosatz, 'fotosatz' in candidate ? candidate.fotosatz : undefined, data.serie.nachtrag);
    newTypes.clear();
    result = candidate as DraftResult;
    result.fotosatz = data.serie.fotosatz;
    render();
    changed();
    failure();
  }

  title(seriesTitle(data.serie), 'Entwurf');
  $('draft').hidden = false;
  $('toSeries').href = seriesUrl(id);
  $('toSeries').textContent = 'Zur Serie ' + id;
  $('draftInfo').textContent = seriesInfo(data.serie);
  showOccupancy($('occupied'), data);
  $('draftNote').value = data.notiz;
  $('draftNote').oninput = changed;
  $('draftPhotos').replaceChildren(...photoStrip(data.serie, true));
  $('advanced').open = false;
  $('compare').hidden = true;
  $('resultFile').value = '';
  failure();
  render();
  clean();
  if (!samePhotos(data.serie.fotosatz, result.fotosatz)) {
    failure('Dieser Entwurf hat keinen passenden Fotosatz. Bitte mit den aktuellen Fotos neu zuordnen.');
    const reset = element('button', 'Mit aktueller Vorlage neu beginnen', 'link');
    reset.type = 'button';
    reset.onclick = () => {
      if (!confirm('Bisherige Zuordnungen im Editor verwerfen? Der gespeicherte Entwurf bleibt bis zum nächsten Speichern erhalten.')) return;
      parse(JSON.stringify({serie:id, fotosatz:data.serie.fotosatz, muenzen:[], ausgaben:result.ausgaben}));
      reset.remove();
    };
    $('occupied').append(reset);
  }
  select.onchange = showPiece;
  $('addPiece').onclick = () => {
    result.muenzen.push({bestand: null});
    render(result.muenzen.length - 1);
    changed();
    find($('pieceFields'), 'select').focus();
  };
  $('removePiece').onclick = () => {
    const index = select.selectedIndex;
    if (index < 0 || !confirm('Dieses Stück aus dem Entwurf entfernen?')) return;
    result.muenzen.splice(index, 1);
    render(Math.min(index, result.muenzen.length - 1));
    changed();
    (select.disabled ? $('addPiece') : select).focus();
  };
  raw.oninput = () => {
    rawChanged = true;
    $('pieceFields').inert = true;
    select.disabled = $('addPiece').disabled = $('removePiece').disabled = true;
    changed();
  };
  $('applyRaw').onclick = () => {
    try { parse(raw.value); } catch (error) { failure(errorText(error)); }
  };
  $('resultFile').onchange = async () => {
    const file = $('resultFile').files?.[0];
    if (!file) return;
    $('resultFile').value = '';
    if (result.muenzen.length && !confirm('Die Stücke im Editor durch die Datei ersetzen?')) return;
    fields.disabled = true;
    try {
      if (file.size > 4 * 1024 ** 2) throw new Error('Ergebnisdatei zu groß.');
      parse(await file.text());
    } catch (error) { failure(errorText(error)); }
    finally { fields.disabled = false; }
  };
  $('draftForm').onsubmit = async event => {
    event.preventDefault();
    if (fields.disabled) return;
    const review = event.submitter === $('checkDraft');
    fields.disabled = true;
    failure();
    try {
      if (rawChanged) parse(raw.value);
      verifyPhotos(data.serie.fotosatz, result.fotosatz, data.serie.nachtrag);
      if (dirty || version === 0) {
        const body = {serie:id, version, ergebnis:result, notiz:$('draftNote').value};
        const saved = await api(path + '/entwurf', (v): v is {version: number} =>
          record(v) && v.serie === id && v.version === version + 1, 'POST', body);
        version = saved.version;
        render(select.selectedIndex);
        clean();
      }
      if (!review) return;
      const stats = await api(path + '/pruefen', (v): v is Assignment =>
        record(v) && v.serie === id && v.version === version && identifier(v.vorschau) &&
        [v.neu, v.bekannt, v.anzahl].every(Number.isSafeInteger) && assignments(v.zuordnungen) &&
        record(v.fotosatz), 'POST', {serie:id, version});
      if (!stats.vorschau || stats.zuordnungen?.length !== result.muenzen.length ||
          !samePhotos(data.serie.fotosatz, stats.fotosatz)) {
        throw new Error('Die Vorschau ist unvollständig. Bitte prüfe den Entwurf erneut.');
      }
      $('reviewCount').textContent = 'Serie ' + id + ' · ' + seriesTitle(data.serie) + ' · ' + stats.neu + ' neu, ' +
        stats.bekannt + ' bekannt, insgesamt ' + stats.anzahl + ' Stück in der Serie. ' +
        'Vor der Übernahme wird automatisch eine Sicherung erstellt.';
      $('places').replaceChildren(...assignmentList(stats, result.muenzen, data.serie));
      $('places').scrollTop = 0;
      pending = {path, body:{serie:id, version, vorschau:stats.vorschau}};
      $('confirm').disabled = false;
      notice($('importError'));
      fields.disabled = false;
      $('review').showModal();
    } catch (error) {
      failure(errorText(error));
      if (error instanceof RequestError && error.status === 409) {
        $('compare').hidden = true;
        $('reconcile').onclick = null;
        try {
          const latest = await api(path + '/entwurf', isDraft);
          if (latest.serie.status !== 'offen') return failure('Serie bereits übernommen.');
          if (!samePhotos(data.serie.fotosatz, latest.serie.fotosatz) ||
              latest.serie.anzahl !== data.serie.anzahl ||
              JSON.stringify(data.abgleich) !== JSON.stringify(latest.abgleich) ||
              JSON.stringify(data.bildbelegung) !== JSON.stringify(latest.bildbelegung)) {
            return failure('Fotos, Kontrollzahl oder Belegung haben sich geändert. Eigene Eingaben separat sichern, die Seite neu laden und die Zuordnungen prüfen.');
          }
          if (latest.version === version) return;
          $('serverDraft').value = JSON.stringify({notiz:latest.notiz, ergebnis:latest.ergebnis}, null, 2);
          $('compare').hidden = false;
          $('reconcile').onclick = () => {
            if (!confirm('Serverfassung abgeglichen? Beim nächsten Speichern ersetzt dein Entwurf die angezeigte Fassung.')) return;
            version = latest.version;
            $('compare').hidden = true;
            changed();
            failure();
          };
        } catch (readError) { failure(errorText(readError)); }
      }
    } finally { fields.disabled = false; }
  };
}

start(new URL(location.href)).catch(error => {
  title('Ansicht nicht verfügbar');
  notice($('loadStatus'), errorText(error));
});
