import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

const build = vi.hoisted(() => ({ id: 'abc123XYZ' }));
vi.mock('@/lib/build-id', async (original) => ({
  ...(await original<object>()),
  buildId: () => build.id,
}));

const host = vi.hoisted(() => ({ value: null as string | null }));
vi.mock('@/lib/request-host', () => ({ requestHost: async () => host.value }));

import { GET as shell } from '@/app/app-sw.js/route';
import { GET as cruising } from '@/app/cruising-sw.js/route';
import { GET as swipe } from '@/app/swipe-sw.js/route';
import { GET as videochat } from '@/app/videochat-sw.js/route';

describe.each([
  ['cruising', cruising],
  ['swipe', swipe],
  ['videochat', videochat],
])('/%s-sw.js', (app, GET) => {
  it('is the app worker with this build id in its cache name, never the placeholder', async () => {
    const response = await GET();
    const code = await response.text();
    expect(response.headers.get('content-type')).toContain('text/javascript');
    expect(response.headers.get('cache-control')).toBe('no-cache');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(code).toContain(`'neoqlick-${app}-shell-abc123XYZ'`);
    expect(code).not.toContain('__BUILD_ID__');
    expect(code).toContain("addEventListener('push'");
  });

  it('is not on the app host, which the three apps share', async () => {
    host.value = 'app.neoqlick.com';
    const response = await GET();
    host.value = `${app}.neoqlick.com`;
    expect(response.status).toBe(404);
    expect((await GET()).status).toBe(200);
    host.value = null;
  });

  it('is a different worker, with another cache, on the next build', async () => {
    const first = await (await GET()).text();
    build.id = 'next-build-2';
    const second = await (await GET()).text();
    build.id = 'abc123XYZ';
    expect(second).not.toBe(first);
    expect(second).toContain(`'neoqlick-${app}-shell-next-build-2'`);
  });

  it('has no plain worker file left in public to be served under the same name', () => {
    expect(() => readFileSync(join(process.cwd(), 'public', `${app}-sw.js`))).toThrow();
  });
});

describe('/app-sw.js', () => {
  it('is on the app host only, stamped with this build', async () => {
    for (const other of ['neoqlick.com', 'swipe.neoqlick.com', 'account.neoqlick.com', null]) {
      host.value = other;
      expect((await shell()).status, String(other)).toBe(404);
    }
    host.value = 'app.neoqlick.com';
    const response = await shell();
    host.value = null;
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-cache');
    const code = await response.text();
    expect(code).toContain("'neoqlick-app-shell-abc123XYZ'");
    expect(code).not.toContain('__BUILD_ID__');
  });
});
