import { describe, expect, it, vi } from 'vitest';
import type { NotificationItem } from '@/lib/notifications';

vi.mock('@/lib/webapp-seo', () => ({
  webappUrl: (app: string, locale: string, path = '') => `https://${app}.example/${locale}${path}`,
}));
vi.mock('./NotificationLink', () => ({ NotificationLink: () => null }));
vi.mock('@/lib/notifications-actions', () => ({ markAllReadAction: async () => {} }));
vi.mock('@/lib/account-links', () => ({ accountUrl: () => '' }));
vi.mock('@/lib/shell-request', () => ({ onShellHost: async () => false }));
vi.mock('@/i18n/navigation', () => ({ Link: () => null }));
vi.mock('next-intl/server', () => ({ getTranslations: async () => () => '' }));

import { entryUrl } from './NotificationsCentre';

const ID = '11111111-1111-4111-8111-111111111111';
const entry = (app: NotificationItem['app'], kind: string, data = {}) =>
  ({ id: ID, app, kind, data, read: false, createdAt: '' }) as NotificationItem;

describe('where an entry of the notification centre leads', () => {
  it.each([
    [entry('SWIPE', 'MESSAGE', { matchId: ID }), `/matches/${ID}`],
    [entry('SWIPE', 'LIVE_STARTED', { liveId: ID }), `/live/${ID}`],
    [entry('SWIPE', 'LIVE_REMINDER', { liveId: ID }), `/live/${ID}`],
    [entry('CRUISING', 'MESSAGE', { conversationId: ID }), `/messages/${ID}`],
    [entry('CRUISING', 'WINK'), '/notifications?view=winks'],
    [entry('VIDEOCHAT', 'WAITING'), '/room'],
  ])('$app $kind: its app’s own host, or the same page of the app host', (item, path) => {
    const app = item.app.toLowerCase();
    expect(entryUrl(item, 'es')).toBe(`https://${app}.example/es${path}`);
    expect(entryUrl(item, 'es', true)).toBe(`/es/${app}${path}`);
  });
});
