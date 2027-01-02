import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  recording: vi.fn(),
  flash: vi.fn(),
  photo: vi.fn(),
  verification: vi.fn(),
}));
vi.mock('@/lib/api/swipe-recordings', () => ({ fetchRecordingVideo: api.recording }));
vi.mock('@/lib/api/swipe-social', () => ({ fetchFlashImage: api.flash }));
vi.mock('@/lib/api/swipe', () => ({ fetchSwipeImage: api.photo }));
vi.mock('@/lib/api/adult-photo', () => ({ fetchVerificationPhoto: api.verification }));

import { GET } from './route';

const ID = '0b1f5c2e-3a4d-4e6f-8a9b-0c1d2e3f4a5b';
const call = (kind: string, id = ID, headers: Record<string, string> = {}) =>
  GET(new Request(`https://admin.neoqlick.com/en/admin/swipe/img/${kind}/${id}`, { headers }), {
    params: Promise.resolve({ kind, id }),
  });

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset().mockResolvedValue(new Response(null));
});

describe('the team’s files of Swipe', () => {
  it('serves a held recording from the admin route of the API, with Range, and never as a download', async () => {
    await call('recording', ID, { Range: 'bytes=0-9' });
    const [path, request, download] = api.recording.mock.calls[0]!;
    expect(path).toBe(`/admin/swipe/live-recordings/${ID}/video`);
    expect((request as Request).headers.get('range')).toBe('bytes=0-9');
    expect(download).toBe(false);
    expect(api.flash).not.toHaveBeenCalled();
  });

  it('answers 404 to an id that is not a UUID, before anything is asked', async () => {
    const res = await call('recording', 'nope');
    expect(res.status).toBe(404);
    expect(api.recording).not.toHaveBeenCalled();
  });

  it('still serves the pictures as it did, and a kind it does not know is a 404', async () => {
    await call('flash');
    expect(api.flash).toHaveBeenCalledExactlyOnceWith(`/admin/swipe/flashes/${ID}/file`);
    await call('held');
    expect(api.flash).toHaveBeenLastCalledWith(`/admin/swipe/held-cases/${ID}/file`);
    expect((await call('video')).status).toBe(404);
    expect(api.recording).not.toHaveBeenCalled();
  });
});
