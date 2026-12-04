import { describe, expect, it, vi } from 'vitest';

const sent = vi.hoisted(() => ({ calls: [] as { path: string; body: FormData }[] }));
vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock('./client', () => ({
  apiFetch: async (path: string, options: { body: FormData }) => {
    sent.calls.push({ path, body: options.body });
    return {};
  },
}));

import { uploadSwipePhoto } from './swipe';

const file = new File(['x'], 'a.webp', { type: 'image/webp' });

describe('uploading a Swipe photo', () => {
  it('sends the id of the photo it replaces as the `replaces` field', async () => {
    sent.calls.length = 0;
    await uploadSwipePhoto(file, false, '{"x":0,"y":0,"w":1,"h":1}', 'photo-id');
    expect(sent.calls[0]!.path).toBe('/swipe/photos');
    expect(sent.calls[0]!.body.get('replaces')).toBe('photo-id');
    expect(sent.calls[0]!.body.get('crop')).toBe('{"x":0,"y":0,"w":1,"h":1}');
  });

  it('sends none for a plain upload', async () => {
    sent.calls.length = 0;
    await uploadSwipePhoto(file, true);
    expect(sent.calls[0]!.body.has('replaces')).toBe(false);
    expect(sent.calls[0]!.body.get('album')).toBe('true');
  });
});
