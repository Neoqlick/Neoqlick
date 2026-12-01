import type { NextFunction, Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { flashPrivateHeaders } from './swipe-flash.headers.js';

function run(originalUrl: string) {
  const headers: Record<string, string> = {};
  const res = { setHeader: (name: string, value: string) => (headers[name] = value) };
  const next = vi.fn();
  flashPrivateHeaders({ originalUrl } as Request, res as unknown as Response, next as NextFunction);
  return { headers, next };
}

describe('flashPrivateHeaders', () => {
  it('marks every Flash member route private, whatever the letters, and goes on', () => {
    for (const url of [
      '/v1/swipe/flashes',
      '/v1/swipe/flashes/x/view',
      '/v1/swipe/flash-files/t',
      '/V1/SWIPE/FLASHES/mine',
    ]) {
      const { headers, next } = run(url);
      expect(headers).toEqual({
        'Cache-Control': 'no-store, private',
        'X-Robots-Tag': 'noindex',
        'Referrer-Policy': 'no-referrer',
      });
      expect(next).toHaveBeenCalledTimes(1);
    }
  });

  it('leaves everything else alone and goes on', () => {
    for (const url of ['/v1/swipe/photos/x/file', '/v1/admin/swipe/flashes', '/v1/health']) {
      const { headers, next } = run(url);
      expect(headers).toEqual({});
      expect(next).toHaveBeenCalledTimes(1);
    }
  });
});
