import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next-intl/server', () => ({
  getTranslations:
    async ({ namespace }: { namespace: string }) =>
    (key: string) =>
      `${namespace}.${key}`,
}));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('@/lib/auth/session', () => ({ requireUser: vi.fn() }));
vi.mock('@/lib/api/cruising', () => ({
  getCruisingStatus: async () => ({ profile: { nickname: 'ana' } }),
  listCruisingConversations: async () => [],
}));
vi.mock('@/lib/inbox-links', () => ({
  inboxPageUrl: (locale: string) => `https://account.example/${locale}/inbox`,
}));
vi.mock('../../Gate', () => ({ CruisingGate: async () => null }));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

import CruisingMessagesPage from './page';

describe('Cruising messages: the link to the inbox', () => {
  it('is shown to everyone on the page, as Inbox, and names no app', async () => {
    const html = renderToStaticMarkup(
      await CruisingMessagesPage({
        params: Promise.resolve({ locale: 'es' }),
        searchParams: Promise.resolve({}),
      }),
    );
    const link = html.match(/<a href="https:\/\/account\.example[^>]*>[^<]*<\/a>/)?.[0];
    expect(link).toBe(
      '<a href="https://account.example/es/inbox" class="link-alone">Cruising.messages.inbox</a>',
    );
    expect(link).not.toMatch(/swipe|allMessages/i);
  });
});
