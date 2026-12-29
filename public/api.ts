// SPDX-License-Identifier: AGPL-3.0-or-later
import type { Album, Bereich, Coin, CoinType, Collection, Photo } from './export.js';
import type { Role } from './navigation.js';

export class RequestError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export type WriteMethod = 'POST' | 'PATCH' | 'DELETE';
type Data = Record<string, unknown>;

export const record = (value: unknown): value is Data =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
export const identifier = (value: unknown): value is string => typeof value === 'string' && value.length > 0;
export const identified = (value: unknown): value is Data & { id: string } =>
  record(value) && identifier(value.id);
export const versioned = (value: unknown): value is Data & { id: string; version: number } =>
  identified(value) && typeof value.version === 'number' && Number.isSafeInteger(value.version) && value.version > 0;

// Nie einen Schreibauftrag wiederholen oder mit seinem Inhalt einer Weiterleitung folgen.
export async function api<T extends object>(
  path: string,
  valid: (value: unknown) => value is T,
  method: 'GET' | WriteMethod = 'GET',
  body?: object,
): Promise<T> {
  const headers = new Headers();
  if (method !== 'GET') headers.set('X-Numismatik', '1');
  if (body && !(body instanceof FormData)) headers.set('Content-Type', 'application/json');
  let response: Response;
  try {
    response = await fetch('/api/v1' + path, {
      method,
      headers,
      cache: 'no-store',
      redirect: 'manual',
      body: body instanceof FormData ? body : JSON.stringify(body),
    });
  } catch {
    throw new RequestError('Das Archiv ist nicht erreichbar. Bitte die Verbindung prüfen.', 0);
  }
  const { status } = response;
  if (response.type === 'opaqueredirect' || response.redirected || status === 401)
    throw new RequestError('Sitzung abgelaufen. Bitte erneut anmelden.', 401);
  if (status === 403) throw new RequestError('Keine Berechtigung für diesen Vorgang.', status);
  const data: unknown = await response.json().catch(() => null);
  if (record(data) && identifier(data.error)) throw new RequestError(data.error, status);
  if (!response.ok) throw new RequestError('Anfrage fehlgeschlagen (' + status + ').', status);
  if (!record(data) || !valid(data)) throw new RequestError('Ungültige Antwort des Archivs.', status);
  return data;
}

export const session = () =>
  api('/sitzung', (v): v is { rolle: Role } =>
    record(v) && (v.rolle === 'lesen' || v.rolle === 'bearbeiten' || v.rolle === 'verwalten'),
  );

export const isAlbum = (v: unknown): v is Album =>
  versioned(v) && typeof v.name === 'string' && identifier(v.art);
export const isArea = (v: unknown): v is Bereich =>
  versioned(v) && identifier(v.album) && Number.isSafeInteger(v.blatt) && typeof v.name === 'string';

function places(v: Data) {
  return record(v.alben) && Object.values(v.alben).every(isAlbum)
    && record(v.bereiche) && Object.values(v.bereiche).every(isArea);
}

type Places = Pick<Collection, 'alben' | 'bereiche'> & { summen: { album: string | null; anzahl: number }[] };
export const readPlaces = () =>
  api('/aufbewahrung', (v): v is Places =>
    record(v) && places(v) && Array.isArray(v.summen) &&
    v.summen.every(s => record(s) && (s.album === null || identifier(s.album)) && Number.isSafeInteger(s.anzahl)),
  );

export function isPhoto(v: unknown): v is Photo {
  return identified(v) && typeof v.breite === 'number' && v.breite > 0 && typeof v.hoehe === 'number' &&
    v.hoehe > 0 && v.url === '/api/v1/fotos/' + v.id && v.vorschau === '/api/v1/vorschau/' + v.id;
}

export const region = (v: unknown): v is Coin['vorn'] =>
  Array.isArray(v) && v.length === 4 && v.every(Number.isFinite) && v[2] > 0;

function capture(v: Data, historical = false) {
  // Alte Bildlagen können ohne Drehwinkel oder nur als Bildverweis vorliegen.
  for (const coords of [v.vorn, v.hinten]) {
    if (Array.isArray(coords) && coords.length === 3) coords.push(0);
  }
  return identifier(v.fotoVorn) && ((historical && v.vorn == null) || region(v.vorn)) &&
    (v.fotoHinten === null ? v.hinten == null :
      identifier(v.fotoHinten) && ((historical && v.hinten == null) || region(v.hinten)));
}

export const isIssue = (v: unknown): v is CoinType =>
  record(v) && identifier(v.name) && (v.praegeserie == null || typeof v.praegeserie === 'string');

export function isCoin(v: unknown): v is Coin {
  return versioned(v) && identifier(v.typ) && typeof v.typSicher === 'boolean' &&
    (v.fotoAuftraege === undefined || (Array.isArray(v.fotoAuftraege) && v.fotoAuftraege.every(identifier))) &&
    (v.neueFotos === undefined || (Number.isSafeInteger(v.neueFotos) && Number(v.neueFotos) >= 0)) &&
    (v.jahr === null || Number.isSafeInteger(v.jahr)) && typeof v.jahrStatus === 'string' &&
    typeof v.land === 'string' && typeof v.ausgewaehlt === 'boolean' && capture(v) &&
    Array.isArray(v.aufnahmen) && v.aufnahmen.every(a => record(a) && identifier(a.serie) && capture(a, true));
}

function catalogResponse(v: unknown, compact: boolean): v is Collection {
  if (!record(v) || !places(v) || !record(v.fotos) || !Object.values(v.fotos).every(isPhoto) ||
      !record(v.ausgaben) || !Object.values(v.ausgaben).every(isIssue) || !Array.isArray(v.muenzen))
    return false;
  for (const coin of v.muenzen) {
    // Der kompakte Suchindex liefert die Historie erst beim Öffnen des Stücks.
    if (compact && record(coin)) coin.aufnahmen = [];
    if (!isCoin(coin) || !Object.hasOwn(v.ausgaben, coin.typ)) return false;
  }
  return true;
}

export function readCatalog(path: string) {
  const compact = path === '/katalog' || path.startsWith('/bereiche/') || path.startsWith('/aufbewahrung/');
  return api(path, (v): v is Collection => catalogResponse(v, compact));
}

export const pageSize = 32;
declare global {
  interface Window {
    archivStart?: Promise<[{ rolle: Role }, StartPage | null]>;
  }
}

export type StartPage = Collection & { gesamt: number };
export type StartImages = { bilder: Record<string, string>; versionen: Record<string, number> };

export function readStart(pageSize: number) {
  return api('/start', (v): v is StartPage =>
    record(v) && typeof v.gesamt === 'number' && Number.isSafeInteger(v.gesamt) &&
    catalogResponse(v, true) && v.muenzen.length === Math.min(pageSize, v.gesamt),
  );
}

export function readStartImages() {
  return api('/startbilder', (v): v is StartImages =>
    record(v) && record(v.bilder) && Object.values(v.bilder).every(identifier) &&
    record(v.versionen) && Object.values(v.versionen).every(Number.isSafeInteger),
  );
}
