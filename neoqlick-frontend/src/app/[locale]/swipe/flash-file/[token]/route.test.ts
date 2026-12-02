import { describe, expect, it, vi } from 'vitest';

const fetchFlashImage = vi.fn();
vi.mock('@/lib/api/swipe-social', () => ({
  fetchFlashImage: (...args: unknown[]) => fetchFlashImage(...args),
}));

import { GET } from './route';

describe('GET /swipe/flash-file/[token]', () => {
  it('rejects malformed tokens with 404 and strict no-store/no-referrer headers', async () => {
    const res = await GET(new Request('https://swipe.neoqlick.com/en/flash-file/bad'), {
      params: Promise.resolve({ token: 'bad' }),
    });
    expect(res.status).toBe(404);
    expect(res.headers.get('Cache-Control')).toBe('no-store, private');
    expect(res.headers.get('Referrer-Policy')).toBe('no-referrer');
    expect(res.headers.get('X-Robots-Tag')).toBe('noindex');
    expect(fetchFlashImage).not.toHaveBeenCalled();
  });

  it('forwards valid tokens through fetchFlashImage', async () => {
    const token = 'a'.repeat(43);
    fetchFlashImage.mockResolvedValueOnce(
      new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: {
          'Content-Type': 'image/webp',
          'Cache-Control': 'no-store, private',
          'Referrer-Policy': 'no-referrer',
        },
      }),
    );
    const res = await GET(new Request(`https://swipe.neoqlick.com/en/flash-file/${token}`), {
      params: Promise.resolve({ token }),
    });
    expect(res.status).toBe(200);
    expect(fetchFlashImage).toHaveBeenCalledWith(`/swipe/flash-files/${token}`);
    expect(res.headers.get('Cache-Control')).toBe('no-store, private');
    expect(res.headers.get('Referrer-Policy')).toBe('no-referrer');
  });
});
