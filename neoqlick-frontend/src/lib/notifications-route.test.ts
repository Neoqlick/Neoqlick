import { readFileSync } from 'node:fs';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/errors';
import { OPTIONAL_SESSION_PATH } from './auth/constants';
import { notificationsRoute } from './notifications-route';

const api = vi.hoisted(() => ({
  getUnreadCounts: vi.fn(),
  accountApps: vi.fn(),
}));
vi.mock('@/lib/api/notifications', () => ({ getUnreadCounts: api.getUnreadCounts }));
vi.mock('@/lib/api/auth', () => ({ accountApps: api.accountApps }));

const COUNTS = { total: 9, apps: { CRUISING: 2, SWIPE: 3, VIDEOCHAT: 4 } };

beforeEach(() => {
  api.getUnreadCounts.mockReset().mockResolvedValue(COUNTS);
  api.accountApps
    .mockReset()
    .mockResolvedValue({ items: ['cruising', 'swipe', 'videochat'].map((app) => ({ app })) });
});

describe('the bell’s route handler', () => {
  it.each([
    ['cruising', 2],
    ['swipe', 3],
    ['videochat', 4],
  ] as const)('answers %s with its own count, the total and every app’s', async (app, count) => {
    const response = await notificationsRoute(app)();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ app: count, total: 9, apps: COUNTS.apps });
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  });

  it('takes the app from the route it was made for, and never reads the request', async () => {
    // The handler has no parameter at all: `?app=VIDEOCHAT` has nothing to land in.
    expect(notificationsRoute('swipe').length).toBe(0);
    const response = await notificationsRoute('swipe')();
    expect((await response.json()).app).toBe(COUNTS.apps.SWIPE);
  });

  it('answers the account host with the counts and no app of its own', async () => {
    const response = await notificationsRoute(null)();
    expect(await response.json()).toEqual({ total: 9, apps: COUNTS.apps });
    expect(api.accountApps).not.toHaveBeenCalled();
  });

  it('refuses an app the person has not entered, with the same no-store header', async () => {
    api.accountApps.mockResolvedValue({ items: [{ app: 'cruising' }] });
    const response = await notificationsRoute('swipe')();
    expect(response.status).toBe(403);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  });

  it.each([401, 403, 429])('passes %i through', async (status) => {
    api.getUnreadCounts.mockRejectedValue(new ApiError(status));
    const response = await notificationsRoute('cruising')();
    expect(response.status).toBe(status);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  });

  it.each([500, 404, 503])('says 502 for an API that answered %i', async (status) => {
    api.getUnreadCounts.mockRejectedValue(new ApiError(status));
    expect((await notificationsRoute('cruising')()).status).toBe(502);
  });

  it('says 502 for anything that is not an API error, and shows none of it', async () => {
    api.getUnreadCounts.mockRejectedValue(new Error('secret detail'));
    const response = await notificationsRoute('swipe')();
    expect(response.status).toBe(502);
    expect(JSON.stringify(await response.json())).not.toContain('secret');
  });
});

describe('the route files', () => {
  const root = fileURLToPath(new URL('../app', import.meta.url));

  it.each(['cruising', 'swipe', 'videochat'])(
    'the folder of %s hands its own name to the handler',
    (app) => {
      const source = readFileSync(join(root, `[locale]/${app}/api/notifications/route.ts`), 'utf8');
      expect(source).toContain(`notificationsRoute('${app}')`);
      expect(source.match(/notificationsRoute\(/g)).toHaveLength(1);
    },
  );

  it('the account folder answers for no app', () => {
    const source = readFileSync(join(root, '[locale]/account/api/notifications/route.ts'), 'utf8');
    expect(source).toContain('notificationsRoute(null)');
  });

  it('has no root /api/notifications path (the proxy does not cover it)', () => {
    expect(existsSync(join(root, 'api/notifications'))).toBe(false);
  });

  it('lets the proxy refresh the session of every app’s route handler', () => {
    for (const app of ['cruising', 'swipe', 'videochat', 'account']) {
      expect(OPTIONAL_SESSION_PATH.test(`/en/${app}/api/notifications`), app).toBe(true);
    }
  });
});
