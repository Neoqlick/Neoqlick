import { describe, expect, it } from 'vitest';
import { groupPlaces } from './cruising.rules.js';
import {
  DESCRIPTION_LENGTH_SQL,
  MIN_SPOT_DESCRIPTION,
  SPOT_INDEXABLE_SQL,
  isSpotIndexable,
} from './cruising-indexing.js';

describe('isSpotIndexable', () => {
  it('turns on at 40 characters of description, not at 39', () => {
    expect(MIN_SPOT_DESCRIPTION).toBe(40);
    expect(isSpotIndexable({ descriptionLength: 39, reviewCount: 0 })).toBe(false);
    expect(isSpotIndexable({ descriptionLength: 40, reviewCount: 0 })).toBe(true);
  });

  it('is turned on by one LIVE review on a spot with a short or empty description', () => {
    expect(isSpotIndexable({ descriptionLength: 0, reviewCount: 1 })).toBe(true);
    expect(isSpotIndexable({ descriptionLength: 5, reviewCount: 0 })).toBe(false);
  });
});

describe('the SQL of the rule', () => {
  it('counts code points of the trimmed description, and reviews, in one definition', () => {
    expect(DESCRIPTION_LENGTH_SQL.sql).toBe('char_length(btrim(s.description))::int');
    expect(SPOT_INDEXABLE_SQL.sql).toBe(
      '(char_length(btrim(s.description))::int >= ?::int OR s.rating_count >= 1)',
    );
    expect(SPOT_INDEXABLE_SQL.values).toEqual([MIN_SPOT_DESCRIPTION]);
  });
});

describe('groupPlaces with indexable counts', () => {
  it('sums each city across spellings and leaves the field out when the rows have none', () => {
    const rows = [
      { countryCode: 'ES', citySlug: 'madrid', city: 'Madrid', count: 3, indexableCount: 2 },
      { countryCode: 'ES', citySlug: 'madrid', city: 'madrid', count: 1, indexableCount: 1 },
      { countryCode: 'ES', citySlug: 'malaga', city: 'Málaga', count: 3, indexableCount: 0 },
    ];
    expect(groupPlaces(rows)[0]?.cities).toEqual([
      { city: 'Madrid', citySlug: 'madrid', count: 4, indexableCount: 3 },
      { city: 'Málaga', citySlug: 'malaga', count: 3, indexableCount: 0 },
    ]);
    expect(
      groupPlaces([{ countryCode: 'ES', citySlug: 'a', city: 'A', count: 1 }])[0]?.cities[0],
    ).not.toHaveProperty('indexableCount');
  });
});
