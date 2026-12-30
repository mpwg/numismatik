// SPDX-License-Identifier: AGPL-3.0-or-later
// Der Dienst berechnet die Tabellen mit denselben Wertregeln wie die Weboberfläche.
// Die Bildverweise werden erst beim Schreiben der Datei durch JPEGs ersetzt.
import { bewertung, type Coin, type Collection } from './export.js';
import { arten, type Historie } from './fotodaten.js';
import { asOf, seriesInfo, seriesYears, seriesFor } from './werte.js';

type Zeile = Record<string, unknown>;

function bilder(stuecke: Coin[], fotos: Collection['fotos'], historie: Historie[]) {
  const extras = new Map(historie.map((h) => [h.id, h]));
  const zeilen = [];
  const bild = (foto: string, region?: Coin['vorn']) => ({ foto, region });
  for (const c of stuecke) {
    const eintrag = extras.get(c.id);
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
  return zeilen;
}

function blatt(name: string, zeilen: Zeile[]) {
  const spalten = Array.from(new Set(zeilen.flatMap((z) => Object.keys(z))));
  return { name, spalten, zeilen: zeilen.map((z) => spalten.map((k) => z[k])) };
}

export function tabellen(daten: Collection & { zusatzfotos: Historie[] }) {
  const stuecke = daten.muenzen;
  const muenzen: Zeile[] = [],
    werte: Zeile[] = [];
  for (const c of stuecke) {
    const t = daten.ausgaben[c.typ];
    const { info, preis, nominal } = bewertung(c, t);
    const serie = seriesInfo(t, c.typSicher);
    const gramm = seriesFor(t.katalog)?.grams;
    const album = c.album ? daten.alben[c.album] : undefined;
    muenzen.push({
      Nummer: c.id,
      Land: c.land,
      Nennwert: nominal.nennwert,
      Jahr: c.jahr,
      Jahrstatus: c.jahrStatus,
      Münztyp: t.name,
      'Typ sicher': c.typSicher ? 'ja' : 'nein',
      Prägeserie: t.praegeserie || serie.text,
      Prägezeitraum: t.katalog ? seriesYears(t.katalog) : null,
      Motiv: t.motiv,
      Material: t.material,
      Sollgewicht: t.masse || (gramm ? String(gramm).replace('.', ',') + ' g' : null),
      Durchmesser: t.durchmesser,
      Rand: t.rand,
      Prägestätte: c.praegestaette,
      Prägequalität: c.praegequalitaet,
      Erhaltung: c.erhaltung,
      Beobachtung: c.beobachtung,
      Einschätzung: c.einschaetzung,
      Prüfauftrag: c.pruefen,
      Begutachtung: c.ausgewaehlt ? 'ja' : 'nein',
      Frage: c.frage,
      Gegenansicht: c.paarung,
      Behälter: c.album ?? 'Lose',
      Name: album?.name,
      Art: album?.art,
      Bereich: c.bereich,
      Bereichsname: c.bereich ? daten.bereiche[c.bereich]?.name : null,
      Blatt: c.blatt,
      Reihe: c.reihe,
      Fach: c.fach,
      Lage: c.lage,
      Typkennung: c.typ,
      Typgrund: t.grund,
      'Nennwert laut Typ': t.wert,
      Numista: t.katalog,
      Typquelle: serie.links[0].url,
      Alternativquelle: serie.links[1]?.url,
      Erstaufnahme: c.erstSerie,
      'Offene Zusatzfotos': c.neueFotos,
      Fotoaufträge: c.fotoAuftraege?.join(', '),
      Version: c.version,
    });
    werte.push({
      Nummer: c.id,
      Münztyp: t.name,
      Jahr: c.jahr,
      'Von EUR': c.wertMin,
      'Bis EUR': c.wertMax,
      Wertquelle: c.wertQuelle,
      Wertstand: c.wertStand,
      'OeNB von EUR': c.oenbMin,
      'OeNB bis EUR': c.oenbMax,
      'Sammler von EUR': c.sammlerMin,
      'Sammler bis EUR': c.sammlerMax,
      'Material von EUR': c.materialMin,
      'Material bis EUR': c.materialMax,
      Vergleichsquelle: c.vergleichQuelle,
      Vergleichsstand: c.vergleichStand,
      Vergleichsserie: c.vergleichSerie,
      'Katalog ss EUR': preis,
      'Richtwerte laut Typ (Jahr / EUR)': Object.entries(t.vergleich ?? {})
        .map(([jahr, wert]) => jahr + ' / ' + wert)
        .join(' · '),
      Werthinweis: info?.hint,
      'Worauf achten': info?.detail,
      'OeNB je Stück': info?.bank,
      'Metallankauf (Beispiel oder Schwelle)': info?.metal,
      Metallquelle: info?.type.quote?.url,
      'Recherche vom': info && asOf,
    });
  }
  const aufnahmen = bilder(stuecke, daten.fotos, daten.zusatzfotos);
  return [blatt('Münzen', muenzen), blatt('Werte', werte), blatt('Aufnahmen', aufnahmen)];
}
