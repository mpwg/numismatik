// SPDX-License-Identifier: AGPL-3.0-or-later
import { mountNavigation, type Role } from './navigation.js';
import { node, span, type Content } from './dom.js';
import {
  standort,
  titel,
  seat,
  type Collection,
  type Coin,
  type Album,
  type Bereich,
  type Photo,
} from './export.js';

const content = document.querySelector<HTMLElement>('#content')!;
const base = '/api/v1';
const page = new URL(location.href);
const [, section, key] = page.pathname.split('/');
const id = key && decodeKey(key);
function decodeKey(value: string) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
const link = (href: string, label: string) => node('a', { href }, label);
const tile = (href: string, label: string, description: string) =>
  node('a', { class: 'tile', href }, node('strong', {}, label), node('small', {}, description));
const row = (...items: Content[]) => node('div', { class: 'fields' }, ...items);
const label = (name: string, element: HTMLElement) => node('label', {}, name, element);
const input = (value = '', required = true) => node('input', { value, required, maxlength: 120 });
const number = (value?: number | null, min = 1, max = 99999) =>
  node('input', { type: 'number', inputmode: 'numeric', min, max, required: value != null, value });
const select = (options: [string, string][], value?: string) => {
  const box = node('select', { required: true });
  for (const [v, t] of options) box.add(new Option(t, v, false, v === value));
  return box;
};
const group = (name: string, ...items: Content[]) => node('details', {}, node('summary', {}, name), ...items);
function heading(text: string, ...trail: HTMLElement[]) {
  document.title = text + ' · Münzarchiv';
  document.querySelector('#heading')!.textContent = text;
  const parents = document.querySelector<HTMLElement>('#trail')!;
  parents.hidden = !trail.length;
  parents.replaceChildren(...trail.flatMap((link, index) => (index ? [' / ', link] : [link])));
}
function message(error: unknown) {
  return error instanceof Error ? error.message : 'Bitte erneut versuchen.';
}

async function api<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const multipart = body instanceof FormData;
  const r = await fetch(base + path, {
    method,
    headers:
      body === undefined
        ? {}
        : { 'X-Numismatik': '1', ...(!multipart && { 'Content-Type': 'application/json' }) },
    body: multipart ? body : JSON.stringify(body),
    cache: 'no-store',
  });
  if (r.redirected || r.status === 401) throw new Error('Sitzung abgelaufen. Bitte erneut anmelden.');
  if (r.status === 403) throw new Error('Keine Berechtigung für diesen Vorgang.');
  const result = await r.json().catch(() => null);
  if (!r.ok || result === null)
    throw new Error(result?.error || 'Anfrage fehlgeschlagen (' + r.status + ').');
  return result;
}

// Rückmeldungen bleiben beim auslösenden Formular. Jede Änderung verwirft
// eine bestehende Freigabe, auch wenn sie später zurückgenommen wird.
function action(
  title: string,
  children: Content[],
  submit: (approval?: string) => Promise<{ text: string; token?: string } | void>,
) {
  const button = node('button', { type: 'submit', class: 'solid' }, title);
  const output = node('div', { role: 'status', tabindex: -1 });
  const fields = node('div', {}, ...children);
  const form = node('form', {}, fields, output, button);
  let approval: string | undefined;
  const reset = () => {
    approval = undefined;
    button.textContent = title;
    output.replaceChildren();
  };
  form.oninput = reset;
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (button.disabled) return;
    button.disabled = true;
    fields.inert = true;
    output.setAttribute('role', 'status');
    output.textContent = 'Wird geprüft …';
    try {
      const answer = await submit(approval);
      reset();
      if (answer) {
        approval = answer.token;
        output.textContent = answer.text;
        if (approval) button.textContent = 'Bestätigen und übernehmen';
      }
    } catch (error) {
      reset();
      output.setAttribute('role', 'alert');
      output.textContent = message(error);
    } finally {
      button.disabled = false;
      fields.inert = false;
      output.focus();
    }
  };
  return form;
}

