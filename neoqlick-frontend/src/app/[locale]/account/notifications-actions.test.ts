import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/errors';
import {
  accountNotificationsAction,
  appPushOffAction,
  cruisingNotificationsAction,
  notificationKindsAction,
  notificationSettingsAction,
  removeDeviceAction,
} from './actions';

const api = vi.hoisted(() => ({
  getNotificationPreferences: vi.fn(),
  patchNotificationPreferences: vi.fn(),
  removePushDevice: vi.fn(),
  updateCruisingProfile: vi.fn(),
  setCruisingVisits: vi.fn(),
}));
vi.mock('@/lib/api/notifications', () => ({
  getNotificationPreferences: api.getNotificationPreferences,
  patchNotificationPreferences: api.patchNotificationPreferences,
  removePushDevice: api.removePushDevice,
}));
vi.mock('@/lib/api/cruising', () => ({ updateCruisingProfile: api.updateCruisingProfile }));
vi.mock('@/lib/api/cruising-notifications', () => ({ setCruisingVisits: api.setCruisingVisits }));
vi.mock('@/lib/api/auth', () => ({}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT ${url}`);
  },
}));
vi.mock('next-intl/server', () => ({
  getTranslations: async ({ namespace }: { namespace: string }) => {
    return (key: string) => `${namespace}.${key}`;
  },
}));

const idle = { status: 'idle' } as const;
const SETTINGS = 'Notifications.settings';
const ID = '11111111-1111-4111-8111-111111111111';

function form(fields: Record<string, string> = {}): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}

const PREFERENCES = {
  settings: {
    timeZone: null,
    quietEnabled: false,
    quietFrom: '23:00',
    quietTo: '08:00',
    dailyLimit: 50,
  },
  apps: { CRUISING: { pushOn: true }, SWIPE: { pushOn: false }, VIDEOCHAT: { pushOn: false } },
  kinds: [
    { app: 'CRUISING', kind: 'MESSAGE', centre: true, push: true, mandatory: false },
    { app: 'CRUISING', kind: 'VISITS', centre: true, push: false, mandatory: false },
    { app: 'CRUISING', kind: 'SPOT_PUBLISHED', centre: true, push: true, mandatory: true },
    { app: 'SWIPE', kind: 'MATCH', centre: true, push: true, mandatory: false },
    // A kind the API has and this website has no switch for yet.
    { app: 'SWIPE', kind: 'INCOMING_CALL', centre: true, push: true, mandatory: false },
  ],
};

beforeEach(() => {
  for (const mock of Object.values(api)) mock.mockReset().mockResolvedValue(undefined);
  api.getNotificationPreferences.mockResolvedValue(PREFERENCES);
});

describe('quiet hours and the daily limit', () => {
  const ok = {
    quietEnabled: 'on',
    quietFrom: '22:30',
    quietTo: '07:00',
    dailyLimit: '20',
    timeZone: 'Europe/Madrid',
  };

  it('sends the settings with the browser’s zone, parsed', async () => {
    expect(await notificationSettingsAction('es', idle, form(ok))).toEqual({
      status: 'success',
      message: `${SETTINGS}.saved`,
    });
    expect(api.patchNotificationPreferences).toHaveBeenCalledWith({
      settings: {
        quietEnabled: true,
        quietFrom: '22:30',
        quietTo: '07:00',
        dailyLimit: 20,
        timeZone: 'Europe/Madrid',
      },
    });
  });

  it('leaves the zone out when the browser sent none, and turns quiet hours off with an unticked box', async () => {
    await notificationSettingsAction('es', idle, form({ ...ok, quietEnabled: '', timeZone: '' }));
    const settings = api.patchNotificationPreferences.mock.calls[0]![0].settings;
    expect(settings.quietEnabled).toBe(false);
    expect(settings.timeZone).toBeUndefined();
  });

  it.each([
    ['a limit under 5', { dailyLimit: '4' }, 'dailyLimit', 'limitInvalid'],
    ['a limit over 100', { dailyLimit: '101' }, 'dailyLimit', 'limitInvalid'],
    ['a limit that is not a number', { dailyLimit: 'many' }, 'dailyLimit', 'limitInvalid'],
    ['a half number', { dailyLimit: '7.5' }, 'dailyLimit', 'limitInvalid'],
    ['a time that is not one', { quietFrom: '25:00' }, 'quietFrom', 'timeInvalid'],
    ['a missing time', { quietTo: '' }, 'quietTo', 'timeInvalid'],
  ])('refuses %s on its field, before the API', async (_name, change, field, message) => {
    const state = await notificationSettingsAction('es', idle, form({ ...ok, ...change }));
    expect(state).toEqual({ status: 'error', fieldErrors: { [field]: `${SETTINGS}.${message}` } });
    expect(api.patchNotificationPreferences).not.toHaveBeenCalled();
  });

  it('says quiet hours need the zone when the API refuses them (400), and the generic error otherwise', async () => {
    api.patchNotificationPreferences.mockRejectedValueOnce(new ApiError(400));
    expect((await notificationSettingsAction('es', idle, form(ok))).message).toBe(
      `${SETTINGS}.needsZone`,
    );
    api.patchNotificationPreferences.mockRejectedValueOnce(new ApiError(400));
    expect(
      (await notificationSettingsAction('es', idle, form({ ...ok, quietEnabled: '' }))).message,
    ).toBe(`${SETTINGS}.error`);
    api.patchNotificationPreferences.mockRejectedValueOnce(new ApiError(500));
    expect((await notificationSettingsAction('es', idle, form(ok))).message).toBe(
      `${SETTINGS}.error`,
    );
  });

  it('goes to sign in when the session ended', async () => {
    api.patchNotificationPreferences.mockRejectedValue(new ApiError(401));
    await expect(notificationSettingsAction('es', idle, form(ok))).rejects.toThrow(
      'REDIRECT /es/login',
    );
  });
});

describe('the switches of one app’s kinds', () => {
  it('sends the centre and push of every kind of that app, and only that app', async () => {
    const state = await notificationKindsAction(
      'es',
      'CRUISING',
      idle,
      form({ 'centre:MESSAGE': 'on', 'push:MESSAGE': 'on', 'centre:VISITS': 'on' }),
    );
    expect(state.status).toBe('success');
    const sent = api.patchNotificationPreferences.mock.calls[0]![0].kinds;
    expect(sent).toEqual([
      { app: 'CRUISING', kind: 'MESSAGE', centre: true, push: true },
      // Visits never push: no push value goes out, so the API never hears "push: true" for them.
      { app: 'CRUISING', kind: 'VISITS', centre: true },
      // A mandatory kind's centre switch is disabled in the form: it is never sent (the API
      // refuses centre: false for it), and its push switch is still the person's.
      { app: 'CRUISING', kind: 'SPOT_PUBLISHED', push: false },
    ]);
    expect(JSON.stringify(sent)).not.toContain('SWIPE');
  });

  it('never sends a kind the page has no switch for, so a save cannot turn it off', async () => {
    await notificationKindsAction('es', 'SWIPE', idle, form({ 'centre:MATCH': 'on' }));
    const sent = api.patchNotificationPreferences.mock.calls[0]![0].kinds;
    expect(sent).toEqual([{ app: 'SWIPE', kind: 'MATCH', centre: true, push: false }]);
    expect(JSON.stringify(sent)).not.toContain('INCOMING_CALL');
  });

  it('refuses an app that is none of the three, before reading or writing anything', async () => {
    for (const app of ['admin', 'cruising', '']) {
      expect((await notificationKindsAction('es', app, idle, form())).status).toBe('error');
    }
    expect(api.getNotificationPreferences).not.toHaveBeenCalled();
    expect(api.patchNotificationPreferences).not.toHaveBeenCalled();
  });

  it('says the generic error when the API refuses', async () => {
    api.patchNotificationPreferences.mockRejectedValue(new ApiError(400));
    expect(await notificationKindsAction('es', 'SWIPE', idle, form())).toEqual({
      status: 'error',
      message: `${SETTINGS}.error`,
    });
  });
});

describe('an app’s push switch', () => {
  it('can only be turned off from here: the patch is { pushOn: false } for that app alone', async () => {
    expect((await appPushOffAction('es', 'SWIPE', idle, form())).status).toBe('success');
    expect(api.patchNotificationPreferences).toHaveBeenCalledWith({
      apps: { SWIPE: { pushOn: false } },
    });
    // No kind choice is touched by turning an app off.
    expect(api.patchNotificationPreferences.mock.calls[0]![0]).not.toHaveProperty('kinds');
  });

  it('refuses an unknown app without calling the API', async () => {
    expect((await appPushOffAction('es', 'ADMIN', idle, form())).status).toBe('error');
    expect(api.patchNotificationPreferences).not.toHaveBeenCalled();
  });
});

describe('removing a device', () => {
  it('deletes that device by its id', async () => {
    expect((await removeDeviceAction('es', ID, idle, form())).status).toBe('success');
    expect(api.removePushDevice).toHaveBeenCalledWith(ID);
  });

  it('refuses what is not an id, and says an error when the API fails', async () => {
    expect((await removeDeviceAction('es', '../push', idle, form())).status).toBe('error');
    expect(api.removePushDevice).not.toHaveBeenCalled();
    api.removePushDevice.mockRejectedValue(new ApiError(500));
    expect((await removeDeviceAction('es', ID, idle, form())).message).toBe(`${SETTINGS}.error`);
  });
});

describe('Cruising’s emails on the same page', () => {
  it('never sends favoriteAlerts any more: the per-kind push switches own it', async () => {
    await cruisingNotificationsAction('es', idle, form({ emailAlerts: 'on' }));
    expect(api.updateCruisingProfile).toHaveBeenCalledWith({
      emailAlerts: true,
      favoriteEmails: false,
    });
  });
});

describe('the whole page saved with one button', () => {
  function page(fields: [string, string][]): FormData {
    const data = new FormData();
    for (const [key, value] of fields) data.append(key, value);
    return data;
  }
  const ALL: [string, string][] = [
    ['part', 'settings'],
    ['part', 'kinds:CRUISING'],
    ['part', 'kinds:SWIPE'],
    ['part', 'cruising'],
    ['settings/quietFrom', '22:00'],
    ['settings/quietTo', '07:00'],
    ['settings/dailyLimit', '20'],
    ['kinds:CRUISING/centre:MESSAGE', 'on'],
    ['kinds:CRUISING/push:MESSAGE', 'on'],
    ['kinds:SWIPE/centre:MATCH', 'on'],
    ['cruising/emailAlerts', 'on'],
    ['cruising/showVisitsShown', 'on'],
  ];

  it('splits it into the parts the API always had, and each gets only its own fields', async () => {
    const state = await accountNotificationsAction('es', idle, page(ALL));
    expect(state).toEqual({ status: 'success', message: `${SETTINGS}.saved` });
    const patches = api.patchNotificationPreferences.mock.calls.map((call) => call[0]);
    expect(patches[0]).toEqual({
      settings: { quietEnabled: false, quietFrom: '22:00', quietTo: '07:00', dailyLimit: 20 },
    });
    expect(patches[1].kinds.map((k: { app: string }) => k.app)).toEqual([
      'CRUISING',
      'CRUISING',
      'CRUISING',
    ]);
    expect(patches[1].kinds[0]).toEqual({
      app: 'CRUISING',
      kind: 'MESSAGE',
      centre: true,
      push: true,
    });
    expect(patches[2].kinds).toEqual([{ app: 'SWIPE', kind: 'MATCH', centre: true, push: false }]);
    expect(api.updateCruisingProfile).toHaveBeenCalledWith({
      emailAlerts: true,
      favoriteEmails: false,
    });
    expect(api.setCruisingVisits).toHaveBeenCalledWith(false);
  });

  it('leaves "show my visits" alone when the page could not read it and so did not show it', async () => {
    const without = ALL.filter(([key]) => key !== 'cruising/showVisitsShown');
    expect((await accountNotificationsAction('es', idle, page(without))).status).toBe('success');
    expect(api.updateCruisingProfile).toHaveBeenCalled();
    expect(api.setCruisingVisits).not.toHaveBeenCalled();
  });

  it('writes only the parts the page carried: with the centre unread, only the emails', async () => {
    const emailsOnly = page([
      ['part', 'cruising'],
      ['cruising/emailAlerts', 'on'],
    ]);
    expect((await accountNotificationsAction('es', idle, emailsOnly)).status).toBe('success');
    expect(api.patchNotificationPreferences).not.toHaveBeenCalled();
  });

  it('writes nothing when the quiet hours are refused, and names the field as the form does', async () => {
    const bad = ALL.map(([key, value]): [string, string] =>
      key === 'settings/dailyLimit' ? [key, '500'] : [key, value],
    );
    const state = await accountNotificationsAction('es', idle, page(bad));
    expect(state.status).toBe('error');
    expect(state.fieldErrors).toEqual({ 'settings/dailyLimit': `${SETTINGS}.limitInvalid` });
    // What was typed comes back, so the form keeps it.
    expect(state.values?.['settings/dailyLimit']).toBe('500');
    expect(api.patchNotificationPreferences).not.toHaveBeenCalled();
    expect(api.updateCruisingProfile).not.toHaveBeenCalled();
  });

  it('stops at the first part the API refuses and says so', async () => {
    api.patchNotificationPreferences
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new ApiError(500));
    const state = await accountNotificationsAction('es', idle, page(ALL));
    expect(state).toMatchObject({ status: 'error', message: `${SETTINGS}.error` });
    expect(api.updateCruisingProfile).not.toHaveBeenCalled();
  });

  it('does nothing for a part the form did not name', async () => {
    await accountNotificationsAction('es', idle, page([['cruising/emailAlerts', 'on']]));
    expect(api.updateCruisingProfile).not.toHaveBeenCalled();
    expect(api.patchNotificationPreferences).not.toHaveBeenCalled();
  });
});
