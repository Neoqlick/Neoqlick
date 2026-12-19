import { describe, expect, it } from 'vitest';
import { isFlashUrl, reduceFlashUrl, scrubFlashText } from './flash-paths.js';

describe('Flash member routes', () => {
  it.each([
    '/v1/swipe/flashes',
    '/v1/swipe/flashes/mine',
    '/v1/swipe/flashes/3f8a2b1c-0d4e-4f5a-8b6c-7d8e9f0a1b2c',
    '/v1/swipe/flashes/3f8a2b1c-0d4e-4f5a-8b6c-7d8e9f0a1b2c/view?x=1',
    '/v1/swipe/flash-files/abc',
    '/V1/Swipe/FLASHES/abc',
    '/v1/swipe/Flash-Files/abc?token=1',
    '/v1/swipe/flashes?page=2',
    '/v1/swipe/flashes#frag',
  ])('knows %s', (url) => {
    expect(isFlashUrl(url)).toBe(true);
  });

  it.each([
    '/v1/swipe/flashing',
    '/v1/swipe/flashes-of',
    '/v1/swipe/now',
    '/v1/swipe/photos/abc/file',
    '/v1/admin/swipe/flashes',
    '/v1/health',
    '/swipe/flashes',
    '',
  ])('does not take %s for one', (url) => {
    expect(isFlashUrl(url)).toBe(false);
  });

  it('reads nothing of a missing url', () => {
    expect(isFlashUrl(undefined)).toBe(false);
  });

  it('keeps the archive and the Destacados out of every log, like the Flash routes', () => {
    const id = '3f8a2b1c-0d4e-4f5a-8b6c-7d8e9f0a1b2c';
    for (const url of [
      '/v1/swipe/archive',
      `/v1/swipe/archive/${id}/file`,
      '/v1/swipe/highlights/mine',
      `/v1/swipe/highlights/${id}/items/${id}/file`,
    ]) {
      expect(isFlashUrl(url)).toBe(true);
    }
    expect(isFlashUrl('/v1/swipe/archives')).toBe(false);
    expect(isFlashUrl('/v1/swipe/highlights-x')).toBe(false);
    expect(reduceFlashUrl('/v1/swipe/archive?page=3')).toBe('/v1/swipe/archive');
    expect(reduceFlashUrl(`/v1/swipe/archive/${id}/file`)).toBe('/v1/swipe/archive/[redacted]');
    expect(reduceFlashUrl('/v1/swipe/highlights')).toBe('/v1/swipe/highlights');
    expect(reduceFlashUrl('/v1/swipe/highlights/mine')).toBe('/v1/swipe/highlights/mine');
    expect(reduceFlashUrl(`/v1/swipe/highlights/${id}`)).toBe('/v1/swipe/highlights/[redacted]');
    expect(reduceFlashUrl(`/V1/SWIPE/HIGHLIGHTS/${id}/items/${id}/file?x=1`)).toBe(
      '/v1/swipe/highlights/[redacted]',
    );
  });

  it('reduces every id and token, and the query, and says what is known', () => {
    const id = '3f8a2b1c-0d4e-4f5a-8b6c-7d8e9f0a1b2c';
    expect(reduceFlashUrl('/v1/swipe/flashes')).toBe('/v1/swipe/flashes');
    expect(reduceFlashUrl('/v1/swipe/flashes?x=secret')).toBe('/v1/swipe/flashes');
    expect(reduceFlashUrl('/v1/swipe/flashes/mine')).toBe('/v1/swipe/flashes/mine');
    expect(reduceFlashUrl(`/v1/swipe/flashes/${id}`)).toBe('/v1/swipe/flashes/[redacted]');
    expect(reduceFlashUrl(`/v1/swipe/flashes/${id}/view?z=1`)).toBe(
      '/v1/swipe/flashes/[redacted]/view',
    );
    expect(reduceFlashUrl(`/V1/SWIPE/FLASHES/${id}/VIEWERS`)).toBe(
      '/v1/swipe/flashes/[redacted]/viewers',
    );
    expect(reduceFlashUrl(`/v1/swipe/flashes/${id}/file`)).toBe(
      '/v1/swipe/flashes/[redacted]/file',
    );
    expect(reduceFlashUrl(`/v1/swipe/flashes/${id}/unknown-action`)).toBe(
      '/v1/swipe/flashes/[redacted]',
    );
    expect(reduceFlashUrl(`/v1/swipe/flashes/${id}/view/extra`)).toBe(
      '/v1/swipe/flashes/[redacted]',
    );
    expect(reduceFlashUrl('/v1/swipe/flashes/mine/more')).toBe('/v1/swipe/flashes/[redacted]');
    expect(reduceFlashUrl('/v1/swipe/flash-files/AbC-token_123')).toBe(
      '/v1/swipe/flash-files/[redacted]',
    );
    expect(reduceFlashUrl('/v1/swipe/flash-files')).toBe('/v1/swipe/flash-files');
    expect(reduceFlashUrl('/v1/other/thing/abc')).toBe('/v1/other/thing/abc');
  });
});

