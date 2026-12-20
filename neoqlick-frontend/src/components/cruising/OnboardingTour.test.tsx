import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CruisingStatus } from '@/lib/api/cruising';

const listCruisingFavorites = vi.hoisted(() => vi.fn());
const listCruisingSuggestions = vi.hoisted(() => vi.fn());

vi.mock('next-intl/server', () => ({
  getTranslations:
    async ({ namespace }: { namespace: string }) =>
    (key: string) =>
      `${namespace}.${key}`,
}));
// The tour's pushes and finish are the only actions it may import: the profile's action is gone.
vi.mock('@/app/[locale]/cruising/push-actions', () => ({
  cruisingPushSubscribeAction: vi.fn(),
  cruisingPushUnsubscribeAction: vi.fn(),
}));
vi.mock('@/app/[locale]/cruising/onboarding-actions', () => ({
  finishTourAction: { bind: () => 'finish-action' },
}));
vi.mock('@/lib/api/cruising', () => ({ listCruisingFavorites }));
vi.mock('@/lib/api/notifications', () => ({ getPushState: async () => null }));
vi.mock('@/lib/api/cruising-stats', () => ({ listCruisingSuggestions }));
vi.mock('@/lib/account-links', () => ({
  accountUrl: (_locale: string, path = '') => `https://account.test/es${path}`,
}));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('@/components/videochat/PushToggle', () => ({ PushToggle: () => <i data-push /> }));
vi.mock('./FavoriteStar', () => ({ FavoriteStar: () => <i data-star /> }));
// The frame is a client component of its own (TourSteps.test): here every step is laid out.
vi.mock('./TourSteps', () => ({
  TourSteps: ({
    steps,
    start,
  }: {
    steps: { id: string; title: string; content: ReactNode }[];
    start: number;
  }) => (
    <div data-start={start}>
      {steps.map((step) => (
        <section key={step.id} data-step={step.id}>
          <h3>{step.title}</h3>
          {step.content}
        </section>
      ))}
    </div>
  ),
}));

import { OnboardingTour } from './OnboardingTour';

const profile = {
  nickname: 'ana',
  bio: 'Hi',
  country: 'ES',
  lookingFor: ['CHAT'],
  showAge: true,
  verified: false,
};
const status = (over: Partial<CruisingStatus> = {}) =>
  ({ profile, verified: false, pushPublicKey: null, ...over }) as unknown as CruisingStatus;

async function render(over: Partial<CruisingStatus> = {}): Promise<string> {
  return renderToStaticMarkup(
    await OnboardingTour({ locale: 'es', status: status(over), near: null }),
  );
}

/** The username's step, as markup. */
const nicknameStep = (html: string) =>
  html.slice(html.indexOf('data-step="nickname"'), html.indexOf('data-step="favorites"'));

describe('the onboarding tour’s username step', () => {
  beforeEach(() => {
    listCruisingFavorites.mockReset();
    listCruisingFavorites.mockResolvedValue([]);
    listCruisingSuggestions.mockReset();
    listCruisingSuggestions.mockResolvedValue([]);
  });

  it('has no form and no country field: the country is the account’s', async () => {
    const step = nicknameStep(await render());
    expect(step).toContain('Cruising.tour.nicknameDone');
    expect(step).not.toContain('<form');
    expect(step).not.toContain('<select');
    expect(step).not.toMatch(/name="(country|countryWas|bio|lookingFor|showAge)"/);
    expect(step).not.toContain('countryHint');
  });

  it('points to the account’s profile, with and without a name in Cruising', async () => {
    for (const html of [await render(), await render({ profile: null })]) {
      expect(nicknameStep(html)).toContain(
        '<a href="https://account.test/es/profile" class="link-alone">Cruising.tour.nicknameLink</a>',
      );
    }
  });

  it('opens on the name step only for a member who has none (the API gives no profile)', async () => {
    expect(await render()).toContain('data-start="1"');
    const without = await render({ profile: null });
    expect(without).toContain('data-start="0"');
    expect(nicknameStep(without)).toContain('Cruising.tour.nicknameLead');
  });

  it('keeps its other three steps', async () => {
    const html = await render();
    for (const id of ['favorites', 'notifications', 'profile']) {
      expect(html).toContain(`data-step="${id}"`);
    }
  });
});
