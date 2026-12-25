// SPDX-License-Identifier: AGPL-3.0-or-later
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
  name: string;
  blatt: number;
  modus: Mode;
  status: 'offen' | 'erfasst';
  anzahl: number | null;
  notiz: string;
  fotos: {seite: Side; url: string; vorschau?: string}[];
}

interface Assignment {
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
  const warning = exists ? 'Für dieses Blatt gibt es bereits eine Serie. Wähle eine andere Blattnummer.' : '';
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
  if (open) {
    const file = element('input', '');
    file.type = 'file';
    file.hidden = true;
    file.accept = '.json,application/json';
    const button = element('button', 'Ergebnis einlesen', 'link');
    button.onclick = () => file.click();
    file.onchange = async () => {
      if (!file.files?.length) return;
      button.disabled = true;
      try {
        const body = await file.files[0].text();
        const data: unknown = JSON.parse(body);
        if (!data || typeof data !== 'object' || !('serie' in data) || data.serie !== s.id) {
          throw new Error('Die Ergebnisdatei gehört nicht zu dieser Serie.');
        }
        const result = await postAssignment(path + '/pruefen', body);
        pending = {path, body};
        const count = result.anzahl + ' Stück in ' + result.plaetze.length + (result.plaetze.length === 1 ? ' Fach' : ' Fächern');
        $('reviewCount').textContent = s.album + ' · Blatt ' + s.blatt + ' · ' + count;
        $('places').replaceChildren(...result.plaetze.map(p =>
          element('li', 'Reihe ' + p.reihe + ' · Fach ' + p.fach + ' · ' + p.anzahl + ' Stück')));
        notice($('importError'));
        button.disabled = false;
        button.focus({preventScroll:true});
        $('review').showModal();
      } catch (error) {
        notice($('loadStatus'), error instanceof SyntaxError ? 'Bitte wähle eine gültige JSON-Datei.' : errorText(error));
        $('loadStatus').scrollIntoView({block:'nearest'});
      } finally {
        file.value = '';
        button.disabled = false;
      }
    };
    actions.append(file, button);
    card.append(countEditor(s, path, info, button));
  }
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
    await load(null, result.anzahl + ' Stück in den Katalog übernommen.');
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
