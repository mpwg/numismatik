// SPDX-License-Identifier: AGPL-3.0-or-later
import { type Issue, seriesLine } from '../werte.js';

type Side = 'vorn' | 'hinten' | 'detail';
type Mode = 'umblättern' | 'wenden' | 'einseitig';

interface Container {
  id: string;
  name: string;
  art: 'Album' | 'Schachtel' | 'Tablett' | 'Etui' | 'Sonstiges';
}

interface Series {
  id: string;
  album: string;
  art: Container['art'];
  bestand: number;
  name: string;
  blatt: number;
  modus: Mode;
  status: 'offen' | 'erfasst';
  anzahl: number | null;
  notiz: string;
  fotos: {seite: Side; url: string; vorschau?: string}[];
}

interface DraftResult {
  serie: string;
  muenzen: Record<string, unknown>[];
  ausgaben?: Record<string, Issue>;
}
interface Place { reihe: number; fach: number; lage: string; id: string }

interface Draft {
  ausgaben?: Record<string, Issue>;
  vorhanden?: Place[];
  serie: Series;
  version: number;
  ergebnis: DraftResult;
  notiz: string;
}

interface Assignment {
  neu?: number;
  vorhanden?: Place[];
  vorschau: string;
  anzahl: number;
  plaetze: {reihe: number; fach: number; anzahl: number}[];
}

interface Slot {
  files: File[];
  urls: string[];
  input: HTMLInputElement;
  render: () => void;
}

const tags = {
  resume:'dialog', resumeTitle:'h2', resumeInfo:'p', resumeForm:'form', dismissResume:'button',
  resumeError:'p', resumeStatus:'p', occupied:'p',
  draft:'dialog', draftTitle:'h2', draftForm:'form', draftFields:'fieldset', closeDraft:'button',
  draftNote:'textarea', draftPhotos:'div', draftStatus:'p', draftError:'p', piece:'select',
  pieceFields:'div', addPiece:'button', checkDraft:'button', advanced:'details', rawDraft:'textarea',
  resultFile:'input', applyRaw:'button', compare:'div', serverDraft:'textarea', reconcile:'button',
  aufnahme: 'form', fields: 'fieldset', album: 'input', name: 'input', blatt: 'input',
  choice: 'select', art: 'select', modus: 'select', existing: 'label', kind: 'label',
  new: 'div', front: 'div', back: 'div', details: 'div', list: 'div',
  slot: 'template', countEditor: 'template', review: 'dialog', places: 'ul', counter: 'span',
  submit: 'button', reload: 'button', more: 'button', confirm: 'button', cancel: 'button',
  hint: 'p', error: 'p', saved: 'p', duplicate: 'p', loadStatus: 'p', reviewCount: 'p', importError: 'p',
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
const headers = {'X-Numismatik': '1'};
const hints: Record<Mode, string> = {
  'umblättern': 'Fotografiere zuerst die Vorderseite. Blättere dann wie in einem Buch um. Die Fächer liegen jetzt spiegelverkehrt.',
  'wenden': 'Drehe jede Münze einzeln um. Lass sie dabei an ihrem Platz und behalte die Blickrichtung bei.',
  'einseitig': 'Fotografiere das ganze Blatt oder die Einlage von oben. Die Rückseite bleibt offen.'
};
let series: Series[] = [];
let containers: Container[] = [];
let visible = 8;
let pending: {path: string; body: string} | undefined;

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

class RequestError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

async function request<T extends object>(path: string, options?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch('/api/serien' + path, options);
  } catch {
    throw new Error('Das Archiv ist nicht erreichbar. Prüfe die Verbindung und versuche es erneut.');
  }
  const result: (T & {error?: string}) | null = await response.json().catch(() => null);
  if (!response.ok || !result || result.error) {
    throw new RequestError(
      result?.error || 'Das Archiv konnte die Anfrage nicht verarbeiten. Bitte erneut versuchen.',
      response.status
    );
  }
  return result;
}

