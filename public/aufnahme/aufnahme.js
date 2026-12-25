// SPDX-License-Identifier: AGPL-3.0-or-later
'use strict';

const $ = id => document.getElementById(id);
const form = $('aufnahme');
const slots = {};
const headers = {'X-Numismatik': '1'};
const hints = {
  'umblättern': 'Fotografiere zuerst die Vorderseite. Blättere dann wie in einem Buch um. Die Fächer liegen jetzt spiegelverkehrt.',
  'wenden': 'Drehe jede Münze einzeln um. Lass sie dabei an ihrem Platz und behalte die Blickrichtung bei.',
  'einseitig': 'Fotografiere das ganze Blatt oder die Einlage von oben. Die Rückseite bleibt offen.'
};
let series = [];
let containers = [];
let visible = 8;
let pending;

function element(tag, text, className) {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
}

function notice(target, text = '') {
  target.textContent = text;
  target.hidden = !text;
}

async function request(path, options) {
  let response;
  try {
    response = await fetch('/api/serien' + path, options);
  } catch {
    throw new Error('Das Archiv ist nicht erreichbar. Prüfe die Verbindung und versuche es erneut.');
  }
  const result = await response.json().catch(() => null);
  if (!response.ok || !result || result.error) {
    throw new Error(result?.error || 'Das Archiv konnte die Anfrage nicht verarbeiten. Bitte erneut versuchen.');
  }
  return result;
}

function photo(url, label, full = url) {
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

function addSlot(id, name, title, limit = 1) {
  const container = $(id);
  container.append($('slot').content.cloneNode(true));
  const input = container.querySelector('input');
  const pick = container.querySelector('.pick');
  const previews = container.querySelector('.previews');
  const slot = slots[name] = {files: [], urls: [], input, render};
  input.name = name;
  input.multiple = limit > 1;
  pick.onclick = () => input.click();
  input.onchange = () => {
    const files = Array.from(input.files);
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
    pick.querySelector('strong').textContent = title + (limit > 1 ? ' hinzufügen' : slot.files.length ? ' ändern' : '');
    pick.querySelector('span').textContent = limit > 1 ? 'optional · bis 4' : 'Kamera / Fotos';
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
}

function updateMode() {
  const single = $('modus').value === 'einseitig';
  $('hint').textContent = hints[$('modus').value];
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
  $('blatt').value = Math.min(99999, last + 1);
  if (!keepMode) $('modus').value = $('art').value === 'Album' ? 'umblättern' : 'wenden';
  updateMode();
  checkDuplicate();
}

function showSeries(s) {
  const path = '/' + encodeURIComponent(s.id);
  const card = element('article', '');
  const line = element('div', '', 'row');
  const open = s.status === 'offen';
  line.append(element('strong', s.album + ' · Blatt ' + s.blatt),
    element('span', open ? 'Offen' : 'Erfasst', open ? 'status open' : 'status'));
  const info = [s.name, s.modus, s.anzahl && s.anzahl + ' Stück'].filter(Boolean).join(' · ');
  card.append(line, element('p', info, 'muted'), element('p', 'Serie ' + s.id, 'muted'));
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
      if (!file.files.length) return;
      button.disabled = true;
      try {
        const body = await file.files[0].text();
        const id = JSON.parse(body)?.serie;
        if (id !== s.id) throw new Error('Die Ergebnisdatei gehört nicht zu dieser Serie.');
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
        notice($('loadStatus'), error instanceof SyntaxError ? 'Bitte wähle eine gültige JSON-Datei.' : error.message);
        $('loadStatus').scrollIntoView({block:'nearest'});
      } finally {
        file.value = '';
        button.disabled = false;
      }
    };
    actions.append(file, button);
  }
  const link = element('a', 'AVIF-Fotos laden (.tar.gz)', 'download');
  link.href = '/api/serien' + path + '/export';
  link.download = '';
  actions.append(link);
  card.append(strip, actions);
  return card;
}

function postAssignment(path, body) {
  return request(path, {method:'POST', headers:{...headers, 'Content-Type':'application/json'}, body});
}

$('cancel').onclick = () => $('review').close();
$('review').oncancel = event => { if ($('confirm').disabled) event.preventDefault(); };
$('confirm').onclick = async () => {
  $('cancel').disabled = $('confirm').disabled = true;
  try {
    const result = await postAssignment(pending.path + '/uebernehmen', pending.body);
    $('review').close();
    await load(null, result.anzahl + ' Stück in den Katalog übernommen.');
  } catch (error) {
    notice($('importError'), error.message);
  } finally {
    $('cancel').disabled = $('confirm').disabled = false;
  }
};

function renderList() {
  $('list').replaceChildren(...series.slice(0,visible).map(showSeries));
  $('more').hidden = series.length <= visible;
  $('counter').textContent = String(series.filter(s => s.status === 'offen').length);
}

async function load(preferred, message) {
  $('reload').disabled = true;
  try {
    const data = await request('');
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
    notice($('loadStatus'), [message, error.message].filter(Boolean).join(' '));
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
    return $('front').querySelector('button').focus();
  }
  if ($('modus').value !== 'einseitig' && !slots.hinten.files.length) {
    notice($('error'), 'Wähle ein Foto der Rückseite oder stelle auf „Nur die Vorderseite“ um.');
    return $('back').querySelector('button').focus();
  }
  const data = new FormData(form);
  for (const key of ['album','name','notiz']) {
    const value = data.get(key).trim();
    if (value) data.set(key, value);
    else data.delete(key);
  }
  // Das Zahlenfeld erlaubt auch Exponenten. Die API erwartet ganze Dezimalzahlen.
  for (const key of ['blatt','anzahl']) {
    const field = form.elements.namedItem(key);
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
    const {serie} = await request('', {method:'POST', headers, body:data});
    for (const slot of Object.values(slots)) {
      slot.files = [];
      slot.render();
    }
    form.elements.anzahl.value = form.elements.notiz.value = '';
    $('blatt').value = Math.min(99999, Number(serie.blatt) + 1);
    notice($('saved'), serie.album + ' · Blatt ' + serie.blatt + ' liegt im Eingang. Du kannst jetzt das nächste Blatt aufnehmen.');
    $('saved').scrollIntoView({block:'center'});
    await load(serie.album);
  } catch (error) {
    notice($('error'), error.message);
  } finally {
    $('fields').disabled = false;
    $('submit').textContent = 'Serie speichern';
  }
};

addSlot('front', 'vorn', 'Vorderseite');
addSlot('back', 'hinten', 'Rückseite');
addSlot('details', 'detail', 'Detailfoto', 4);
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
