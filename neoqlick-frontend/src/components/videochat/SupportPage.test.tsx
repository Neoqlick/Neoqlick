import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTranslator } from 'use-intl';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import de from '@/messages/de.json';
import en from '@/messages/en.json';
import es from '@/messages/es.json';
import fr from '@/messages/fr.json';
import itMessages from '@/messages/it.json';
import pt from '@/messages/pt.json';
import ptBr from '@/messages/pt-br.json';
import { withFallback, type Messages } from '@/i18n/messages';
import { DESCRIPTION_MAX, TITLE_MAX } from '@/lib/seo-text';
import { VIDEOCHAT_PAGES, VIDEOCHAT_PAGE_PATH } from '@/lib/videochat-pages';
import { namedService } from '@/lib/competitor-names';

const CATALOGUES = { en, es, fr, de, it: itMessages, pt, 'pt-br': ptBr } as unknown as Record<
  string,
  Messages
>;
const LOCALES = Object.keys(CATALOGUES);
const MESSAGES = (locale: string) => withFallback(CATALOGUES[locale]!, en as unknown as Messages);

const session = vi.hoisted(() => ({ user: null as null | { id: string } }));

vi.mock('@/lib/env', () => ({ env: { SITE_URL: 'https://neoqlick.com' } }));
vi.mock('next-intl/server', () => ({
  getTranslations: async ({ locale, namespace }: { locale: string; namespace: string }) =>
    createTranslator({ locale, messages: MESSAGES(locale), namespace } as never),
}));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock('@/lib/auth/session', () => ({ getCurrentUser: async () => session.user }));

const { SupportPage, VideochatGuides, supportPageMetadata } = await import('./SupportPage');

beforeEach(() => {
  session.user = null;
});

async function markup(page: (typeof VIDEOCHAT_PAGES)[number], locale: string): Promise<string> {
  return renderToStaticMarkup(await SupportPage({ page, rawLocale: locale }));
}

const hrefs = (html: string) => [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]!);
const decode = (text: string) =>
  text
    .replaceAll('&amp;', '&')
    .replaceAll('&#x27;', "'")
    .replaceAll('&quot;', '"')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>');

function jsonLdOf(html: string) {
  const blocks = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
  expect(blocks).toHaveLength(1);
  return JSON.parse(blocks[0]![1]!) as { '@graph': Record<string, unknown>[] };
}

describe.each(LOCALES)('the supporting pages’ metadata in %s', (locale) => {
  it.each(VIDEOCHAT_PAGES)('%s: title, description, canonical and hreflang', async (page) => {
    const meta = await supportPageMetadata(page, locale);
    const path = VIDEOCHAT_PAGE_PATH[page];
    const title = (meta.title as { absolute: string }).absolute;
    expect(title.length).toBeLessThanOrEqual(TITLE_MAX);
    expect(title).toMatch(/18/);
    expect(meta.description!.length).toBeLessThanOrEqual(DESCRIPTION_MAX);
    expect(meta.alternates!.canonical).toBe(`https://videochat.neoqlick.com/${locale}${path}`);
    const languages = meta.alternates!.languages as Record<string, string>;
    expect(Object.keys(languages).sort()).toEqual([
      'de',
      'en',
      'es',
      'fr',
      'it',
      'pt-BR',
      'pt-PT',
      'x-default',
    ]);
    expect(languages['pt-PT']).toBe(`https://videochat.neoqlick.com/pt${path}`);
    expect(languages['pt-BR']).toBe(`https://videochat.neoqlick.com/pt-br${path}`);
    expect(languages['x-default']).toBe(`https://videochat.neoqlick.com/en${path}`);
    expect(meta.openGraph).toMatchObject({ type: 'website', url: `/${locale}${path}`, title });
    expect(meta.twitter).toMatchObject({ card: 'summary_large_image', title });
    // Indexable (the app's layout says index, follow; the page adds nothing that contradicts it)
    // and not adult: an empty rating takes away the layout's label.
    expect(meta.robots).toBeUndefined();
    expect(meta.other).toEqual({ rating: '' });
  });
});

