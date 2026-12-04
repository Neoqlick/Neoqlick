import { beforeEach, describe, expect, it, vi } from 'vitest';

const fetchFlashImage = vi.fn();
vi.mock('@/lib/api/swipe-social', () => ({
  fetchFlashImage: (...args: unknown[]) => fetchFlashImage(...args),
}));

import { GET as archiveFile } from './archive-file/[id]/route';
import { GET as highlightCover } from './highlight-cover/[id]/route';
import { GET as highlightFile } from './highlight-file/[id]/[flashId]/route';

const ID = '0b1f5c2e-3a4d-4e6f-8a9b-0c1d2e3f4a5b';
const FLASH = '1c2f5c2e-3a4d-4e6f-8a9b-0c1d2e3f4a5c';
const webp = () =>
  new Response(new Uint8Array([1]), {
    status: 200,
    headers: { 'Content-Type': 'image/webp', 'Cache-Control': 'no-store, private' },
  });
const request = new Request('https://swipe.neoqlick.com/en/x');

beforeEach(() => fetchFlashImage.mockReset());

describe('GET /swipe/archive-file/[id]', () => {
  const call = (id: string) => archiveFile(request, { params: Promise.resolve({ id }) });

  it('answers 404 no-store for an id that is not a UUID, without calling the API', async () => {
    const res = await call('nope');
    expect(res.status).toBe(404);
    expect(res.headers.get('Cache-Control')).toBe('no-store, private');
    expect(fetchFlashImage).not.toHaveBeenCalled();
  });

  it('asks the API for the author’s own archived file and requires a webp image', async () => {
    fetchFlashImage.mockResolvedValueOnce(webp());
    const res = await call(ID);
    expect(fetchFlashImage).toHaveBeenCalledWith(`/swipe/archive/${ID}/file`, {
      requireWebp: true,
    });
    expect(res.status).toBe(200);
  });

  it('passes the API’s 404 on with no body (it is not theirs)', async () => {
    fetchFlashImage.mockResolvedValueOnce(
      new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store, private' } }),
    );
    const res = await call(ID);
    expect(res.status).toBe(404);
    expect(await res.text()).toBe('');
  });
});

describe('GET /swipe/highlight-cover/[id]', () => {
  const call = (id: string) => highlightCover(request, { params: Promise.resolve({ id }) });

  it('answers 404 for a bad id without calling the API, and asks for the cover with its own access otherwise', async () => {
    expect((await call('../x')).status).toBe(404);
    expect(fetchFlashImage).not.toHaveBeenCalled();
    fetchFlashImage.mockResolvedValueOnce(webp());
    expect((await call(ID)).status).toBe(200);
    expect(fetchFlashImage).toHaveBeenCalledWith(`/swipe/highlights/${ID}/cover`, {
      requireWebp: true,
    });
  });

  it('passes the API’s 404 on (a cover the viewer may not see): the circle draws the initial', async () => {
    fetchFlashImage.mockResolvedValueOnce(new Response(null, { status: 404 }));
    expect((await call(ID)).status).toBe(404);
  });
});

describe('GET /swipe/highlight-file/[id]/[flashId]', () => {
  const call = (id: string, flashId: string) =>
    highlightFile(request, { params: Promise.resolve({ id, flashId }) });

  it('answers 404 no-store when either id is not a UUID, without calling the API', async () => {
    for (const [id, flashId] of [
      ['nope', FLASH],
      [ID, 'nope'],
      [ID, `${FLASH}/../x`],
    ] as const) {
      const res = await call(id, flashId);
      expect(res.status).toBe(404);
      expect(res.headers.get('Cache-Control')).toBe('no-store, private');
    }
    expect(fetchFlashImage).not.toHaveBeenCalled();
  });

  it('asks the API for that one item, which checks the access again, and requires a webp image', async () => {
    fetchFlashImage.mockResolvedValueOnce(webp());
    const res = await call(ID, FLASH);
    expect(fetchFlashImage).toHaveBeenCalledWith(`/swipe/highlights/${ID}/items/${FLASH}/file`, {
      requireWebp: true,
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store, private');
  });

  it('passes the status on with no body when the viewer may not see it any more', async () => {
    for (const status of [403, 404, 409]) {
      fetchFlashImage.mockResolvedValueOnce(
        new Response(null, { status, headers: { 'Cache-Control': 'no-store, private' } }),
      );
      const res = await call(ID, FLASH);
      expect(res.status).toBe(status);
      expect(await res.text()).toBe('');
    }
  });
});