function boxForm(box?: Album) {
  const name = input(box?.name);
  const code = input();
  code.maxLength = 40;
  code.pattern = '[A-Za-z0-9][A-Za-z0-9_\\-]{0,39}';
  const kind = select(
    ['Album', 'Dose', 'Kiste', 'Schachtel', 'Tablett', 'Etui', 'Sonstiges'].map((k) => [k, k]),
  );
  return action(
    box ? 'Namen speichern' : 'Behälter anlegen',
    [row(!box && label('Kennung', code), !box && label('Art', kind), label('Name', name))],
    async () => {
      const result = await api<Album>(
        '/aufbewahrung' + (box ? '/' + box.id : ''),
        box ? 'PATCH' : 'POST',
        box
          ? { name: name.value, version: box.version }
          : { id: code.value, art: kind.value, name: name.value },
      );
      location.assign('/aufbewahrung/' + result.id);
    },
  );
}

function coverPanel(data: Collection, box: Album, edit: boolean) {
  const photos = Object.values(data.fotos).filter(
    (p) => p.album === box.id && (p.seite === 'detail' || p.seite === 'einband'),
  );
  const current = photos.find((p) => p.id === box.einband);
  if (current)
    content.append(
      node(
        'a',
        { class: 'cover', href: '/fotos/' + current.id },
        node('img', { src: current.vorschau, alt: 'Einband von ' + box.name }),
      ),
    );
  if (!edit || !photos.length) return;
  const options = node('div', { class: 'cover-options' });
  for (const [index, p] of [null, ...photos].entries()) {
    const value = p?.id ?? '';
    const id = 'cover-' + index;
    const title = p
      ? p.seite === 'einband'
        ? 'Ursprünglicher Einband'
        : (p.blatt ? 'Blatt ' + p.blatt + ' · ' : '') + 'Detail ' + index
      : 'Kein Einband';
    options.append(
      node(
        'label',
        { for: id },
        node('input', { id, type: 'radio', name: 'einband', value, checked: value === (box.einband ?? '') }),
        title,
        p && node('img', { src: p.vorschau, alt: '', loading: 'lazy' }),
      ),
    );
  }
  const form = action(
    'Einband speichern',
    [node('fieldset', {}, node('legend', {}, 'Einband auswählen'), options)],
    async () => {
      const selected = options.querySelector<HTMLInputElement>('input:checked')!;
      await api<Album>('/aufbewahrung/' + box.id, 'PATCH', {
        version: box.version,
        einband: selected.value || null,
      });
      location.reload();
    },
  );
  form.setAttribute('aria-label', 'Einband auswählen');
  content.append(group(current ? 'Einband ändern' : 'Einband auswählen', form));
}

function areaForm(data: Collection, box: Album, area?: Bereich) {
  const boxes = select(
    Object.values(data.alben).map((b) => [b.id, b.name + ' · ' + b.id]),
    box.id,
  );
  const place = number(area?.blatt ?? 1);
  const name = input(area?.name);
  return action(
    area ? 'Bereich speichern' : 'Bereich anlegen',
    [
      row(label('Behälter', boxes), label('Nummer', place), label('Bezeichnung', name)),
      area && node('p', {}, 'Beim Wechsel des Behälters ziehen alle belegten Plätze mit.'),
    ],
    async () => {
      const result = await api<Bereich>('/bereiche' + (area ? '/' + area.id : ''), area ? 'PATCH' : 'POST', {
        album: boxes.value,
        blatt: place.valueAsNumber,
        name: name.value,
        version: area?.version,
      });
      location.assign('/bereiche/' + result.id);
    },
  );
}

