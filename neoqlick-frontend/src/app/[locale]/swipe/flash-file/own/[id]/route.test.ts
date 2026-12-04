import { describe, expect, it, vi } from 'vitest';

const fetchFlashImage = vi.fn();
vi.mock('@/lib/api/swipe-social', () => ({
  fetchFlashImage: (...args: unknown[]) => fetchFlashImage(...args),
}));

import { GET } from './route';

const ID = '0b1f5c2e-3a4d-4e6f-8a9b-0c1d2e3f4a5b';
const call = (id: string) =>
  GET(new Request(`https://swipe.neoqlick.com/en/flash-file/own/${id}`), {
    params: Promise.resolve({ id }),
  });

describe('GET /swipe/flash-file/own/[id]', () => {
  it('answers 404 with no-store for an id that is not a UUID, without calling the API', async () => {
    const res = await call('nope');
    expect(res.status).toBe(404);
    expect(res.headers.get('Cache-Control')).toBe('no-store, private');
    expect(fetchFlashImage).not.toHaveBeenCalled();
  });

  it('asks the API for the own file and requires a webp answer', async () => {
    fetchFlashImage.mockResolvedValueOnce(
      new Response(new Uint8Array([1]), {
        status: 200,
        headers: { 'Content-Type': 'image/webp', 'Cache-Control': 'no-store, private' },
      }),
    );
    const res = await call(ID);
    expect(fetchFlashImage).toHaveBeenCalledWith(`/swipe/flashes/${ID}/file`, {
      requireWebp: true,
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store, private');
  });

  it('passes the 404 of the API on, with no body', async () => {
    fetchFlashImage.mockResolvedValueOnce(
      new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store, private' } }),
    );
    const res = await call(ID);
    expect(res.status).toBe(404);
    expect(res.headers.get('Cache-Control')).toBe('no-store, private');
    expect(await res.text()).toBe('');
  });
});
