/**
 * The one rounding of a position, shared by every feature that sends one to our server (the Flash
 * location sticker now, the Cruising spot search after it). A position is rounded here, in the
 * browser, before it is stored in any variable that can leave it: three decimals are about 100 m,
 * and the API refuses a finer one (400), so the server never receives a more precise position
 * than this rule allows. Pure, no DOM.
 */

/** How many decimals a position keeps (about 100 m). */
export const POSITION_DECIMALS = 3;

export type RoundedPosition = { lat: number; lon: number };

/** One coordinate at three decimals: plain arithmetic, so the result prints with no float noise. */
export function roundCoordinate3(value: number): number {
  const factor = 10 ** POSITION_DECIMALS;
  // `+ 0` turns -0 into 0, so a coordinate just west of the meridian never prints as "-0".
  return Math.round(value * factor) / factor + 0;
}

/**
 * A position as it may leave the browser, or null when it is not a position (not finite, or out of
 * range: the browser never gives that, but a stub or a bug might).
 */
export function roundPosition(lat: number, lon: number): RoundedPosition | null {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return { lat: roundCoordinate3(lat), lon: roundCoordinate3(lon) };
}