function move(data: Collection, coin: Coin) {
  if (!Object.values(data.alben).length) content.append(group('Ersten Behälter anlegen', boxForm()));
  const destination = select(
    [
      ['lose', 'Lose'],
      ...Object.values(data.alben).flatMap<[string, string]>((b) => [
        ['album:' + b.id, b.name + ' · direkt im Behälter'],
        ...Object.values(data.bereiche)
          .filter((a) => a.album === b.id)
          .map<[string, string]>((a) => ['bereich:' + a.id, b.name + ' · ' + a.blatt + ' · ' + a.name]),
      ]),
    ],
    coin.bereich ? 'bereich:' + coin.bereich : coin.album ? 'album:' + coin.album : 'lose',
  );
  const line = number(),
    pocket = number(),
    pos = input('', false);
  const fields = row(
    label('Reihe (optional)', line),
    label('Fach (optional)', pocket),
    label('Lage im Fach (optional)', pos),
  );
  const refresh = () => {
    fields.hidden = destination.value === 'lose';
    line.required = !!(pocket.value || pos.value) && !fields.hidden;
    pocket.required = !!(line.value || pos.value) && !fields.hidden;
  };
  destination.onchange = () => {
    line.value = pocket.value = pos.value = '';
    refresh();
  };
  fields.oninput = refresh;
  refresh();
  content.append(
    node('p', {}, 'Aktuell in der Sammlung · ', standort(coin)),
    action('Umlagern', [label('Neuer Aufbewahrungsort', destination), fields], async () => {
      const [kind, key] = destination.value.split(':');
      const ort =
        kind === 'lose'
          ? null
          : {
              [kind]: key,
              ...(line.value && {
                reihe: line.valueAsNumber,
                fach: pocket.valueAsNumber,
                lage: pos.value.trim() || 'einzeln',
              }),
            };
      await api('/muenzen/' + coin.id + '/ort', 'POST', { version: coin.version, ort });
      location.assign('/muenzen/' + coin.id);
    }),
  );
}

function coinList(coins: Coin[], data: Collection, edit: boolean) {
  const rows = node('div', {});
  for (const c of coins.sort(seat)) {
    rows.append(
      node(
        'div',
        { class: 'record' },
        link('/muenzen/' + c.id, c.id + ' · ' + titel(c, data.ausgaben[c.typ])),
        node('small', {}, standort(c)),
        edit && link('/aufbewahrung?muenze=' + c.id, 'Umlagern'),
      ),
    );
  }
  content.append(node('h2', {}, 'Aktuelle Belegung · ' + coins.length), rows);
  if (!coins.length) content.append(node('p', {}, 'Hier liegen gerade keine Münzen.'));
}

type Changes = { vorschau?: string; plaetze: { id: string; von: number; fach: number }[] };
function rearrange(coins: Coin[], place: { album: string } | { bereich: string }, line: number) {
  const issues = node('textarea', { rows: 3, placeholder: '{"MUSTER":{"name":"Musterstück"}}' });
  const readObject = (area: HTMLTextAreaElement): Record<string, unknown> => {
    try {
      const value: unknown = JSON.parse(area.value.trim() || '{}');
      if (value && typeof value === 'object' && !Array.isArray(value))
        return value as Record<string, unknown>;
    } catch {
      /* unten das betroffene Feld benennen */
    }
    throw new Error('Bitte ein JSON-Objekt angeben · ' + area.labels?.[0]?.textContent);
  };
  const fields = coins.map((coin) => {
    const target = select(
      coins.map((c) => [String(c.fach), 'Fach ' + c.fach]),
      String(coin.fach),
    );
    const front = node('input', { type: 'file', accept: 'image/*,.heic,.avif' });
    const back = front.cloneNode() as HTMLInputElement;
    const rects = [front, back].map(() => {
      const x = number(null, 0, 99999),
        y = number(null, 0, 99999),
        d = number(),
        angle = number(0, -360, 360);
      return {
        elements: row(
          label('Mitte X', x),
          label('Mitte Y', y),
          label('Durchmesser', d),
          label('Winkel', angle),
        ),
        values: () => [x.valueAsNumber, y.valueAsNumber, d.valueAsNumber, angle.valueAsNumber],
      };
    });
    const corrections = node('textarea', { rows: 3, placeholder: '{"jahr":1960,"jahrStatus":"abgelesen"}' });
    const details = group(
      'Neue Nahaufnahmen',
      ...[front, back].flatMap((file, i) => [
        label(i === 0 ? 'Vorderseite' : 'Rückseite', file),
        rects[i].elements,
      ]),
      label('Korrekturen mit diesem Bildpaar (optional, JSON für ' + coin.id + ')', corrections),
    );
    return {
      coin,
      target,
      front,
      back,
      rects,
      corrections,
      element: node(
        'fieldset',
        {},
        node('legend', {}, coin.id + ' · Fach ' + coin.fach),
        label('Zielfach', target),
        details,
      ),
    };
  });
  return action(
    'Änderungen prüfen',
    [
      node(
        'p',
        {},
        'Tausche die belegten Fächer dieser Reihe. Für neue Bildpaare gib jeweils Mittelpunkt und Durchmesser in Pixeln an. Die bisherigen Fotos bleiben erhalten.',
      ),
      fields.map((f) => f.element),
      group('Neue Münztypen für die Nahaufnahmen', label('Ausgaben nach Kennung (optional, JSON)', issues)),
    ],
    async (approval) => {
      const form = new FormData();
      const plaetze = [];
      for (const { coin, target, front, back, rects, corrections } of fields) {
        const a = front.files?.[0],
          b = back.files?.[0],
          fach = Number(target.value);
        if (!a && corrections.value.trim())
          throw new Error('Korrekturen ohne Bildpaar bitte direkt bei der Münze vornehmen.');
        if (!a && !b && fach === coin.fach) continue;
        if (!!a !== !!b) throw new Error('Bitte beide Seiten hochladen.');
        const item = { id: coin.id, version: coin.version, fach };
        if (a && b) {
          const [vorn, hinten] = rects.map((r) => r.values());
          if (![...vorn, ...hinten].every(Number.isFinite))
            throw new Error('Bildausschnitte vollständig angeben.');
          form.append('vorn', a);
          form.append('hinten', b);
          plaetze.push({ ...item, vorn, hinten, felder: readObject(corrections) });
        } else plaetze.push(item);
      }
      if (!plaetze.length) throw new Error('Wähle neue Zielfächer oder neue Bildpaare.');
      if (form.has('vorn') && form.getAll('vorn').length !== plaetze.length)
        throw new Error('Beim Tausch mit Nahaufnahmen braucht jedes beteiligte Stück ein Bildpaar.');
      form.append(
        'auftrag',
        JSON.stringify({ ...place, reihe: line, plaetze, ausgaben: readObject(issues), vorschau: approval }),
      );
      const result = await api<Changes>('/umsortieren', 'POST', form);
      if (approval) {
        location.reload();
        return;
      }
      return {
        token: result.vorschau,
        text:
          result.plaetze.map((p) => p.id + ' · Fach ' + p.von + ' → ' + p.fach).join(' / ') +
          ' · Vor der Übernahme wird eine Sicherung erstellt.',
      };
    },
  );
}

