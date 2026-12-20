import { beforeEach, describe, expect, it, vi } from 'vitest';

const sitemap = vi.hoisted(() => ({ hostSitemap: vi.fn() }));
vi.mock('@/lib/sitemap', () => ({ hostSitemap: sitemap.hostSitemap }));
vi.mock('next/headers', () => ({
  headers: async () => new Headers({ host: 'cruising.neoqlick.com' }),
}));

import { GET } from './route';

const ask = (file: string) => GET(new Request('http://x'), { params: Promise.resolve({ file }) });

describe('/sitemap-files/<name>.xml', () => {
  beforeEach(() => {
    sitemap.hostSitemap.mockReset();
    sitemap.hostSitemap.mockResolvedValue({
      index: true,
      files: [{ name: 'spots-1', entries: [{ url: 'https://cruising.neoqlick.com/en/spots/a' }] }],
    });
  });

  it('answers 404 to an address that is not a file name, without asking for any page', async () => {
    for (const file of ['spots-1', 'spots-1.txt', 'other-1.xml', 'spots-0.xml', '..%2F.xml']) {
      expect((await ask(file)).status, file).toBe(404);
    }
    expect(sitemap.hostSitemap).not.toHaveBeenCalled();
  });

  it('builds only the file asked for and serves it as XML', async () => {
    const response = await ask('spots-1.xml');
    expect(sitemap.hostSitemap).toHaveBeenCalledWith('cruising.neoqlick.com', { file: 'spots-1' });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('application/xml');
    expect(await response.text()).toContain('<loc>https://cruising.neoqlick.com/en/spots/a</loc>');
  });

  it('answers 404 to a file the host does not list, and on a host with no index', async () => {
    expect((await ask('spots-9.xml')).status).toBe(404);
    sitemap.hostSitemap.mockResolvedValue({ index: false, files: [] });
    expect((await ask('spots-1.xml')).status).toBe(404);
  });
});
