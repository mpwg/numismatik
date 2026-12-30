// SPDX-License-Identifier: AGPL-3.0-or-later
import type { OdsCellOptions } from '@office-open/ods';
import { ausschnitt } from './ausschnitt.js';
import { conflict, type Coin, type Collection } from './export.js';
import { arten, type Historie } from './stueckfotos.js';

type Status = (text: string) => void;
type Bild = { zelle: OdsCellOptions; region?: Coin['vorn'] };

function einbetten(canvas: HTMLCanvasElement, img: HTMLImageElement, bild: Bild, nr: number) {
  const { region } = bild;
  const faktor = Math.min(1, 1024 / Math.max(img.naturalWidth, img.naturalHeight));
  canvas.width = region
    ? Math.min(1024, Math.ceil(region[2]))
    : Math.max(1, Math.round(img.naturalWidth * faktor));
  canvas.height = region ? canvas.width : Math.max(1, Math.round(img.naturalHeight * faktor));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Bild konnte nicht erstellt werden.');
  ctx.fillStyle = 'white';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  if (region) ausschnitt(ctx, img, region);
  else ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  const data = canvas.toDataURL('image/jpeg', 0.9).split(',')[1];
  if (!data) throw new Error('Bild konnte nicht gespeichert werden.');
  // Die Bibliothek erwartet die Größe in EMU (9.525 pro CSS-Pixel).
  const emu = (132 * 9525) / Math.max(canvas.width, canvas.height);
  bild.zelle.graphics = [
    {
      type: 'image',
      href: 'Pictures/bild-' + nr + '.jpg',
      data,
      width: Math.round(canvas.width * emu),
      height: Math.round(canvas.height * emu),
    },
  ];
}

export async function bilder(
  stuecke: Coin[],
  fotos: Collection['fotos'],
  historie: Historie[],
  status: Status,
) {
  const extras = new Map(historie.map((h) => [h.id, h]));
  const quellen = new Map<string, Bild[]>();
  const zeilen = [];
  function bild(id: string, region?: Coin['vorn']) {
    const zelle: OdsCellOptions = {};
    const liste = quellen.get(id) ?? [];
    liste.push({ zelle, region });
    quellen.set(id, liste);
    return zelle;
  }
  for (const c of stuecke) {
    const eintrag = extras.get(c.id);
    if (eintrag && eintrag.version !== c.version) throw new Error(conflict);
    const weitere = eintrag?.fotos ?? [];
    const paar = weitere.find((f) => f.art === 'paar' && f.id === c.fotoVorn && f.bilder[1] === c.fotoHinten);
    const aufnahmen = c.aufnahmen.slice();
    const aktiv = aufnahmen.find((a) => a.fotoVorn === c.fotoVorn && a.fotoHinten === c.fotoHinten);
    if (!paar && !aktiv) aufnahmen.unshift({ ...c, serie: fotos[c.fotoVorn]?.serie ?? '' });
    for (const a of aufnahmen) {
      const haupt = a.fotoVorn === c.fotoVorn && a.fotoHinten === c.fotoHinten;
      const vorn = haupt ? c.vorn : a.vorn,
        hinten = haupt ? c.hinten : a.hinten;
      zeilen.push({
        Nummer: c.id,
        Art: haupt ? 'Hauptaufnahme' : 'Aufnahme',
        Vorderseite: vorn ? bild(a.fotoVorn, vorn) : 'Ausschnitt fehlt',
        Rückseite: a.fotoHinten ? (hinten ? bild(a.fotoHinten, hinten) : 'Ausschnitt fehlt') : null,
        Zusatzbild: null,
        Serie: a.serie,
        Behälter: a.album,
        Blatt: a.blatt,
        Reihe: a.reihe,
        Fach: a.fach,
        Lage: a.lage,
        'Foto vorn': a.fotoVorn,
        'Foto hinten': a.fotoHinten,
        'Ausschnitt vorn': vorn?.join(', '),
        'Ausschnitt hinten': hinten?.join(', '),
      });
    }
    for (const f of weitere) {
      const vorn = f.art === 'vorn' || f.art === 'paar' ? f.id : null;
      const hinten = f.art === 'hinten' ? f.id : f.bilder[1];
      zeilen.push({
        Nummer: c.id,
        Art: f === paar ? 'Hauptaufnahme · Bildpaar' : arten[f.art],
        Vorderseite: vorn ? bild(vorn) : null,
        Rückseite: hinten ? bild(hinten) : null,
        Zusatzbild: !vorn && !hinten ? bild(f.id) : null,
        'Foto vorn': vorn,
        'Foto hinten': hinten,
        'Ausschnitt vorn': f === paar ? c.vorn.join(', ') : null,
        'Ausschnitt hinten': f === paar ? c.hinten?.join(', ') : null,
        Zusatzfoto: f.id,
        Erstellt: f.erstellt,
        Offen: f.offen ? 'ja' : 'nein',
        Aufträge: f.auftraege.join(', '),
      });
    }
  }
  // Jede Quelle nur einmal laden, höchstens zwei große Albumblätter gleichzeitig dekodieren.
  const canvas = document.createElement('canvas');
  let nr = 0,
    fertig = 0;
  const jobs = quellen.entries();
  let abbruch = false;
  async function laden() {
    for (const [id, liste] of jobs) {
      if (abbruch) return;
      status('Fotos ' + fertig + ' / ' + quellen.size + ' …');
      const img = new Image();
      img.src = '/api/v1/fotos/' + encodeURIComponent(id);
      try {
        await img.decode();
      } catch {
        throw new Error('Foto ' + id + ' konnte nicht geladen werden. Bitte erneut versuchen.');
      }
      if (abbruch) return;
      for (const eintrag of liste) einbetten(canvas, img, eintrag, ++nr);
      fertig++;
    }
  }
  try {
    await Promise.all([laden(), laden()]);
  } finally {
    abbruch = true;
  }
  status('ODS wird erstellt …');
  return zeilen;
}
