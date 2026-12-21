import { COVERAGE_LIMIT_PERCENT, COVERED_ALPHA } from './limits';

/** How many pixels of RGBA bytes have an alpha the API counts as covered (128 or more). */
export function coveredPixels(rgba: ArrayLike<number>): number {
  let covered = 0;
  for (let at = 3; at < rgba.length; at += 4) {
    if ((rgba[at] as number) >= COVERED_ALPHA) covered += 1;
  }
  return covered;
}

export type Meter = {
  covered: number;
  total: number;
  /** The share of the website's limit that is used, 0 or more (1 is full). */
  used: number;
  /** `used` as a whole percent, for the screen. */
  percent: number;
  /** Full: at the limit or past it. Over: strictly past it. Exactly at the limit is allowed. */
  full: boolean;
  over: boolean;
};

/**
 * What the meter says for `covered` of `total` pixels. The comparison is in whole numbers, so a
 * Flash that covers exactly the limit is never taken for one that is over it.
 */
export function meterOf(covered: number, total: number): Meter {
  if (total <= 0) return { covered: 0, total: 0, used: 0, percent: 0, full: false, over: false };
  const over = covered * 100 > COVERAGE_LIMIT_PERCENT * total;
  const full = covered * 100 >= COVERAGE_LIMIT_PERCENT * total;
  const used = (covered * 100) / (COVERAGE_LIMIT_PERCENT * total);
  return { covered, total, used, percent: Math.round(used * 100), full, over };
}
