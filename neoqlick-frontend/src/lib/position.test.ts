import { describe, expect, it } from 'vitest';
import { roundCoordinate3, roundPosition } from './position';

const decimals = (value: number) => {
  const text = String(value);
  return text.includes('.') ? text.length - text.indexOf('.') - 1 : 0;
};

describe('roundPosition', () => {
  it('rounds to three decimals, about 100 m', () => {
    expect(roundPosition(40.416775, -3.70379)).toEqual({ lat: 40.417, lon: -3.704 });
  });

  it.each([
    [0.1 + 0.2, 0.3],
    [51.5007292, 51.501],
    [-33.8567844, -33.857],
    [179.9996, 180],
    [-0.0004, 0],
    [90, 90],
  ])('%s becomes %s with no float noise and at most three decimals', (raw, expected) => {
    const rounded = roundCoordinate3(raw);
    expect(rounded).toBe(expected);
    expect(decimals(rounded)).toBeLessThanOrEqual(3);
  });

  it('never prints a negative zero', () => {
    expect(Object.is(roundCoordinate3(-0.0001), 0)).toBe(true);
    expect(JSON.stringify(roundPosition(-0.0001, -0.0002))).toBe('{"lat":0,"lon":0}');
  });

  it.each([
    [Number.NaN, 0],
    [0, Number.POSITIVE_INFINITY],
    [90.0001, 0],
    [0, -180.5],
  ])('is not a position: %s, %s', (lat, lon) => {
    expect(roundPosition(lat, lon)).toBeNull();
  });
});
