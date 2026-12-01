import {
  cloneElement,
  isValidElement,
  type ComponentProps,
  type ReactElement,
  type ReactNode,
} from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import en from '@/messages/en.json';
import es from '@/messages/es.json';
import { VIDEOCHAT_TERMS_VERSION } from '@/lib/videochat-terms';

const state = vi.hoisted(() => ({
  profile: null as null | { nickname: string | null; interests: string[] },
  apiVersion: '2026-12-01.1',
}));
const catalogues = { en, es } as const;

vi.mock('next-intl/server', () => ({
  getTranslations: async ({ locale, namespace }: { locale: 'en' | 'es'; namespace: string }) => {
    const at = (key: string) =>
      `${namespace}.${key}`
        .split('.')
        .reduce<unknown>(
          (node, part) => (node as Record<string, unknown>)[part],
          catalogues[locale],
        );
    return Object.assign((key: string) => at(key) as string, {
      raw: at,
      rich: (key: string, tags: { link: (chunks: ReactNode) => ReactNode }) => {
        const [before, link, after] = (at(key) as string).split(/<\/?link>/);
        return (
          <>
            {before}
            {tags.link(link)}
            {after}
          </>
        );
      },
    });
  },
}));
vi.mock('@/i18n/navigation', () => ({
  Link: ({
    href,
    children,
    target,
  }: ComponentProps<'a'> & { href: string; prefetch?: boolean }) => (
    <a href={href} target={target}>
      {children}
    </a>
  ),
}));
vi.mock('@/lib/auth/session', () => ({ requireUser: async () => ({ username: 'ana_88' }) }));
vi.mock('@/lib/api/videochat', () => ({
  getVideochatStatus: async () => ({
    onboarded: false,
    suspended: false,
    termsVersion: state.apiVersion,
    profile: state.profile,
  }),
}));
vi.mock('./room/actions', () => ({ onboardAction: async () => ({}) }));
vi.mock('@/components/app/ActionForm', () => ({
  ActionForm: ({ children }: { children: ReactNode }) => <form>{children}</form>,
  FormCheckbox: ({ name }: { name: string }) => <input type="checkbox" name={name} />,
  FormTextarea: () => null,
}));
vi.mock('@/components/ui/SubmitButton', () => ({
  SubmitButton: () => <button type="submit">enter</button>,
}));
vi.mock('@/components/videochat/VideochatRoom', () => ({ VideochatRoom: () => null }));

import VideochatRoomPage from './room/page';
import VideochatRulesPage from './rules/page';

async function resolve(node: ReactNode): Promise<ReactNode> {
  if (Array.isArray(node)) return Promise.all(node.map(resolve));
  if (!isValidElement(node)) return node;
  const element = node as ReactElement<{ children?: ReactNode }>;
  if (typeof element.type === 'function') {
    return resolve(await (element.type as (props: unknown) => ReactNode)(element.props));
  }
  if (element.props.children === undefined) return element;
  const children = await resolve(element.props.children);
  return cloneElement(element, undefined, ...(Array.isArray(children) ? children : [children]));
}
const html = async (node: Promise<ReactNode>) =>
  renderToStaticMarkup((await resolve(await node)) as ReactElement).replaceAll('&#x27;', "'");
const entry = (locale: string) =>
  html(
    VideochatRoomPage({
      params: Promise.resolve({ locale }),
      searchParams: Promise.resolve({}),
    }),
  );
const rules = (locale: string) => html(VideochatRulesPage({ params: Promise.resolve({ locale }) }));

/** What a new member has to read, in each language: strangers, the three apps, hiding it. */
const SAYS = {
  en: [
    /whom you don't know,.* see your username/,
    /same one you have in Cruising and Swipe/,
    /You can hide it/,
  ],
  es: [
    /que no conoces,.* ven tu nombre de usuario/,
    /mismo que tienes en Cruising y Swipe/,
    /Puedes ocultarlo/,
  ],
} as const;

beforeEach(() => {
  state.profile = null;
  state.apiVersion = VIDEOCHAT_TERMS_VERSION;
});

describe.each(['en', 'es'] as const)('the entry page, before accepting (%s)', (locale) => {
  it('tells a new member that strangers see the username, the same in the three apps, and where to hide it', async () => {
    const out = await entry(locale);
    for (const text of SAYS[locale]) expect(out).toMatch(text);
    expect(out).toMatch(/<a href="\/videochat\/me\/privacy" target="_blank">/);
    // Before the boxes that accept.
    expect(out.indexOf('/videochat/me/privacy')).toBeLessThan(out.indexOf('name="acceptTerms"'));
  });

  it('tells the same to a member who shows it, and to one who hides it that it stays hidden', async () => {
    state.profile = { nickname: 'ana_88', interests: [] };
    expect(await entry(locale)).toMatch(SAYS[locale][0]);
    state.profile = { nickname: null, interests: [] };
    const hidden = await entry(locale);
    expect(hidden).not.toMatch(SAYS[locale][0]);
    expect(hidden).toMatch(locale === 'en' ? /Yours stays hidden/ : /El tuyo sigue oculto/);
    expect(hidden).toContain('href="/videochat/me/privacy"');
  });

  it('says to a member that the rules changed, and only to a new one that it is once', async () => {
    const once = locale === 'en' ? 'Just once' : 'Solo una vez';
    const again = locale === 'en' ? 'The rules have changed' : 'Las normas han cambiado';
    state.profile = null;
    const first = await entry(locale);
    expect(first).toContain(once);
    expect(first).not.toContain(again);
    state.profile = { nickname: null, interests: [] };
    const back = await entry(locale);
    expect(back).toContain(again);
    expect(back).not.toContain(once);
  });

  it('accepts the version this website shows, never the API’s', async () => {
    state.apiVersion = '2099-01-01.1';
    const out = await entry(locale);
    expect(out).toContain(`name="termsVersion" value="${VIDEOCHAT_TERMS_VERSION}"`);
    expect(out).not.toContain('2099-01-01.1');
  });
});

describe.each(['en', 'es'] as const)('the rules (%s)', (locale) => {
  it('say what strangers see, with a link to Privacy and the date', async () => {
    const out = await rules(locale);
    for (const text of SAYS[locale]) expect(out).toMatch(text);
    expect(out.match(/href="\/videochat\/me\/privacy"/g)).toHaveLength(1);
    expect(out).toContain(locale === 'en' ? '1 December 2026' : '1 de diciembre de 2026');
    // What was true for the old members stays said.
    expect(out).toMatch(locale === 'en' ? /stays hidden or shown/ : /sigue oculto o visible/);
  });
});
