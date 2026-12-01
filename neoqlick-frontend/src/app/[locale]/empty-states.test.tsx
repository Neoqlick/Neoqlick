import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next-intl/server', () => ({
  getTranslations: async () => Object.assign((key: string) => key, { rich: (key: string) => key }),
}));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('@/lib/auth/session', () => ({ requireUser: vi.fn() }));
vi.mock('@/lib/webapp-request', () => ({ appPath: async (path: string) => path }));
vi.mock('@/lib/api/cruising', () => ({
  getCruisingStatus: async () => ({ profile: { nickname: 'ana' } }),
  listCruisingConversations: async () => [],
  listMyCruisingSpots: async () => [],
}));
vi.mock('@/lib/api/swipe', () => ({
  getSwipeStatus: async () => ({ canUpload: true, profile: {} }),
  listSwipeMatches: async () => [],
  listMySwipePhotos: async () => [],
}));
vi.mock('@/lib/api/videochat', () => ({
  getVideochatStatus: async () => ({ profile: {} }),
  listVideochatContacts: async () => ({ items: [] }),
}));
vi.mock('./cruising/Gate', () => ({ CruisingGate: async () => null }));
vi.mock('./swipe/Gate', () => ({ SwipeGate: async () => null }));
vi.mock('./cruising/actions', () => ({ deleteSpotAction: vi.fn(), emailAlertsAction: vi.fn() }));
vi.mock('./videochat/contacts/actions', () => ({ removeContactAction: vi.fn() }));
vi.mock('@/components/app/ActionForm', () => ({
  ActionForm: () => null,
  FormCheckbox: () => null,
}));
vi.mock('@/components/ui/SubmitButton', () => ({ SubmitButton: () => null }));
vi.mock('@/components/videochat/AdZone', () => ({ AdZone: () => null }));
vi.mock('@/components/cruising/MemberName', () => ({ MemberName: () => null }));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

import CruisingMessagesPage from './cruising/messages/(list)/page';
import CruisingMySpotsPage from './cruising/my-spots/page';
import SwipeMatchesPage from './swipe/matches/(list)/page';
import VideochatContactsPage from './videochat/contacts/page';

type Page = (props: never) => Promise<React.ReactElement>;
const params = { params: Promise.resolve({ locale: 'es' }), searchParams: Promise.resolve({}) };
const render = async (page: unknown) => renderToStaticMarkup(await (page as Page)(params as never));

/** Each empty list says what to do next with one button (architecture 10.5.1, point 5). */
describe('empty lists of the signed-in screens', () => {
  it.each([
    ['Cruising messages', CruisingMessagesPage, 'emptyTitle', '/cruising/map'],
    ['Cruising my spots', CruisingMySpotsPage, 'emptyTitle', '/cruising/new'],
    ['Swipe matches', SwipeMatchesPage, 'emptyTitle', '/swipe/deck'],
    ['Videochat contacts', VideochatContactsPage, 'emptyTitle', '/videochat/room'],
  ])(
    '%s: a card with a sentence and one button to the next step',
    async (_name, page, title, to) => {
      const out = await render(page);
      expect(out).toContain(title);
      expect(out).toContain('emptyBody');
      // The brand symbol card of the shared EmptyState, with exactly one action.
      expect(out).toMatch(/<h2 class="[^"]*title[^"]*">/);
      expect(out.match(new RegExp(`href="${to}"`, 'g'))).toHaveLength(1);
      const action = /<div class="[^"]*action[^"]*">(.*?)<\/div>/.exec(out)?.[1] ?? '';
      expect(action.match(/<a /g)).toHaveLength(1);
      expect(action).not.toContain('<button');
    },
  );
});
