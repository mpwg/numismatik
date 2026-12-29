// SPDX-License-Identifier: AGPL-3.0-or-later
import { node, button, span } from './dom.js';
import { year, type Coin, type Collection } from './export.js';

const zahlen = new Intl.NumberFormat('de-AT', {
  minimumFractionDigits: 4,
  maximumFractionDigits: 4,
});

export function eurobetrag(wert: number) {
  return '€\u00a0' + zahlen.format(wert);
}

export function vergleichBetrag(a: number, b: number) {
  const von = eurobetrag(a), bis = eurobetrag(b);
  return von === bis ? von : von + ' – ' + bis;
}

function preiszeilen(min: number, max: number) {
  const von = zahlen.format(min), bis = zahlen.format(max);
  function zeile(label: string, betrag: string) {
    const [ganz, nachkomma] = betrag.split(',');
    return span('preiszeile', span('grenze', label), span('waehrung', '€'),
      span('eurozahl', ganz), span('dezimal', ',' + nachkomma));
  }
  return von === bis ? [zeile('', von)] : [zeile('von', von), zeile('bis', bis)];
}

const arten = [
  ['OeNB', 'oenbMin', 'oenbMax'],
  ['Sammler', 'sammlerMin', 'sammlerMax'],
  ['Material', 'materialMin', 'materialMax'],
] as const;

export function summen(coins: Coin[]) {
  return arten.map(([,von,bis]) => {
    let n = 0, min = 0, max = 0;
    for (const c of coins) {
      const a = c[von], b = c[bis];
      if (a == null || b == null) continue;
      n++;
      min += a;
      max += b;
    }
    return { n, min, max };
  });
}

export function vergleich(daten: Collection, open: (id: string) => void) {
  const typ = (c: Coin) => [c.land, daten.ausgaben[c.typ].name, c.vergleichSerie || daten.ausgaben[c.typ].praegeserie].filter(Boolean).join(' · ');
  const einzel = (c: Coin) => [c.id, typ(c), year(c)].join(' · ');
  const gruppen = new Map<string, (c: Coin) => string>([
    ['Prägeserie', typ],
    ['Jahrgang je Serie', c => typ(c) + ' · ' + year(c)],
    ['Erfassungsserie', c => c.erstSerie || c.aufnahmen?.[0]?.serie || 'Ohne Aufnahme'],
    ['Einzelstück', einzel],
  ]);
  const gruppe = node('select', {'aria-label':'Gruppierung'}, [...gruppen.keys()].map(k => node('option', {}, k)));
  const suche = node('input', {type:'search', placeholder:'Nummer, Land, Jahr …', 'aria-label':'Werte filtern'});
  const feld = node('select', {'aria-label':'Abdeckung'}, ['Alle Stücke', ...arten.map(([name]) => 'Mit ' + name), 'Ohne Richtwerte'].map(k => node('option',{},k)));
  const sort = node('select', {'aria-label':'Sortierung'}, ['Name A–Z', 'Stückzahl', ...arten.map(([name]) => name + ' absteigend')].map(k => node('option',{},k)));
  const table = node('table', {});
  const status = node('p', {class:'stats-info', role:'status'});
  const rows = daten.muenzen.map(c => ({ c, text: [einzel(c),c.erstSerie,c.vergleichStand].join(' ').toLowerCase() }));
  function render() {
    const index = feld.selectedIndex - 1;
    const q = suche.value.trim().toLowerCase();
    const coins = rows.filter(({c,text}) => text.includes(q) && (index < 0 ||
      (index === arten.length ? arten.every(([,k]) => c[k] == null) : c[arten[index][1]] != null))).map(r => r.c);
    const groups = Map.groupBy(coins, gruppen.get(gruppe.value)!);
    const list = [...groups].map(([name,items]) => ({name,items,werte:summen(items)}));
    const s = sort.selectedIndex;
    list.sort((a,b) => (s === 0 ? 0 : s === 1 ? b.items.length - a.items.length :
      b.werte[s-2].max - a.werte[s-2].max) || a.name.localeCompare(b.name,'de',{numeric:true}));
    function row(name: string, items: Coin[], werte: ReturnType<typeof summen>, total = false) {
      const label = !total && items.length === 1 ? button('link',{},name) : null;
      if (label) label.onclick = () => open(items[0].id);
      return node('tr',{}, node('th',{scope:'row'}, label || name), node('td',{},String(items.length)),
        werte.map(w => node('td',{}, w.n ? preiszeilen(w.min, w.max) : '–',
          w.n > 0 && w.n < items.length && node('small',{}, w.n + ' von ' + items.length + ' Stück'))));
    }
    status.textContent = coins.length+' Münzen in '+list.length+' Zeilen · Teilbeträge zeigen die Anzahl bewerteter Stücke. Strich = kein Wert.';
    table.replaceChildren(node('thead',{},node('tr',{},[gruppe.value,'Stück',...arten.map(([n])=>n)].map(n=>node('th',{scope:'col'},n)))),
      node('tbody',{},row('Gesamt',coins,summen(coins),true),list.map(r=>row(r.name,r.items,r.werte))));
  }
  for (const input of [gruppe,feld,sort,suche]) input.oninput = render;
  render();
  return node('section',{class:'stats-group vergleich'},node('h2',{},'Preisvergleich'),
    node('div',{class:'vergleich-filter'},gruppe,suche,feld,sort), status,
    node('div',{class:'vergleich-scroll',tabindex:0,role:'region','aria-label':'Preisvergleich in Euro'},table));
}
