import { describe, expect, it } from 'vitest';
import { chunk, latestDate, sitemapIndexXml, urlsetXml } from './sitemap-xml';

describe('urlsetXml', () => {
  it('writes the page, its alternates and its date, with the characters of a URL escaped', () => {
    const xml = urlsetXml([
      {
        url: 'https://a.example/en/x?a=1&b=2',
        lastModified: '2026-12-10',
        changeFrequency: 'weekly',
        priority: 0.5,
        alternates: {
          languages: { en: 'https://a.example/en/x', 'x-default': 'https://a.example/en/x' },
        },
      },
    ]);
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(xml).toContain('<loc>https://a.example/en/x?a=1&amp;b=2</loc>');
    expect(xml).toContain(
      '<xhtml:link rel="alternate" hreflang="x-default" href="https://a.example/en/x"/>',
    );
    expect(xml).toContain('<lastmod>2026-12-10</lastmod>');
    expect(xml).toContain('xmlns:xhtml="http://www.w3.org/1999/xhtml"');
  });
});

describe('sitemapIndexXml', () => {
  it('lists the files with the date when there is one', () => {
    const xml = sitemapIndexXml([
      { url: 'https://a.example/sitemap-files/pages-1.xml' },
      { url: 'https://a.example/sitemap-files/spots-1.xml', lastModified: '2026-12-01' },
    ]);
    expect(xml).toContain('<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
    expect(xml).toContain(
      '<sitemap><loc>https://a.example/sitemap-files/pages-1.xml</loc></sitemap>',
    );
    expect(xml).toContain('<lastmod>2026-12-01</lastmod></sitemap>');
    expect(xml).not.toContain('<urlset');
  });
});

describe('chunk and latestDate', () => {
  it('cuts in runs of at most the size and keeps everything', () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(chunk([], 3)).toEqual([]);
  });
  it('takes the latest day, or none', () => {
    expect(latestDate(['2026-11-01', undefined, '2026-12-10', '2026-12-09'])).toBe('2026-12-10');
    expect(latestDate([undefined])).toBeUndefined();
  });
});