function photo(url: string, label: string, full = url) {
  const link = element('a', '');
  link.href = full;
  link.target = '_blank';
  link.rel = 'noopener';
  const frame = element('span', '', 'image');
  const img = new Image();
  img.alt = label + ' vergrößern';
  img.loading = 'lazy';
  img.decoding = 'async';
  img.fetchPriority = 'low';
  img.onerror = () => { frame.textContent = 'Vorschau nicht verfügbar'; };
  img.src = url;
  frame.append(img);
  link.append(frame, label);
  return link;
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

function checkDuplicate() {
  const exists = series.some(s => s.album === $('album').value.trim() && s.blatt === Number($('blatt').value));
  const warning = exists ? 'Für dieses Blatt gibt es bereits eine Serie. Öffne die Serie im Eingang.' : '';
  $('blatt').setCustomValidity(warning);
  notice($('duplicate'), warning);
}

function selectContainer(keepMode = false) {
  const selected = containers.find(c => c.id === $('choice').value);
  $('new').hidden = $('kind').hidden = !!selected;
  $('album').value = selected?.id || '';
  $('name').value = selected?.name || '';
  $('art').value = selected?.art || 'Album';
  const last = series.filter(s => s.album === selected?.id).reduce((max, s) => Math.max(max, s.blatt), 0);
  $('blatt').value = String(Math.min(99999, last + 1));
  if (!keepMode) $('modus').value = $('art').value === 'Album' ? 'umblättern' : 'wenden';
  updateMode();
  checkDuplicate();
}

function countEditor(s: Series, path: string, info: HTMLParagraphElement, importButton: HTMLButtonElement) {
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
    if (fields.disabled || importButton.disabled) return;
    const anzahl = input.value ? input.valueAsNumber : null;
    fields.disabled = importButton.disabled = true;
    notice(failure);
    try {
      const {serie} = await request<{serie: Series}>(path, {
        method:'PATCH', headers:{...headers, 'Content-Type':'application/json'},
        body:JSON.stringify({anzahl, bisher:s.anzahl ?? null})
      });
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
        const reload = element('button', 'Eingang aktualisieren', 'link');
        reload.type = 'button';
        reload.onclick = () => load();
        failure.append(' ', reload);
        reload.focus({preventScroll:true});
      }
    } finally {
      fields.disabled = importButton.disabled = false;
    }
  };
  return fragment;
}

function seriesInfo(s: Series) {
  return [s.name, s.modus, s.anzahl && s.anzahl + ' Stück'].filter(Boolean).join(' · ');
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
  count.min = String(Math.max(1, s.bestand));
  mode.replaceChildren(...Array.from($('modus').options, option => option.cloneNode(true)));
  mode.value = s.modus;
  function update() {
    mode.disabled = !front.files?.length;
    if (mode.disabled) mode.value = s.modus;
    back.disabled = mode.disabled || mode.value === 'einseitig';
    back.required = !back.disabled;
    if (back.disabled) back.value = '';
  }
  front.onchange = mode.onchange = update;
  update();
  $('resumeTitle').textContent = s.album + ' · Blatt ' + s.blatt;
  $('resumeInfo').textContent = s.bestand + ' Stück bleiben im Katalog. Nach der Sicherung kannst du weitere Stücke in einem neuen Entwurf hinzufügen.';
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
      body.set(key, String(value));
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
      await request('', {method:'POST', headers, body});
      dialog.close();
      await load(null, s.album + ' · Blatt ' + s.blatt + ' ist wieder offen. Ergänze nur neue Stücke.');
      $('loadStatus').tabIndex = -1;
      $('loadStatus').focus();
    } catch (error) {
      notice($('resumeError'), errorText(error));
    } finally {
      notice($('resumeStatus'));
      fields.disabled = false;
    }
  };
  dialog.showModal();
}

