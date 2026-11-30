import type { ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import en from '@/messages/en.json';
import { AppFooter } from './AppFooter';

const state = vi.hoisted(() => ({ legal: true as boolean }));

// The footer's links come from `appFooter`; only the outside world is replaced here.
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children, ...props }: ComponentProps<'a'> & { href: string }) => (
    <a data-route="" href={href} {...props}>
      {children}
    </a>
  ),
}));
vi.mock('@/lib/env', () => ({
  env: { SITE_URL: 'https://neoqlick.com' },
  get legalOwner() {
    return state.legal ? { name: 'Neoqlick' } : null;
  },
}));
vi.mock('next-intl/server', () => ({
  getTranslations: async () => (key: string, values?: Record<string, unknown>) => {
    let node: unknown = en;
    for (const part of key.split('.')) node = (node as Record<string, unknown>)[part];
    return String(node).replace(/\{(\w+)\}/g, (_, name: string) => String(values?.[name]));
  },
}));

async function render(props: ComponentProps<typeof AppFooter>) {
  return renderToStaticMarkup(await AppFooter(props));
}

/** [label, href, internal route?] of each link. */
function links(html: string) {
  return [
    ...html.split('</nav>')[0]!.matchAll(/<a( data-route="")? href="([^"]*)"[^>]*>([^<]*)<\/a>/g),
  ].map((m) => [m[3], m[2], Boolean(m[1])]);
}

describe('AppFooter network links', () => {
  /** [label, href] of the links of the second nav. */
  const network = (html: string) =>
    [...html.split('</nav>')[1]!.matchAll(/<a href="([^"]*)"[^>]*>([^<]*)<\/a>/g)].map((m) => [
      m[2],
      m[1],
    ]);

  it('links to the portal and the other two apps, as plain links', async () => {
    const html = await render({ app: 'cruising', locale: 'fr' });
    expect(html).toContain('<nav aria-label="Neoqlick apps">');
    expect(network(html)).toEqual([
      ['Neoqlick', 'https://neoqlick.com/fr'],
      [en.AppSwitcher.apps.swipe.name, 'https://swipe.neoqlick.com/en'],
      [en.AppSwitcher.apps.videochat.name, 'https://videochat.neoqlick.com/en'],
    ]);
    expect(html.split('</nav>')[1]).not.toContain('data-route');
  });

  it.each(['en', 'es', 'fr', 'de', 'it', 'pt'] as const)(
    'links Cruising in %s and the apps without it in English or Spanish',
    async (locale) => {
      const html = await render({ app: 'swipe', locale });
      const site = locale === 'es' ? 'es' : 'en';
      expect(network(html).map(([, href]) => href)).toEqual([
        `https://neoqlick.com/${locale}`,
        `https://cruising.neoqlick.com/${locale}`,
        `https://videochat.neoqlick.com/${site}`,
      ]);
    },
  );
});

describe('AppFooter', () => {
  beforeEach(() => {
    state.legal = true;
  });

  it('shows the year and a named list of links', async () => {
    const html = await render({ app: 'videochat', locale: 'en' });
    expect(html).toMatch(/^<footer/);
    expect(html).toContain(`© ${new Date().getFullYear()} Neoqlick`);
    expect(html).toContain('<nav aria-label="Footer links">');
  });

  it('gives Cruising its own legal pages as routes and the contact address', async () => {
    expect(links(await render({ app: 'cruising', locale: 'es' }))).toEqual([
      [en.Cruising.footerTakedown, '/cruising/takedown', true],
      [en.Cruising.nav.rules, '/cruising/rules', true],
      [en.Cruising.legal.terms, '/cruising/terms-of-use', true],
      [en.Cruising.legal.privacy, '/cruising/privacy-policy', true],
      ['Contact', 'mailto:hello@neoqlick.com', false],
    ]);
  });

  it("gives Videochat the portal's terms and privacy and the contact address", async () => {
    const videochat = links(await render({ app: 'videochat', locale: 'en' }));
    expect(videochat).toEqual([
      [en.Videochat.rulesLink, '/videochat/rules', true],
      ['Terms', 'https://neoqlick.com/en/terms', false],
      ['Privacy', 'https://neoqlick.com/en/privacy', false],
      ['Contact', 'mailto:hello@neoqlick.com', false],
    ]);
  });

  it("leaves out the portal's legal pages while they don't exist", async () => {
    state.legal = false;
    expect(links(await render({ app: 'videochat', locale: 'en' })).map(([label]) => label)).toEqual(
      [en.Videochat.rulesLink, 'Contact'],
    );
  });
});