describe('scrubFlashText', () => {
  it('takes out ids, tokens and references, and keeps the rest', () => {
    const id = '3f8a2b1c-0d4e-4f5a-8b6c-7d8e9f0a1b2c';
    const token = 'Zk3Q9x_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789';
    expect(
      scrubFlashText(`bad ${id} and ${token.toUpperCase()} and ${token} and FQ7ZK3M9XA, ok`),
    ).toBe('bad [redacted] and [redacted] and [redacted] and [redacted], ok');
    expect(scrubFlashText('connection terminated unexpectedly')).toBe(
      'connection terminated unexpectedly',
    );
    // Words that only look like a part of one stay.
    expect(scrubFlashText('FLASHES FQ7ZK3M9XAB x'.toLowerCase())).toBe('flashes fq7zk3m9xab x');
  });
});

describe('the location sticker routes', () => {
  const id = '3f8a2b1c-0d4e-4f5a-8b6c-7d8e9f0a1b2c';

  it('are Flash routes: no request line, private headers, reduced path', () => {
    for (const url of [
      '/v1/swipe/places/nearby',
      '/v1/swipe/places/search',
      `/v1/swipe/places/N4532022?flash=${id}`,
      '/v1/swipe/tiles/osm/15/17000/11000.png?t=abc',
      '/V1/SWIPE/PLACES/N1%2f..?flash=x',
      '/v1/swipe/Tiles/SAT/15/1/2.png',
    ]) {
      expect(isFlashUrl(url)).toBe(true);
    }
    expect(isFlashUrl('/v1/swipe/placement')).toBe(false);
    expect(isFlashUrl('/v1/swipe/tilesets')).toBe(false);
  });

  it('name the two lookups and redact the key, the Flash, the tile and the token', () => {
    expect(reduceFlashUrl('/v1/swipe/places/nearby')).toBe('/v1/swipe/places/nearby');
    expect(reduceFlashUrl('/v1/swipe/places/search?q=secret')).toBe('/v1/swipe/places/search');
    expect(reduceFlashUrl('/V1/SWIPE/PLACES/NEARBY')).toBe('/v1/swipe/places/nearby');
    expect(reduceFlashUrl(`/v1/swipe/places/N4532022?flash=${id}&highlight=${id}`)).toBe(
      '/v1/swipe/places/[redacted]',
    );
    expect(reduceFlashUrl('/v1/swipe/places/nearby/extra')).toBe('/v1/swipe/places/[redacted]');
    expect(reduceFlashUrl('/v1/swipe/tiles/osm/15/17000/11000.png?t=tok')).toBe(
      '/v1/swipe/tiles/[redacted]',
    );
    expect(reduceFlashUrl('/v1/swipe/tiles')).toBe('/v1/swipe/tiles');
    expect(reduceFlashUrl('/v1/swipe/places')).toBe('/v1/swipe/places');
  });
});