function showSeries(s: Series) {
  const path = '/' + encodeURIComponent(s.id);
  const card = element('article', '');
  const line = element('div', '', 'row');
  const open = s.status === 'offen';
  line.append(element('strong', s.album + ' · Blatt ' + s.blatt),
    element('span', open ? 'Offen' : 'Erfasst', open ? 'status open' : 'status'));
  const info = element('p', seriesInfo(s), 'muted');
  card.append(line, info, element('p', 'Serie ' + s.id, 'muted'));
  if (s.notiz) card.append(element('p', s.notiz, 'note'));
  const strip = element('div', '', 'strip');
  let detail = 0;
  for (const f of s.fotos) {
    const label = f.seite === 'vorn' ? 'Vorderseite' : f.seite === 'hinten' ? 'Rückseite' : 'Detail ' + (++detail);
    strip.append(photo(f.vorschau || f.url, label, f.url));
  }
  const actions = element('div', '', 'actions');
  const button = element('button', open ? 'Entwurf bearbeiten' : 'Wieder öffnen', 'link');
  button.type = 'button';
  button.onclick = async () => {
    button.disabled = true;
    try {
      const data = await request<Draft>(path + '/entwurf');
      button.disabled = false;
      if (data.serie.status !== s.status || data.serie.bestand !== s.bestand) {
        return await load(null, 'Serie geändert. Bitte prüfe den aktuellen Stand.');
      }
      if (open) editDraft(data, path, strip);
      else resumeSeries(data);
    } catch (error) {
      notice($('loadStatus'), errorText(error));
    } finally {
      button.disabled = false;
    }
  };
  actions.append(button);
  if (open) card.append(countEditor(s, path, info, button));
  const link = element('a', 'AVIF-Fotos laden (.tar.gz)', 'download');
  link.href = '/api/serien' + path + '/export';
  link.download = '';
  actions.append(link);
  card.append(strip, actions);
  return card;
}

function postAssignment(path: string, body: string) {
  return request<Assignment>(path, {method:'POST', headers:{...headers, 'Content-Type':'application/json'}, body});
}

$('cancel').onclick = () => $('review').close();
$('review').oncancel = event => { if ($('confirm').disabled) event.preventDefault(); };
$('confirm').onclick = async () => {
  if (!pending) return;
  $('cancel').disabled = $('confirm').disabled = true;
  try {
    const result = await postAssignment(pending.path + '/uebernehmen', pending.body);
    $('review').close();
    $('draft').close();
    await load(null, (result.neu ?? result.anzahl) + ' neue Stücke im Katalog.');
  } catch (error) {
    notice($('importError'), errorText(error));
  } finally {
    $('cancel').disabled = $('confirm').disabled = false;
  }
};

function renderList() {
  $('list').replaceChildren(...series.slice(0,visible).map(showSeries));
  $('more').hidden = series.length <= visible;
  $('counter').textContent = String(series.filter(s => s.status === 'offen').length);
}

async function load(preferred?: string | null, message?: string) {
  $('reload').disabled = true;
  try {
    const data = await request<{serien: Series[]; alben: Container[]}>('');
    series = data.serien;
    containers = Object.values(data.alben);
    const selected = preferred ?? $('choice').value;
    $('choice').replaceChildren(...containers.map(c => new Option(c.id + ' · ' + c.name, c.id)), new Option('Neuer Behälter …', ''));
    $('existing').hidden = containers.length === 0;
    $('choice').value = selected;
    if (preferred || (selected && !$('choice').value)) selectContainer(!!preferred);
    checkDuplicate();
    renderList();
    notice($('loadStatus'), message || (series.length ? '' : 'Noch keine Aufnahmen. Speichere die erste Serie.'));
  } catch (error) {
    notice($('loadStatus'), [message, errorText(error)].filter(Boolean).join(' '));
  } finally {
    $('reload').disabled = false;
  }
}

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
    if (field.value) data.set(key, String(field.valueAsNumber));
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
    const {serie} = await request<{serie: Series}>('', {method:'POST', headers, body:data});
    for (const slot of Object.values(slots)) {
      slot.files = [];
      slot.render();
    }
    find(form, 'input', '[name="anzahl"]').value = '';
    find(form, 'textarea', '[name="notiz"]').value = '';
    $('blatt').value = String(Math.min(99999, serie.blatt + 1));
    notice($('saved'), serie.album + ' · Blatt ' + serie.blatt + ' liegt im Eingang. Du kannst jetzt das nächste Blatt aufnehmen.');
    $('saved').scrollIntoView({block:'center'});
    await load(serie.album);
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
$('album').oninput = $('blatt').oninput = checkDuplicate;
$('reload').onclick = () => load();
$('more').onclick = () => { visible += 8; renderList(); };
updateMode();
load();

