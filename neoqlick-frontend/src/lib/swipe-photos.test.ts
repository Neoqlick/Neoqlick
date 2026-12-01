import { describe, expect, it } from 'vitest';
import { hasLivePhoto } from './swipe-photos';

describe('hasLivePhoto: what "share yours" and the no-photos lead go by', () => {
  it('is true with a public LIVE photo', () => {
    expect(hasLivePhoto([{ status: 'LIVE', inAlbum: false }])).toBe(true);
  });
  it('is false with none, or only photos that are not on a card', () => {
    expect(hasLivePhoto([])).toBe(false);
    for (const status of ['PENDING', 'HIDDEN', 'REJECTED'] as const) {
      expect(hasLivePhoto([{ status, inAlbum: false }])).toBe(false);
    }
    // The private album never shows as a card.
    expect(hasLivePhoto([{ status: 'LIVE', inAlbum: true }])).toBe(false);
  });
  it('looks at every photo, not the first', () => {
    expect(
      hasLivePhoto([
        { status: 'HIDDEN', inAlbum: false },
        { status: 'LIVE', inAlbum: false },
      ]),
    ).toBe(true);
  });
});