describe.each(['en', 'es', 'pt-br'])('a supporting page in %s', (locale) => {
  it.each(VIDEOCHAT_PAGES)('%s: one h1, its sections, the FAQ and the way in', async (page) => {
    const html = await markup(page, locale);
    expect(html.match(/<h1[ >]/g)).toHaveLength(1);
    const text = CATALOGUES[locale]!.Videochat as unknown as {
      pages: Record<string, { title: string; sections: { title: string }[]; faq: { q: string }[] }>;
    };
    expect(decode(html)).toContain(text.pages[page]!.title);
    for (const section of text.pages[page]!.sections) {
      expect(decode(html), section.title).toContain(`<h2>${section.title}</h2>`);
    }
    for (const { q } of text.pages[page]!.faq) expect(decode(html)).toContain(q);
    // The 18+ notice is in the page.
    expect(html).toContain('role="note"');
    // One call to action, after the FAQ: one "Create an account" and one "Sign in" in the page,
    // and the closing section comes after the last question.
    expect(html.match(/\/register\?next=/g)).toHaveLength(1);
    expect(html.match(/\/login\?next=/g)).toHaveLength(1);
    expect(html.indexOf('id="videochat-cta"')).toBeGreaterThan(html.lastIndexOf('</details>'));
    expect(html.indexOf('/register?next=')).toBeGreaterThan(html.lastIndexOf('</details>'));
  });

  it.each(VIDEOCHAT_PAGES)(
    '%s: links to the landing and to the other two pages, not to itself',
    async (page) => {
      const links = hrefs(await markup(page, locale));
      expect(links).toContain('/videochat');
      for (const other of VIDEOCHAT_PAGES.filter((p) => p !== page)) {
        expect(links).toContain(`/videochat${VIDEOCHAT_PAGE_PATH[other]}`);
      }
      expect(links).not.toContain(`/videochat${VIDEOCHAT_PAGE_PATH[page]}`);
    },
  );

  it('sends a visitor to create an account or sign in, then to the room, in the page’s language', async () => {
    const links = hrefs(await markup('random', locale));
    const room = encodeURIComponent(`/${locale}/videochat/room`);
    expect(links).toContain(`/register?next=${room}`);
    expect(links).toContain(`/login?next=${room}`);
    expect(links).not.toContain('/videochat/room');
  });

  it('sends a signed-in person straight to the room', async () => {
    session.user = { id: 'u' };
    const links = hrefs(await markup('random', locale));
    expect(links).toContain('/videochat/room');
    expect(links.some((link) => link.startsWith('/register'))).toBe(false);
    expect(links.filter((link) => link === '/videochat/room')).toHaveLength(1);
  });
});

describe('the structured data of a supporting page', () => {
  it.each(VIDEOCHAT_PAGES)(
    '%s: parses, has the four nodes and agrees with the page',
    async (page) => {
      const html = await markup(page, 'es');
      const graph = jsonLdOf(html)['@graph'];
      expect(graph.map((node) => node['@type'])).toEqual([
        'WebPage',
        'BreadcrumbList',
        'Organization',
        'FAQPage',
      ]);
      const url = `https://videochat.neoqlick.com/es${VIDEOCHAT_PAGE_PATH[page]}`;
      expect(graph[0]).toMatchObject({ url, inLanguage: 'es' });
      expect(graph[2]).toMatchObject({ '@id': 'https://neoqlick.com/#org', name: 'Neoqlick' });
      // The breadcrumb names are the ones the page shows, in the same order, the page last.
      const nav = /<nav[^>]*>([\s\S]*?)<\/nav>/.exec(html)![1]!;
      const shown = [...nav.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/g)].map((m) =>
        decode(m[1]!.replace(/<[^>]*>/g, '')),
      );
      const trail = graph[1] as { itemListElement: { name: string; item: string }[] };
      expect(trail.itemListElement.map((item) => item.name)).toEqual(shown);
      expect(trail.itemListElement.at(-1)!.item).toBe(url);
      expect(nav).toContain('aria-current="page"');
      // The FAQ is the one the page shows.
      const faq = graph[3] as { mainEntity: { name: string }[] };
      const questions = [...html.matchAll(/<summary>([\s\S]*?)<\/summary>/g)].map((m) =>
        decode(m[1]!),
      );
      expect(faq.mainEntity.map((q) => q.name)).toEqual(questions);
      expect(questions).toHaveLength(4);
    },
  );

  it('is written in every language of the host', async () => {
    for (const locale of LOCALES) {
      const graph = jsonLdOf(await markup('safe', locale))['@graph'];
      const lang = locale === 'pt' ? 'pt-PT' : locale === 'pt-br' ? 'pt-BR' : locale;
      expect(graph[0], locale).toMatchObject({ inLanguage: lang });
    }
  });
});

describe('the landing links to the three pages', () => {
  it.each(LOCALES)('in %s, with a card for each', async (locale) => {
    const html = renderToStaticMarkup(await VideochatGuides({ locale: locale as 'en' }));
    const links = hrefs(html);
    expect(links).toEqual(VIDEOCHAT_PAGES.map((page) => `/videochat${VIDEOCHAT_PAGE_PATH[page]}`));
    expect(html.match(/<h3/g)).toHaveLength(3);
  });

  it('is shown by the landing page', async () => {
    const { readFileSync } = await import('node:fs');
    const landing = readFileSync(
      new URL('../../app/[locale]/videochat/page.tsx', import.meta.url),
      'utf8',
    );
    expect(landing).toContain('<VideochatGuides locale={locale} />');
  });
});

describe('no page names another service', () => {
  it.each(LOCALES)('in %s, not in the text of any of the three pages', async (locale) => {
    for (const page of VIDEOCHAT_PAGES) {
      const html = await markup(page, locale);
      expect(namedService(html)).toBeNull();
    }
  });
});
