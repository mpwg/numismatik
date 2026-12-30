// SPDX-License-Identifier: AGPL-3.0-or-later
export const arten = {
  detail: 'Detail', vorn: 'Vorderseite', hinten: 'Rückseite', rand: 'Rand', paar: 'Bildpaar',
};
export type Art = keyof typeof arten;
export interface Zusatzfoto {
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
