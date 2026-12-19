/** How a Flash's place is read from its row and said to a viewer: never its coordinates. */

/** The columns of a Flash row the `place` of an answer is made from. */
export const PLACE_SELECT = {
  placeKey: true,
  placeName: true,
  placeKind: true,
  placeX: true,
  placeY: true,
  placeW: true,
  placeH: true,
  placeRot: true,
} as const;

interface PlaceRow {
  placeKey: string | null;
  placeName: string | null;
  placeKind: string | null;
  placeX: number | null;
  placeY: number | null;
  placeW: number | null;
  placeH: number | null;
  placeRot: number | null;
}

/** The place object of the viewer, a Destacado, the archive and the author's own look. */
export interface PlaceView {
  /** Null for a plain label: it has no page. */
  key: string | null;
  name: string;
  kind: string | null;
  x: number;
  y: number;
  w: number;
  h: number;
  rot: number;
}

export function placeView(row: PlaceRow): PlaceView | null {
  if (
    row.placeName === null ||
    row.placeX === null ||
    row.placeY === null ||
    row.placeW === null ||
    row.placeH === null ||
    row.placeRot === null
  ) {
    return null;
  }
  return {
    key: row.placeKey,
    name: row.placeName,
    kind: row.placeKind,
    x: row.placeX,
    y: row.placeY,
    w: row.placeW,
    h: row.placeH,
    rot: row.placeRot,
  };
}

/** The columns the account export reads: the place, never the box and never anybody's position. */
export const PLACE_EXPORT_SELECT = {
  placeKey: true,
  placeName: true,
  placeKind: true,
  placeLat: true,
  placeLon: true,
} as const;

/** A place as the export says it: a label's text in `label`, a place's own data in the rest. */
export function exportedPlace(row: {
  placeKey: string | null;
  placeName: string | null;
  placeKind: string | null;
  placeLat: number | null;
  placeLon: number | null;
}) {
  if (row.placeName === null) return null;
  const isLabel = row.placeKey === null;
  return {
    name: isLabel ? null : row.placeName,
    kind: row.placeKind,
    key: row.placeKey,
    lat: row.placeLat,
    lon: row.placeLon,
    label: isLabel ? row.placeName : null,
  };
}
