import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  flash: null as unknown,
  webapp: 'swipe' as string | null,
}));

vi.mock('next-intl', () => ({
  useTranslations: (namespace: string) => (key: string) => `${namespace}.${key}`,
}));
vi.mock('@/i18n/locale', () => ({ resolveLocale: (value: string) => value }));
vi.mock('next-intl/server', () => ({
  getTranslations: async () => (key: string) => key,
}));
vi.mock('@/lib/auth/session', () => ({ requireUser: async () => undefined }));
vi.mock('@/lib/api/swipe', () => ({
  getSwipeStatus: async () => ({}),
  listSwipeMatches: async () => [],
}));
vi.mock('@/lib/api/swipe-social', () => ({ getClosedFlash: async () => state.flash }));
vi.mock('@/lib/webapp-request', () => ({ requestWebapp: async () => state.webapp }));
vi.mock('../../Gate', () => ({ SwipeGate: async () => null }));
vi.mock('./actions', () => ({
  openFlashAction: vi.fn(),
  reactFlashAction: vi.fn(),
  replyFlashAction: vi.fn(),
  reportFlashAction: vi.fn(),
  blockFlashAction: vi.fn(),
}));

import SwipeFlashPage from './page';

const ID = '0b1f5c2e-3a4d-4e6f-8a9b-0c1d2e3f4a5b';
const closed = (mine: boolean) => ({
  id: ID,
  nickname: mine ? null : 'alex_90',
  verified: false,
  once: true,
  seen: false,
  fromMatch: false,
  mine,
});
const render = async () =>
  renderToStaticMarkup(await SwipeFlashPage({ params: Promise.resolve({ locale: 'en', id: ID }) }));

beforeEach(() => {
  state.webapp = 'swipe';
});

describe('the Flash page', () => {
  it('opens the author mode for the author: their own file, no Open, no warning', async () => {
    state.flash = closed(true);
    const html = await render();
    expect(html).toContain(`src="/en/flash-file/own/${ID}"`);
    expect(html).toContain('Swipe.flash.viewer.ownCaption');
    expect(html).not.toContain('type="submit"');
    expect(html).not.toContain('listedNotice');
    expect(html).not.toContain('onceWarning');
  });

  it('uses the Swipe path of the file outside the Swipe host', async () => {
    state.flash = closed(true);
    state.webapp = null;
    expect(await render()).toContain(`src="/en/swipe/flash-file/own/${ID}"`);
  });

  it('keeps the viewer flow, with its warning and Open, for anyone else', async () => {
    state.flash = closed(false);
    const html = await render();
    expect(html).toContain('listedNotice');
    expect(html).toContain('onceWarning');
    expect(html).toContain('type="submit"');
    expect(html).not.toContain('flash-file/own');
  });
});
