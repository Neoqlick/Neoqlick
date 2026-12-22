import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readIcoSizes, readPng } from '../../test/png';
import { BRAND } from '@/lib/brand';

const headers = vi.fn();
vi.mock('next/headers', () => ({ headers: () => headers() }));

const { default: manifest } = await import('./manifest');

const PUBLIC = join(process.cwd(), 'public');
const TOKENS = readFileSync(join(process.cwd(), 'src/styles/tokens.css'), 'utf8');

function token(name: string): string {
  const match = new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})`).exec(TOKENS);
  if (!match) throw new Error(`${name} is not a colour in tokens.css`);
  return match[1]!.toLowerCase();
}

function onHost(host: string) {
  headers.mockResolvedValue(new Headers({ host }));
}

afterEach(() => {
  headers.mockReset();
  vi.unstubAllEnvs();
});

/** Each host, and what it installs as. */
const HOSTS = [
  // The one app people are asked to install: it names none of the three.
  { host: 'app.neoqlick.com', id: '/neoqlick', name: 'Neoqlick', short: 'Neoqlick', start: '/' },
  { host: 'neoqlick.com', id: '/en', name: 'Neoqlick', short: 'Neoqlick', start: '/' },
  {
    host: 'account.neoqlick.com',
    id: '/en',
    name: 'Neoqlick Account',
    short: 'Account',
    start: '/',
  },
  { host: 'admin.neoqlick.com', id: '/en', name: 'Neoqlick Admin', short: 'Admin', start: '/' },
  {
    host: 'cruising.neoqlick.com',
    id: '/cruising',
    name: 'Neoqlick Cruising',
    short: 'Cruising',
    start: '/map',
  },
  {
    host: 'swipe.neoqlick.com',
    id: '/swipe',
    name: 'Neoqlick Swipe',
    short: 'Swipe',
    start: '/',
  },
  {
    host: 'videochat.neoqlick.com',
    id: '/videochat',
    name: 'Neoqlick Videochat',
    short: 'Videochat',
    start: '/',
  },
] as const;

describe('the web app manifest', () => {
  it.each(HOSTS)('names $host, and opens it', async ({ host, id, name, short, start }) => {
    onHost(host);
    const result = await manifest();
    expect(result).toMatchObject({
      id,
      name,
      short_name: short,
      start_url: start,
      scope: '/',
      display: 'standalone',
      // The name and description are English; the pages negotiate the person's own language.
      lang: 'en',
    });
    expect(result.short_name!.length).toBeLessThanOrEqual(12);
    expect(result.description).toBeTruthy();
    expect(JSON.stringify(result)).not.toMatch(/codeqlick/i);
  });

  it('names no app on the app host: the home screen shows the name', async () => {
    onHost('app.neoqlick.com');
    expect(JSON.stringify(await manifest())).not.toMatch(/cruising|swipe|video/i);
  });

  it('keeps the id every installed app already has', async () => {
    // An id is the app's identity: a new one installs a second app next to the first.
    const ids: Record<string, string | undefined> = {};
    for (const { host } of HOSTS) {
      onHost(host);
      ids[host] = (await manifest()).id;
    }
    expect(ids).toEqual({
      'app.neoqlick.com': '/neoqlick',
      'neoqlick.com': '/en',
      'account.neoqlick.com': '/en',
      'admin.neoqlick.com': '/en',
      'cruising.neoqlick.com': '/cruising',
      'swipe.neoqlick.com': '/swipe',
      'videochat.neoqlick.com': '/videochat',
    });
  });

  it('keeps the portal’s tagline, and only the portal’s', async () => {
    onHost('neoqlick.com');
    expect((await manifest()).description).toContain('Closer than you think');
    onHost('cruising.neoqlick.com');
    expect((await manifest()).description).not.toContain('Closer than you think');
  });

  it.each(HOSTS)(
    'uses the brand’s colours on $host: violet window, light splash',
    async ({ host }) => {
      onHost(host);
      const result = await manifest();
      expect(result.theme_color).toBe(token('--color-brand'));
      expect(result.background_color).toBe(token('--surface'));
      // The browser's own chrome on a page is the light surface too: the site has no dark theme.
      expect(BRAND.chromeColor).toBe(token('--surface'));
    },
  );

  it.each(HOSTS)(
    'lists the icons of $host: each file there, in the size it says',
    async ({ host }) => {
      onHost(host);
      const icons = (await manifest()).icons ?? [];
      expect(icons.map((icon) => `${icon.sizes} ${icon.purpose}`)).toEqual([
        '192x192 any',
        '512x512 any',
        '192x192 maskable',
        '512x512 maskable',
      ]);
      for (const icon of icons) {
        const path = join(PUBLIC, icon.src);
        expect(existsSync(path), icon.src).toBe(true);
        expect(icon.type).toBe('image/png');
        const [width, height] = icon.sizes!.split('x').map(Number);
        const png = readPng(path);
        expect([png.width, png.height], icon.src).toEqual([width, height]);
        // A maskable icon is full bleed: no transparent corner for the launcher's mask to show.
        if (icon.purpose === 'maskable') expect(png.colorType, icon.src).toBe(2);
      }
    },
  );
});

describe('the icons of the pages', () => {
  it('has an SVG favicon with a PNG and an ICO fallback, each file there', () => {
    const urls = BRAND.icons.icon.map((icon) => icon.url);
    expect(urls).toEqual([
      '/neoqlick/favicon.ico',
      '/neoqlick/svg/favicon.svg',
      '/neoqlick/png/favicon-192.png',
    ]);
    for (const url of urls) expect(existsSync(join(PUBLIC, url)), url).toBe(true);
    expect(readIcoSizes(join(PUBLIC, 'neoqlick/favicon.ico'))).toEqual([16, 32, 48]);
    expect(readPng(join(PUBLIC, 'neoqlick/png/favicon-192.png'))).toMatchObject({
      width: 192,
      height: 192,
    });
  });

  it('has an apple touch icon of 180 px with no transparency (iOS paints it black)', () => {
    for (const path of [BRAND.icons.apple, '/apple-touch-icon.png']) {
      expect(readPng(join(PUBLIC, path)), path).toEqual({ width: 180, height: 180, colorType: 2 });
    }
    // Safari asks for /apple-touch-icon.png by itself: it is the same file.
    expect(readFileSync(join(PUBLIC, '/apple-touch-icon.png'))).toEqual(
      readFileSync(join(PUBLIC, BRAND.icons.apple)),
    );
  });

  it('has the root favicons browsers ask for by themselves', () => {
    expect(readFileSync(join(PUBLIC, 'favicon.ico'))).toEqual(
      readFileSync(join(PUBLIC, 'neoqlick/favicon.ico')),
    );
    expect(readFileSync(join(PUBLIC, 'favicon.svg'))).toEqual(
      readFileSync(join(PUBLIC, 'neoqlick/svg/favicon.svg')),
    );
  });

  it('has the offline page the Cruising app needs', () => {
    expect(existsSync(join(PUBLIC, 'cruising-offline.html'))).toBe(true);
  });
});