function storage(data: Collection, edit: boolean) {
  const overview = link('/aufbewahrung', 'Aufbewahrung');
  const current = page.searchParams.get('muenze');
  if (current && !id) {
    const c = data.muenzen.find((c) => c.id === current);
    if (!c) throw new Error('Das Exemplar wurde nicht gefunden.');
    if (!edit) throw new Error('Zum Umlagern benötigst du die Rolle Bearbeiten.');
    heading('Münze umlagern', overview, link('/muenzen/' + c.id, c.id));
    move(data, c);
    return;
  }
  const areas = Object.values(data.bereiche);
  if (!id) {
    heading('Aufbewahrung');
    const boxes = Object.values(data.alben);
    const total = (id: string | null) => data.muenzen.filter((c) => c.album === id).length;
    const count = (n: number) => (n === 1 ? '1 Münze' : n + ' Münzen');
    content.append(
      node(
        'div',
        { class: 'tiles' },
        boxes.map((b) =>
          tile('/aufbewahrung/' + b.id, b.name, b.art + ' · ' + b.id + ' · ' + count(total(b.id))),
        ),
        tile('/muenzen?aufbewahrung=lose', 'Lose Münzen', count(total(null))),
      ),
    );
    if (edit) content.append(group('Behälter anlegen', boxForm()));
    return;
  }
  const area = section === 'bereiche' ? areas.find((a) => a.id === id) : undefined;
  const box = Object.values(data.alben).find((b) => b.id === (area?.album ?? id));
  if (!box || (section === 'bereiche' && !area)) throw new Error('Diesen Aufbewahrungsort gibt es nicht.');
  const parent = link('/aufbewahrung/' + box.id, box.name);
  if (area) {
    heading(area.name, overview, parent);
    content.append(span('position', 'Position ' + area.blatt));
    if (edit) content.append(group('Bereich bearbeiten oder verschieben', areaForm(data, box, area)));
  } else {
    heading(box.name, overview);
    content.append(span('position', box.art + ' · ' + box.id));
    coverPanel(data, box, edit);
    if (edit) content.append(group('Behälter umbenennen', boxForm(box)));
    const children = areas.filter((a) => a.album === box.id).sort((a, b) => a.blatt - b.blatt);
    if (children.length)
      content.append(
        node('h2', {}, 'Blätter und Einlagen'),
        node(
          'div',
          { class: 'tiles' },
          children.map((a) =>
            tile(
              '/bereiche/' + a.id,
              a.name,
              'Position ' +
                a.blatt +
                ' · ' +
                data.muenzen.filter((c) => c.bereich === a.id).length +
                ' Stück',
            ),
          ),
        ),
      );
    if (edit) content.append(group('Blatt oder Einlage anlegen', areaForm(data, box)));
    content.append(
      node(
        'p',
        {},
        link(
          '/muenzen?aufbewahrung=' + (box.id === 'lose' ? ':lose' : box.id),
          'Alle Stücke einschließlich der Bereiche anzeigen',
        ),
      ),
    );
  }
  const coins = data.muenzen.filter((c) => c.album === box.id && (area ? c.bereich === area.id : !c.bereich));
  coinList(coins, data, edit);
  if (edit) {
    const rows = Map.groupBy(
      coins.filter((c) => c.lage === 'einzeln' && c.reihe != null),
      (c) => c.reihe!,
    );
    for (const [line, items] of rows) {
      const panel = group('Reihe ' + line + ' · Fächer tauschen oder Fotos ersetzen');
      panel.ontoggle = () => {
        if (panel.open && !panel.querySelector('form'))
          panel.append(rearrange(items, area ? { bereich: area.id } : { album: box.id }, line));
      };
      content.append(panel);
    }
  }
}

