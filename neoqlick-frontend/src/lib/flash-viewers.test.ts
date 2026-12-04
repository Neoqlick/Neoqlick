import { describe, expect, it } from 'vitest';
import type { FlashViewer } from '@/lib/api/swipe-social';
import { mergeViewers, refreshDelay } from './flash-viewers';

const v = (name: string): FlashViewer => ({
  ref: name.padEnd(24, '0'),
  nickname: name,
  photoId: null,
  reaction: null,
});

describe('merging the first page into the sheet', () => {
  it('puts the new people first and keeps the older pages already loaded, with no repeats', () => {
    const held = { items: [v('b'), v('c'), v('d'), v('e')], total: 4 };
    const merged = mergeViewers(held, { items: [v('a'), v('b')], total: 5 });
    expect(merged.items.map((x) => x.nickname)).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(merged.reset).toBe(false);
  });

  it('restarts from the first page when the number went down', () => {
    const held = { items: [v('a'), v('b'), v('c')], total: 3 };
    const merged = mergeViewers(held, { items: [v('a'), v('c')], total: 2 });
    expect(merged).toEqual({ items: [v('a'), v('c')], reset: true });
  });

  it('restarts from the first page when more than a page of people arrived and nothing is shared', () => {
    const held = { items: [v('a'), v('b')], total: 2 };
    const page = Array.from({ length: 20 }, (_, i) => v(`n${i}`));
    expect(mergeViewers(held, { items: page, total: 30 })).toEqual({ items: page, reset: true });
  });

  it('changes nothing when nobody is new', () => {
    const held = { items: [v('a'), v('b')], total: 2 };
    expect(mergeViewers(held, held).items).toEqual(held.items);
  });
});

describe('the wait between refreshes', () => {
  it('doubles after each failure up to eight times and starts over after a success', () => {
    expect([0, 1, 2, 3, 4, 9].map((n) => refreshDelay(15_000, n))).toEqual([
      15_000, 30_000, 60_000, 120_000, 120_000, 120_000,
    ]);
    expect(refreshDelay(15_000, -1)).toBe(15_000);
  });
});
