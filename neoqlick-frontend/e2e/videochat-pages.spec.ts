import { expect, test, type Page } from '@playwright/test';
import { neoqlickUrl } from './helpers';
import { overflow, smallTargets } from './touch-targets';
import { namedService } from '../src/lib/competitor-names';

/*
 * The video chat's three supporting pages, in each language and at the two widths people read them
 * at: they answer 200, are indexable, have one h1, canonical and hreflang (pt-PT and pt-BR), carry
 * no `rating: adult`, name no other service, scroll sideways at neither width and, on a phone, have
 * no control under 44 px. The landing links to each of them and they link back to the landing.
 */
test.use({ launchOptions: { executablePath: process.env.E2E_CHROMIUM_PATH || undefined } });

const PAGES = ['/random-video-chat', '/safe-video-chat', '/gay-video-chat'];
const LOCALES = ['en', 'es', 'fr', 'de', 'it', 'pt', 'pt-br'];
const HREFLANG = ['en', 'es', 'fr', 'de', 'it', 'pt-PT', 'pt-BR', 'x-default'];
const HTML_LANG: Record<string, string> = { pt: 'pt-PT', 'pt-br': 'pt-BR' };

const SIZES = [
  { name: '360 px', width: 360, height: 780, phone: true },
  { name: '1280 px', width: 1280, height: 800, phone: false },
];

async function noOtherService(page: Page) {
  const text = await page.evaluate(() => document.documentElement.outerHTML);
  expect(namedService(text)).toBeNull();
}

for (const size of SIZES) {
  test.describe(size.name, () => {
    test.use({
      viewport: { width: size.width, height: size.height },
      isMobile: size.phone,
      hasTouch: size.phone,
    });

    for (const path of PAGES) {
      for (const locale of LOCALES) {
        test(`${locale}${path}: 200, index, one h1, no adult rating, no sideways scroll`, async ({
          page,
          baseURL,
        }) => {
          const origin = neoqlickUrl('videochat', baseURL);
          const response = await page.goto(`${origin}/${locale}${path}`);
          expect(response?.status()).toBe(200);
          // Indexable: no noindex in the header or in the page, and the layout's index, follow.
          expect(response?.headers()['x-robots-tag'] ?? '').not.toMatch(/noindex/i);
          const robots = page.locator('meta[name="robots"]');
          await expect(robots).toHaveCount(1);
          await expect(robots).toHaveAttribute('content', /^index, follow/);
          // One h1, with text.
          const h1 = page.getByRole('heading', { level: 1 });
          await expect(h1).toHaveCount(1);
          await expect(h1).not.toHaveText('');
          await expect(page.locator('html')).toHaveAttribute('lang', HTML_LANG[locale] ?? locale);
          // Not explicit: no `rating: adult` (the layout sets it and the page takes it away).
          const rating = page.locator('meta[name="rating"]');
          expect(
            await rating.evaluateAll((nodes) => nodes.map((n) => n.getAttribute('content'))),
          ).not.toContain('adult');
          // Canonical and hreflang, on the video chat's host.
          await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
            'href',
            `${origin}/${locale}${path}`,
          );
          const alternates = await page
            .locator('link[rel="alternate"][hreflang]')
            .evaluateAll((nodes) => nodes.map((n) => n.getAttribute('hreflang')));
          expect(alternates.sort()).toEqual([...HREFLANG].sort());
          await expect(page.locator('link[rel="alternate"][hreflang="pt-BR"]')).toHaveAttribute(
            'href',
            `${origin}/pt-br${path}`,
          );
          await expect(page.locator('link[rel="alternate"][hreflang="pt-PT"]')).toHaveAttribute(
            'href',
            `${origin}/pt${path}`,
          );
          // The notice for adults is in the page.
          await expect(page.getByRole('note').first()).toBeVisible();
          await noOtherService(page);
          // One call to action in the page, not two.
          await expect(page.locator('main a[href*="/register?next="]')).toHaveCount(1);
          expect(await overflow(page), 'sideways overflow').toEqual([]);
        });
      }

      if (size.phone) {
        test(`es${path}: every control is at least 44 x 44 px to a finger`, async ({
          page,
          baseURL,
        }) => {
          await page.goto(`${neoqlickUrl('videochat', baseURL)}/es${path}`);
          await page.waitForLoadState('networkidle');
          await page.evaluate(() => document.fonts.ready);
          expect(
            (await smallTargets(page)).map(
              (fault) => `${fault.target} ${fault.width}x${fault.height}`,
            ),
            'controls under 44 x 44 px',
          ).toEqual([]);
        });
      }
    }

    test('the landing links to each page, and each page links back to the landing', async ({
      page,
      baseURL,
    }) => {
      const origin = neoqlickUrl('videochat', baseURL);
      await page.goto(`${origin}/es`);
      for (const path of PAGES) {
        await expect(page.locator(`main a[href="/es${path}"]`)).toHaveCount(1);
      }
      for (const path of PAGES) {
        await page.goto(`${origin}/es${path}`);
        await expect(page.locator('main a[href="/es"]').first()).toBeVisible();
        for (const other of PAGES.filter((p) => p !== path)) {
          await expect(page.locator(`main a[href="/es${other}"]`)).toHaveCount(1);
        }
        await expect(page.locator(`main a[href="/es${path}"]`)).toHaveCount(0);
      }
    });
  });
}

test('the structured data of a page is the page’s: a web page, its breadcrumb, the one Organization and the FAQ', async ({
  page,
  baseURL,
}) => {
  const origin = neoqlickUrl('videochat', baseURL);
  const portal = neoqlickUrl('', baseURL);
  await page.goto(`${origin}/es/safe-video-chat`);
  const blocks = await page
    .locator('script[type="application/ld+json"]')
    .evaluateAll((nodes) => nodes.map((n) => JSON.parse(n.textContent ?? '{}')));
  expect(blocks).toHaveLength(1);
  const graph = blocks[0]['@graph'] as Record<string, unknown>[];
  expect(graph.map((node) => node['@type'])).toEqual([
    'WebPage',
    'BreadcrumbList',
    'Organization',
    'FAQPage',
  ]);
  expect(graph[2]!['@id']).toBe(`${portal}/#org`);
  // The breadcrumb names are the visible ones.
  const shown = await page.locator('nav[aria-label] ol li').allInnerTexts();
  const trail = graph[1] as { itemListElement: { name: string }[] };
  expect(trail.itemListElement.map((item) => item.name)).toEqual(shown.map((s) => s.trim()));
  // And the FAQ is the one on screen.
  const faq = graph[3] as { mainEntity: { name: string }[] };
  const questions = await page.locator('main details summary').allInnerTexts();
  expect(faq.mainEntity.map((q) => q.name)).toEqual(questions.map((q) => q.trim()));
});

test('the sitemap and robots.txt of the video chat list the pages and never block them', async ({
  request,
  baseURL,
}) => {
  const origin = neoqlickUrl('videochat', baseURL);
  const sitemap = await (await request.get(`${origin}/sitemap.xml`)).text();
  for (const path of PAGES) {
    for (const locale of LOCALES) expect(sitemap).toContain(`${origin}/${locale}${path}</loc>`);
  }
  const robots = await (await request.get(`${origin}/robots.txt`)).text();
  for (const path of PAGES) expect(robots).not.toContain(path);
});