function photo(data: Collection, p: Photo) {
  heading(
    'Foto · ' + { vorn: 'Vorderseite', hinten: 'Rückseite', detail: 'Detail', einband: 'Einband' }[p.seite],
    link('/fotos', 'Fotos'),
  );
  const detail = node(
    'div',
    { class: 'picture' },
    node('img', { src: p.url, alt: 'Archivfoto · ' + p.seite, width: p.breite, height: p.hoehe }),
    link(p.url, 'Foto in voller Größe öffnen'),
    p.serie && link('/aufnahmen/' + p.serie, 'Zur Aufnahmeserie'),
  );
  const x = number(0, 0, p.breite - 1),
    y = number(0, 0, p.hoehe - 1);
  const w = number(Math.min(p.breite, 600), 1, Math.min(p.breite, 1800)),
    h = number(Math.min(p.hoehe, 600), 1, Math.min(p.hoehe, 1800));
  const result = node('div', {});
  const form = action(
    'Ausschnitt zeigen',
    [row(label('Links (px)', x), label('Oben (px)', y), label('Breite (px)', w), label('Höhe (px)', h))],
    async () => {
      if (x.valueAsNumber + w.valueAsNumber > p.breite || y.valueAsNumber + h.valueAsNumber > p.hoehe)
        throw new Error('Der Ausschnitt liegt außerhalb des Bildes.');
      const src =
        p.url +
        '/ausschnitt?' +
        new URLSearchParams({ x: x.value, y: y.value, breite: w.value, hoehe: h.value });
      const img = node('img', { src, alt: 'Gewählter Bildausschnitt' });
      await img.decode();
      result.replaceChildren(
        img,
        node('a', { href: src, download: 'ausschnitt.jpg' }, 'Ausschnitt herunterladen'),
      );
    },
  );
  content.append(
    detail,
    group('Bildausschnitt wählen · ' + p.breite + ' × ' + p.hoehe + ' Pixel', form, result),
    node('h2', {}, 'Auf diesem Foto'),
  );
  for (const c of data.muenzen) {
    for (const capture of c.aufnahmen.filter((a) => a.fotoVorn === p.id || a.fotoHinten === p.id)) {
      content.append(
        node(
          'div',
          { class: 'record' },
          link('/muenzen/' + c.id, c.id + ' · ' + titel(c, data.ausgaben[c.typ])),
          node('small', {}, 'Bei Aufnahme · ' + standort(capture)),
          node('small', {}, 'Heute · ' + standort(c)),
        ),
      );
    }
  }
}