function editDraft(data: Draft, path: string, strip: HTMLElement) {
  const dialog = $('draft');
  const select = $('piece');
  const raw = $('rawDraft');
  const fields = $('draftFields');
  const id = data.serie.id;
  if (data.serie.status !== 'offen') throw new Error('Serie bereits erfasst. Eingang aktualisieren.');
  let result = data.ergebnis;
  let version = data.version;
  let dirty = false;
  let rawChanged = false;
  const message = (text: string) => notice($('draftStatus'), text);
  const failure = (text = '') => notice($('draftError'), text);
  const changed = () => { dirty = true; message('Noch nicht gespeichert'); };
  const clean = () => {
    dirty = false;
    message('Version ' + version + ' · ' + result.muenzen.length + ' Stück im Entwurf');
  };

  function updateRaw() {
    raw.value = JSON.stringify(result, null, 2);
    rawChanged = false;
    $('pieceFields').inert = false;
    select.disabled = !result.muenzen.length;
    $('addPiece').disabled = false;
  }

  function showPiece() {
    const panel = $('pieceFields');
    panel.replaceChildren();
    const coin = result.muenzen[select.selectedIndex];
    if (!coin) return;
    const preview = element('div', '', 'wide muted');
    preview.setAttribute('aria-live', 'polite');
    function updateSeries() {
      const key = String(coin.typ ?? '');
      const type = result.ausgaben?.[key] ?? data.ausgaben?.[key];
      preview.replaceChildren(seriesLine(type, coin.typSicher === true));
    }
    function field(key: string, title: string, kind = 'text', wide = false) {
      const label = element('label', title, wide ? 'wide' : '');
      const input = element('input', '');
      input.type = kind;
      if (kind === 'number') { input.min = '1'; input.max = key === 'jahr' ? '3000' : '99999'; }
      input.value = String(coin[key] ?? '');
      input.oninput = () => {
        if (kind === 'number') {
          if (input.value) coin[key] = input.valueAsNumber;
          else if (key === 'jahr') coin[key] = null;
          else delete coin[key];
        } else if (input.value) coin[key] = input.value;
        else delete coin[key];
        if (key === 'typ') updateSeries();
        changed();
        updateRaw();
      };
      label.append(input);
      panel.append(label);
    }
    field('reihe', 'Reihe', 'number');
    field('fach', 'Fach', 'number');
    field('lage', 'Lage im Fach');
    field('typ', 'Typkennung');
    updateSeries();
    panel.append(preview);
    field('jahr', 'Jahr', 'number');
    const label = element('label', 'Jahrstatus');
    const status = element('select', '');
    for (const value of ['offen', 'vermutet', 'abgelesen']) status.add(new Option(value, value));
    status.value = String(coin.jahrStatus ?? 'offen');
    status.onchange = () => { coin.jahrStatus = status.value; changed(); updateRaw(); };
    label.append(status);
    panel.append(label);
    field('beobachtung', 'Beobachtung', 'text', true);
    field('pruefen', 'Zu prüfen', 'text', true);
    for (const key of data.serie.modus === 'einseitig' ? ['vorn'] : ['vorn', 'hinten']) {
      const group = element('div', '', 'wide');
      group.append(element('p', (key === 'vorn' ? 'Vorderseite' : 'Rückseite') + ' · Originalpixel', 'muted'));
      const coords = element('div', '', 'coords');
      const current = coin[key];
      const values: unknown[] = Array.isArray(current) ? [...current] : [null, null, null, 0];
      ['Mitte X', 'Mitte Y', 'Breite', 'Winkel °'].forEach((name, i) => {
        const label = element('label', name);
        const input = element('input', '');
        input.type = 'number';
        input.step = 'any';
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

  function render(index = 0) {
    select.replaceChildren(...result.muenzen.map((coin, i) =>
      new Option((i + 1) + ' · Reihe ' + (coin.reihe ?? '–') + ', Fach ' + (coin.fach ?? '–') +
        ' · ' + (coin.typ ?? 'offen'), String(i))));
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
    result = candidate as DraftResult;
    render();
    changed();
    failure();
  }

  $('draftTitle').textContent = data.serie.album + ' · Blatt ' + data.serie.blatt;
  notice($('occupied'), data.vorhanden?.length ? 'Schon erfasst, bitte auslassen · ' +
    data.vorhanden.map(p => p.id + ' (Reihe ' + p.reihe + ', Fach ' + p.fach + ', ' + p.lage + ')').join(', ') : '');
  $('draftNote').value = data.notiz;
  $('draftNote').oninput = changed;
  $('draftPhotos').replaceChildren(...Array.from(strip.children, el => el.cloneNode(true)));
  $('advanced').open = false;
  $('compare').hidden = true;
  $('resultFile').value = '';
  failure();
  render();
  clean();
  select.onchange = showPiece;
  $('addPiece').onclick = () => {
    result.muenzen.push({});
    render(result.muenzen.length - 1);
    changed();
    find($('pieceFields'), 'input').focus();
  };
  raw.oninput = () => {
    rawChanged = true;
    $('pieceFields').inert = true;
    select.disabled = $('addPiece').disabled = true;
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
  const canClose = () => !fields.disabled && (!dirty || confirm('Ungespeicherte Eingaben verwerfen?'));
  dialog.oncancel = event => { if (!canClose()) event.preventDefault(); };
  $('closeDraft').onclick = () => { if (canClose()) dialog.close(); };
  $('draftForm').onsubmit = async event => {
    event.preventDefault();
    if (fields.disabled) return;
    const review = event.submitter === $('checkDraft');
    fields.disabled = true;
    failure();
    try {
      if (rawChanged) parse(raw.value);
      if (dirty || version === 0) {
        const body = JSON.stringify({serie:id, version, ergebnis:result, notiz:$('draftNote').value});
        const saved = await request<{version:number}>(path + '/entwurf', {
          method:'POST', headers:{...headers, 'Content-Type':'application/json'}, body
        });
        version = saved.version;
        render(select.selectedIndex);
        clean();
      }
      if (!review) return;
      const stats = await postAssignment(path + '/pruefen', JSON.stringify({serie:id, version}));
      pending = {path, body:JSON.stringify({serie:id, version, vorschau:stats.vorschau})};
      $('reviewCount').textContent = data.serie.album + ' · Blatt ' + data.serie.blatt + ' · ' +
        (stats.neu === undefined ? '' : stats.neu + ' neu, ' + stats.vorhanden?.length + ' vorhanden, insgesamt ') +
        stats.anzahl + ' Stück. Vor der Übernahme wird automatisch eine Sicherung erstellt.';
      $('places').replaceChildren(...stats.plaetze.map(p =>
        element('li', 'Reihe ' + p.reihe + ' · Fach ' + p.fach + ' · ' + p.anzahl + ' Stück')));
      notice($('importError'));
      fields.disabled = false;
      $('review').showModal();
    } catch (error) {
      failure(errorText(error));
      if (error instanceof RequestError && error.status === 409) {
        try {
          const latest = await request<Draft>(path + '/entwurf');
          if (latest.serie.status !== 'offen') return failure('Serie bereits übernommen.');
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
  dialog.showModal();
}
