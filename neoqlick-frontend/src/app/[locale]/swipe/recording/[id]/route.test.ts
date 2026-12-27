import { describe, expect, it, vi } from 'vitest';

const fetchRecordingVideo = vi.fn();
vi.mock('@/lib/api/swipe-recordings', () => ({
  fetchRecordingVideo: (...args: unknown[]) => fetchRecordingVideo(...args),
}));

import { GET } from './route';

const ID = '0b1f5c2e-3a4d-4e6f-8a9b-0c1d2e3f4a5b';
const call = (id: string, query = '', headers: Record<string, string> = {}) =>
  GET(new Request(`https://swipe.neoqlick.com/en/swipe/recording/${id}${query}`, { headers }), {
    params: Promise.resolve({ id }),
  });

describe('GET /swipe/recording/[id]', () => {
  it('answers 404 for an id that is not a UUID, without calling the API', async () => {
    const res = await call('nope');
    expect(res.status).toBe(404);
    expect(res.headers.get('Cache-Control')).toBe('no-store, private');
    expect(fetchRecordingVideo).not.toHaveBeenCalled();
  });

  it('forwards the request itself, so that Range and the session go along, and plays by default', async () => {
    fetchRecordingVideo.mockResolvedValueOnce(new Response(null, { status: 206 }));
    const res = await call(ID, '', { Range: 'bytes=0-99' });
    expect(res.status).toBe(206);
    const [path, request, download] = fetchRecordingVideo.mock.calls.at(-1)!;
    expect(path).toBe(`/swipe/live-recordings/${ID}/video`);
    expect((request as Request).headers.get('range')).toBe('bytes=0-99');
    expect(download).toBe(false);
  });

  it('downloads only for ?download=1', async () => {
    fetchRecordingVideo.mockResolvedValue(new Response(null, { status: 200 }));
    await call(ID, '?download=1');
    expect(fetchRecordingVideo.mock.calls.at(-1)![2]).toBe(true);
    for (const query of ['?download=0', '?download=true', '?download=']) {
      await call(ID, query);
      expect(fetchRecordingVideo.mock.calls.at(-1)![2], query).toBe(false);
    }
  });

  it('returns the answer of the API unchanged', async () => {
    const answer = new Response('bytes', {
      status: 416,
      headers: { 'Content-Range': 'bytes */5' },
    });
    fetchRecordingVideo.mockResolvedValueOnce(answer);
    expect(await call(ID, '', { Range: 'bytes=9-' })).toBe(answer);
  });
});
