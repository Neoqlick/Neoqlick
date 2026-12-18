import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/errors';
import { LINKS_TEXT_VERSION, type AdultLinks } from '@/lib/linked-profiles';

const api = vi.hoisted(() => ({ getAdultLinks: vi.fn() }));
vi.mock('@/lib/api/adult', () => api);
vi.mock('@/lib/auth/session', () => ({ requireUser: async () => ({ id: 'u' }) }));
vi.mock('next-intl/server', () => ({
  getTranslations: async () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key}(${Object.values(values).join(',')})` : key,
}));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
}));
vi.mock('@/lib/webapp-seo', () => ({
  webappUrl: (app: string, locale: string) => `https://${app}.example/${locale}`,
}));
vi.mock('@/components/app/PageHeader', () => ({ PageHeader: () => null }));
vi.mock('./actions', () => ({
  linkedProfileAction: Object.assign(async () => {}, { bind: () => async () => {} }),
}));

import LinkedProfilesPage from './page';

const links = (
  cruising: Partial<AdultLinks['apps'][number]>,
  swipe: Partial<AdultLinks['apps'][number]>,
): AdultLinks => ({
  textVersion: LINKS_TEXT_VERSION,
  apps: [
    { app: 'CRUISING', entered: true, enabled: false, shown: false, ...cruising },
    { app: 'SWIPE', entered: true, enabled: false, shown: false, ...swipe },
  ],
});

const render = async (result?: string) =>
  renderToStaticMarkup(
    await LinkedProfilesPage({
      params: Promise.resolve({ locale: 'es' }),
      searchParams: Promise.resolve(result ? { result } : {}),
    }),
  );

/** The section of one app. */
const section = (html: string, app: 'cruising' | 'swipe') =>
  html.split('<section').find((part) => part.includes(`id="links-${app}"`)) ?? '';

beforeEach(() => {
  api.getAdultLinks.mockReset();
});

describe('the linked profiles page', () => {
  it('says who will see it, in words, before any switch', async () => {
    api.getAdultLinks.mockResolvedValue(links({}, {}));
    const html = await render();
    expect(html.indexOf('whoBody')).toBeGreaterThan(-1);
    expect(html.indexOf('whoBody')).toBeLessThan(html.indexOf('id="links-cruising-switch"'));
  });

  it('has a real, labelled, unchecked checkbox for each app, off by default', async () => {
    api.getAdultLinks.mockResolvedValue(links({}, {}));
    const html = await render();
    for (const app of ['cruising', 'swipe'] as const) {
      const part = section(html, app);
      expect(part).toMatch(
        new RegExp(`<input(?=[^>]*type="checkbox")(?=[^>]*id="links-${app}-switch")[^>]*>`),
      );
      expect(part).not.toMatch(/checked=""/);
      expect(part).toContain(`for="links-${app}-switch"`);
      expect(part).toContain('data-state="off"');
      // The sentence of the consent sits in the same section as the control.
      expect(part).toContain(`consent(${app}.name,`);
    }
  });

  it('carries the version of the sentence with each form, and posts no other app than its own', async () => {
    api.getAdultLinks.mockResolvedValue(links({}, {}));
    const html = await render();
    expect(section(html, 'cruising')).toContain(`name="textVersion" value="${LINKS_TEXT_VERSION}"`);
    expect(section(html, 'cruising')).toContain('name="app" value="cruising"');
    expect(section(html, 'swipe')).toContain('name="app" value="swipe"');
    expect(html).not.toContain('videochat');
  });

  it('shows a switch that is on as checked, and asks for the other one while it is alone', async () => {
    api.getAdultLinks.mockResolvedValue(links({ enabled: true }, {}));
    const html = await render();
    expect(section(html, 'cruising')).toMatch(/checked=""/);
    expect(section(html, 'cruising')).toContain('data-state="waitingOther"');
    expect(section(html, 'swipe')).not.toMatch(/checked=""/);
  });

  it('says "shown" when both are on and visible, and "hidden" when both are on and one is not', async () => {
    api.getAdultLinks.mockResolvedValue(
      links({ enabled: true, shown: true }, { enabled: true, shown: true }),
    );
    expect(await render()).toContain('data-state="shown"');
    api.getAdultLinks.mockResolvedValue(links({ enabled: true }, { enabled: true }));
    expect(await render()).toContain('data-state="hidden"');
  });

  it('disables a switch for an app with no profile and links to that app', async () => {
    api.getAdultLinks.mockResolvedValue(links({}, { entered: false }));
    const part = section(await render(), 'swipe');
    expect(part).toContain('data-state="notEntered"');
    expect(part).toMatch(/<input(?=[^>]*disabled)(?=[^>]*id="links-swipe-switch")[^>]*>/);
    expect(part).toContain('href="https://swipe.example/es"');
  });

  it('shows an error and no switch when the switches cannot be read', async () => {
    api.getAdultLinks.mockRejectedValue(new ApiError(503));
    const html = await render();
    expect(html).toContain('loadError');
    expect(html).not.toContain('type="checkbox"');
  });

  it('says what the last switch did: saved as a polite status, a refusal as an alert, nothing for any other word', async () => {
    api.getAdultLinks.mockResolvedValue(links({}, {}));
    expect(await render('saved')).toMatch(/role="status"[^>]*>saved</);
    expect(await render('textChanged')).toMatch(/role="alert"[^>]*>errors\.textChanged</);
    expect(await render('unavailable')).toMatch(/role="alert"[^>]*>errors\.unavailable</);
    expect(await render('error')).toMatch(/role="alert"[^>]*>genericError</);
    const other = await render('<script>');
    expect(other).not.toContain('role="status"');
    expect(other).not.toContain('role="alert"');
  });

  it('posts through a form with a Server Action, so it works with JavaScript off', async () => {
    api.getAdultLinks.mockResolvedValue(links({}, {}));
    const part = section(await render(), 'cruising');
    expect(part).toContain('<form');
    expect(part).not.toContain('<script');
  });
});