async function administration() {
  const trail = link('/verwaltung', 'Verwaltung');
  if (!id) {
    heading('Verwaltung');
    content.append(
      node(
        'div',
        { class: 'tiles' },
        tile('/verwaltung/sicherungen', 'Sicherung erstellen', 'Geprüfte Kopie im privaten Datenordner'),
        tile('/verwaltung/integritaet', 'Integrität prüfen', 'Bestandszahlen, Datenbank und Verweise'),
        tile('/verwaltung/erstimport', 'Erstimport', 'Früheres Albumformat in ein leeres Archiv übernehmen'),
      ),
    );
  } else if (id === 'integritaet') {
    heading('Integrität prüfen', trail);
    const r = await api<{
      integritaet: string;
      verweise: number;
      muenzen: number;
      bilder: number;
      offen: number;
    }>('/verwaltung/integritaet');
    content.append(
      node(
        'dl',
        {},
        Object.entries({
          Datenbank: r.integritaet,
          'Fehlerhafte Verweise': r.verweise,
          Münzen: r.muenzen,
          Bilder: r.bilder,
          'Offene Serien': r.offen,
        }).flatMap(([k, v]) => [node('dt', {}, k), node('dd', {}, String(v))]),
      ),
    );
  } else if (id === 'sicherungen') {
    heading('Sicherung erstellen', trail);
    content.append(
      action(
        'Jetzt sichern',
        [
          node(
            'p',
            {},
            'Das Archiv erstellt eine neue Kopie im privaten Datenordner und prüft die Integrität der Kopie.',
          ),
        ],
        async () => {
          const answer = await api<{ sicherung: string }>('/verwaltung/sicherungen', 'POST', {});
          return { text: 'Sicherung geprüft und gespeichert · ' + answer.sicherung };
        },
      ),
    );
  } else if (id === 'erstimport') {
    heading('Erstimport', trail);
    const file = node('input', { type: 'file', required: true, accept: '.json' });
    const photos = node('input', {
      type: 'file',
      multiple: true,
      required: true,
      accept: 'image/*,.heic,.avif',
    });
    content.append(
      node(
        'p',
        {},
        'Nur für ein leeres Archiv. Wähle den JSON-Index des bisherigen Albums und die darin genannten Fotos zusammen aus. Höchstens 120 MiB pro Import.',
      ),
      action(
        'Import prüfen',
        [row(label('Albumindex', file), label('Alle zugehörigen Fotos', photos))],
        async (approval) => {
          const body = new FormData();
          body.append('index', file.files![0]);
          for (const f of photos.files!) body.append('fotos', f);
          if (approval) body.append('vorschau', approval);
          const answer = await api<{ vorschau?: string; ergebnis: { anzahl: number } }>(
            '/verwaltung/erstimport',
            'POST',
            body,
          );
          return {
            token: answer.vorschau,
            text:
              answer.ergebnis.anzahl +
              ' Stück ' +
              (approval ? 'übernommen.' : 'geprüft. Vor der Übernahme wird automatisch gesichert.'),
          };
        },
      ),
    );
  }
}
async function start() {
  const { rolle } = await api<{ rolle: Role }>('/sitzung');
  const edit = rolle !== 'lesen';
  mountNavigation(rolle);
  if (section === 'verwaltung') await administration();
  else {
    const data = await api<Collection>('/bestand');
    if (section === 'fotos') {
      let p = Object.values(data.fotos).find((f) => f.id === id);
      if (!p) {
        const { serien } = await api<{ serien: { fotos: Photo[] }[] }>('/aufnahmen');
        p = serien.flatMap((s) => s.fotos).find((f) => f.id === id);
      }
      if (!p) throw new Error('Dieses Foto gibt es nicht.');
      photo(data, p);
    } else storage(data, edit);
  }
  if (!id && section === 'aufbewahrung')
    content.append(
      node(
        'p',
        {},
        node(
          'a',
          { href: base + '/bestand', download: 'bestand.json' },
          'Bestandsindex als JSON herunterladen',
        ),
      ),
    );
}
start().catch((e) => {
  heading('Ansicht nicht verfügbar');
  content.replaceChildren(node('p', { role: 'alert' }, message(e)), link('/muenzen', 'Zum Bestand'));
});
