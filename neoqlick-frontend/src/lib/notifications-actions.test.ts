import { beforeEach, describe, expect, it, vi } from 'vitest';
import { markAllReadAction, markEntryReadAction } from './notifications-actions';

const api = vi.hoisted(() => ({
  markAllNotificationsRead: vi.fn(),
  markNotificationsRead: vi.fn(),
  revalidated: [] as unknown[][],
}));
vi.mock('@/lib/api/notifications', () => ({
  markAllNotificationsRead: api.markAllNotificationsRead,
  markNotificationsRead: api.markNotificationsRead,
}));
vi.mock('next/cache', () => ({
  revalidatePath: (...args: unknown[]) => {
    api.revalidated.push(args);
  },
}));

const ID = '11111111-1111-4111-8111-111111111111';

beforeEach(() => {
  api.markAllNotificationsRead.mockReset().mockResolvedValue(undefined);
  api.markNotificationsRead.mockReset().mockResolvedValue(undefined);
  api.revalidated.length = 0;
});

describe('Mark all as read', () => {
  it.each([
    ['cruising', 'CRUISING'],
    ['swipe', 'SWIPE'],
    ['videochat', 'VIDEOCHAT'],
  ])('marks only %s’s entries on its own page', async (app, name) => {
    await markAllReadAction(app, 'app', new FormData());
    expect(api.markAllNotificationsRead).toHaveBeenCalledWith(name);
    // The app's pages show the new counts in every language.
    expect(api.revalidated).toContainEqual([`/en/${app}`, 'layout']);
    expect(api.revalidated).toContainEqual([`/pt/${app}`, 'layout']);
    expect(api.revalidated.every(([path]) => String(path).endsWith(`/${app}`))).toBe(true);
  });

  it('marks every app’s entries when the page shows all of them', async () => {
    await markAllReadAction('swipe', 'all', new FormData());
    expect(api.markAllNotificationsRead).toHaveBeenCalledWith(undefined);
    for (const app of ['cruising', 'swipe', 'videochat']) {
      expect(api.revalidated).toContainEqual([`/en/${app}`, 'layout']);
    }
  });

  it('takes the app and the scope from what the page bound, never from the form', async () => {
    const form = new FormData();
    form.set('app', 'VIDEOCHAT');
    form.set('scope', 'all');
    await markAllReadAction('cruising', 'app', form);
    expect(api.markAllNotificationsRead).toHaveBeenCalledWith('CRUISING');
  });

  it.each([
    ['an unknown app', 'admin', 'app'],
    ['an app in capitals', 'SWIPE', 'app'],
    ['an unknown scope', 'swipe', 'everything'],
  ])('refuses %s without calling the API', async (_name, app, scope) => {
    await markAllReadAction(app, scope, new FormData());
    expect(api.markAllNotificationsRead).not.toHaveBeenCalled();
  });

  it('shows the page again, with what is still unread, when the API fails', async () => {
    api.markAllNotificationsRead.mockRejectedValue(new Error('down'));
    await expect(markAllReadAction('swipe', 'app', new FormData())).resolves.toBeUndefined();
  });
});

describe('Opening an entry', () => {
  it('marks that entry read', async () => {
    expect(await markEntryReadAction(ID)).toEqual({ ok: true });
    expect(api.markNotificationsRead).toHaveBeenCalledWith([ID]);
  });

  it.each(['', 'not-an-id', `${ID}x`, '../admin'])(
    'refuses %j without calling the API',
    async (id) => {
      expect(await markEntryReadAction(id)).toEqual({ ok: false });
      expect(api.markNotificationsRead).not.toHaveBeenCalled();
    },
  );

  it('says not ok when the API fails, and the link goes anyway', async () => {
    api.markNotificationsRead.mockRejectedValue(new Error('down'));
    expect(await markEntryReadAction(ID)).toEqual({ ok: false });
  });
});
