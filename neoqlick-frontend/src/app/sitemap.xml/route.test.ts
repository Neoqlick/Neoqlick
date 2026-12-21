import { describe, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({ value: '' }));
vi.mock('next/headers', () => ({ headers: async () => new Headers({ host: host.value }) }));
vi.mock('@/lib/api/cruising', () => ({ listCruisingSitemap: async () => [] }));
vi.mock('@/lib/api/cruising-safety', () => ({ getHealthCenterPlaces: async () => [] }));

import { GET as file } from '../sitemap-files/[file]/route';
import { GET } from './route';

describe('/sitemap.xml', () => {
  it('is 404 on the app host, and so are the files of an index', async () => {
    host.value = 'app.neoqlick.com';
    expect((await GET()).status).toBe(404);
    const params = Promise.resolve({ file: 'pages-1.xml' });
    expect((await file(new Request('https://x.test'), { params })).status).toBe(404);
  });

  it.each([
    'neoqlick.com',
    'swipe.neoqlick.com',
    'cruising.neoqlick.com',
    'videochat.neoqlick.com',
  ])('is still there on %s, and never names the app host', async (name) => {
    host.value = name;
    const response = await GET();
    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).toContain(`https://${name}/`);
    expect(body).not.toContain('//app.');
  });
});
