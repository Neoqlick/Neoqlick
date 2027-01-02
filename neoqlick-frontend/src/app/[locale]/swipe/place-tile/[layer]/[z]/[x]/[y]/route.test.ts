import { beforeEach, describe, expect, it, vi } from 'vitest';

const fetchPlaceTile = vi.hoisted(() => vi.fn());
vi.mock('@/lib/api/swipe-places', () => ({ fetchPlaceTile }));

import { GET } from './route';

const TOKEN = 'abcdefghijklmnop.qrstuv-wxyz_0123~';

const get = (
  parts: { layer?: string; z?: string; x?: string; y?: string } = {},
  query = `?t=${TOKEN}`,
) =>
  GET(new Request(`https://swipe.test/en/place-tile/osm/15/1/2.png${query}`), {
    params: Promise.resolve({ layer: 'osm', z: '15', x: '16046', y: '12355.png', ...parts }),
  });

beforeEach(() => {
  fetchPlaceTile.mockReset().mockResolvedValue(new Response('PNG', { status: 200 }));
});

describe('the place tile route', () => {
  it('asks the API for a well-formed tile and hands back what it answers', async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(fetchPlaceTile).toHaveBeenCalledWith('osm', '15', '16046', '12355', TOKEN);
    await get({ layer: 'sat' });
    expect(fetchPlaceTile).toHaveBeenLastCalledWith('sat', '15', '16046', '12355', TOKEN);
  });

  it('answers 404, with no body and private headers, for any address that is not a tile', async () => {
    for (const parts of [
      { layer: 'topo' },
      { layer: 'OSM' },
      { z: '14' },
      { z: '015' },
      { x: '-1' },
      { x: '1e3' },
      { x: '123456789' },
      { y: '12355' },
      { y: '12355.jpg' },
      { y: '../x.png' },
      { y: 'x.png' },
    ]) {
      const res = await get(parts);
      expect(res.status, JSON.stringify(parts)).toBe(404);
      expect(res.headers.get('Cache-Control')).toBe('private, no-store');
      expect(await res.text()).toBe('');
    }
    expect(fetchPlaceTile).not.toHaveBeenCalled();
  });

  it('answers 404 without asking the API for a missing, short or odd token', async () => {
    for (const query of [
      '',
      '?t=',
      '?t=short',
      `?t=${'a'.repeat(1025)}`,
      '?t=abc def ghi jkl mno pqr',
      '?t=../../etc/passwd/aaaa',
    ]) {
      expect((await get({}, query)).status, query).toBe(404);
    }
    expect(fetchPlaceTile).not.toHaveBeenCalled();
  });
});
