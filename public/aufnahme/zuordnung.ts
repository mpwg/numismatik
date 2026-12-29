// SPDX-License-Identifier: AGPL-3.0-or-later

export interface Location {
  album?: string | null;
  blatt?: number | null;
  bereich?: string | null;
  reihe?: number | null;
  fach?: number | null;
  lage?: string | null;
}

export interface PhotoSet {
  vorn: string;
  hinten: string | null;
  modus: 'umblättern' | 'wenden' | 'einseitig';
}

export function samePhotos(current: PhotoSet, candidate: unknown): candidate is PhotoSet {
  return !!candidate && typeof candidate === 'object' &&
    'vorn' in candidate && candidate.vorn === current.vorn &&
    'hinten' in candidate && candidate.hinten === current.hinten &&
    'modus' in candidate && candidate.modus === current.modus;
}

export function verifyPhotos(current: PhotoSet, candidate: unknown, supplement: boolean) {
  if (candidate === undefined && !supplement) return;
  if (!samePhotos(current, candidate)) {
    throw new Error('Der Fotosatz fehlt oder hat sich geändert. Aktuelle Vorlage laden und die Münzen neu zuordnen.');
  }
}

export function changeType(piece: Piece, type: string) {
  if (piece.typ !== type) piece.typSicher = false;
  if (type) piece.typ = type;
  else delete piece.typ;
}

export interface KnownCoin extends Location {
  id: string;
  version: number;
  typ: string;
  jahr: number | null;
  jahrStatus: string;
}

export interface Piece extends Record<string, unknown>, Pick<Location, 'reihe' | 'fach' | 'lage'> {
  bestand?: string | null;
  version?: number;
  ort?: Location | null;
}

export type Kind = 'offen' | 'neu' | 'bestand';

export function kindOf(piece: Piece): Kind {
  if (!Object.hasOwn(piece, 'bestand')) return 'neu';
  return piece.bestand ? 'bestand' : 'offen';
}

// Beim Wechsel zum Bestand keine Katalogkorrekturen oder fremde Zielorte übernehmen.
export function identify(piece: Piece, kind: Kind, coin?: KnownCoin): Piece {
  const { bestand, version, ort, ...source } = piece;
  if (kind === 'neu') return source;
  if (kind === 'offen' || !coin) return { ...source, bestand: null };
  const photos = Object.fromEntries(
    Object.entries(source).filter(([key]) => ['reihe', 'fach', 'lage', 'vorn', 'hinten'].includes(key))
  );
  return { ...photos, bestand: coin.id, version: coin.version };
}

export function positionText(place: Location) {
  return [
    place.reihe != null ? 'Reihe ' + place.reihe : '',
    place.fach != null ? 'Fach ' + place.fach : '',
    place.lage,
  ].filter(Boolean).join(' · ');
}

export function locationText(place: Location | null) {
  if (!place?.bereich && !place?.album) return 'Lose';
  return [place.album, place.blatt && 'Blatt ' + place.blatt,
    place.bereich && 'Bereich ' + place.bereich, positionText(place)].filter(Boolean).join(' · ');
}

export function coinText(coin: KnownCoin) {
  return [coin.id, coin.typ, coin.jahr == null ? 'Jahr offen' :
    coin.jahr + (coin.jahrStatus === 'abgelesen' ? '' : ' ?'), locationText(coin)].join(' · ');
}

export function pieceText(piece: Piece, index: number) {
  const type = kindOf(piece);
  const title = type === 'offen' ? 'Ungeklärt' : type === 'neu' ? 'Neu' : piece.bestand;
  return [index + 1, title, piece.typ, positionText(piece)].filter(Boolean).join(' · ');
}

export function legacyTarget(url: URL) {
  if (!['/aufnahme', '/aufnahme/', '/aufnahme/index.html'].includes(url.pathname)) return;
  return (url.hash === '#eingang' ? '/aufnahmen' : '/aufnahmen/neu') + url.search;
}

export function queuePage(url: URL, total: number) {
  const page = Number(url.searchParams.get('seite'));
  const last = Math.max(1, Math.ceil(total / 8));
  const current = Number.isSafeInteger(page) && page > 0 ? Math.min(last, page) : 1;
  function link(target: number) {
    const params = new URLSearchParams(url.search);
    if (target === 1) params.delete('seite');
    else params.set('seite', String(target));
    return url.pathname + (params.size ? '?' + params : '');
  }
  return {
    current, last, offset: (current - 1) * 8,
    previous: current > 1 ? link(current - 1) : null,
    next: current < last ? link(current + 1) : null,
  };
}
