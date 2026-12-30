// SPDX-License-Identifier: AGPL-3.0-or-later
import pdfMake from 'pdfmake/build/pdfmake';
import fonts from 'pdfmake/build/vfs_fonts';
import type { Content } from 'pdfmake/interfaces';
import type { Haendlerliste } from './haendler.js';

pdfMake.addVirtualFileSystem(fonts);
pdfMake.setUrlAccessPolicy(() => false);

export function pdf(liste: Haendlerliste) {
  const content: Content[] = [];
  const farbe = '#732537';
  const anzahl = liste.anzahl + (liste.anzahl === 1 ? ' Münze' : ' Münzen');
  for (const g of liste.gruppen) {
    content.push({
      table: {
        headerRows: 1, keepWithHeaderRows: 1, widths: ['*'],
        body: [
          [{ text: g.land + ' · ' + g.material, style: 'abschnitt' }],
          ...g.zeilen.map(text => [{ text }]),
        ],
      },
      layout: 'noBorders',
      marginBottom: 8,
    });
  }
  liste.offen.forEach((c, i) => {
    const stack: Content[] = [];
    if (!i) stack.push({ text: 'Noch nicht eindeutig bestimmt', style: 'abschnitt' });
    stack.push({ text: c.beschreibung, bold: true });
    if (c.beobachtung.trim()) stack.push({ text: c.beobachtung.trim(), color: '#524c47', marginTop: 2 });
    content.push({ stack, unbreakable: true, marginBottom: 10 });
  });
  return pdfMake.createPdf({
    content,
    info: { title: 'Münzliste zur Ankaufanfrage' },
    pageSize: 'A4', pageMargins: [44, 80, 44, 52],
    defaultStyle: { fontSize: 11, lineHeight: 1.15, color: '#302b29' },
    styles: { abschnitt: { fontSize: 14, color: farbe, bold: true, margin: [0, 5, 0, 5] } },
    header: {
      margin: [44, 32, 44, 0],
      stack: [
        { columns: [
          { text: 'Münzliste zur Ankaufanfrage', fontSize: 19, bold: true },
          { text: anzahl, width: 'auto', marginTop: 6, color: farbe, bold: true },
        ] },
        { canvas: [{ type: 'line', x1: 0, x2: 507, y1: 8, y2: 8, lineWidth: 1, lineColor: farbe }] },
      ],
    },
    footer: (seite, gesamt) => ({
      text: seite + ' / ' + gesamt, alignment: 'right', fontSize: 9, color: '#665e56', margin: [44, 12],
    }),
  }).getBlob();
}
