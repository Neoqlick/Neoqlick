import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { NotificationPreferences } from '@/lib/api/notifications';

vi.mock('next-intl/server', () => ({
  getTranslations: async ({ namespace }: { namespace: string }) =>
    Object.assign(
      (key: string, values?: Record<string, string>) =>
        values ? `${key}(${Object.values(values).join(',')})` : key,
      { namespace },
    ),
}));
vi.mock('@/app/[locale]/account/actions', () => ({ accountNotificationsAction: vi.fn() }));
vi.mock('@/components/app/ActionForm', async () => {
  const react = await import('react');
  const { Switch } = await import('@/components/ui/Switch');
  return {
    ActionForm: ({ children }: { children: React.ReactNode }) =>
      react.createElement('form', null, children),
    FormCheckbox: (props: { name: string }) =>
      react.createElement('input', { type: 'checkbox', name: props.name }),
    FormInput: (props: { name: string }) => react.createElement('input', { name: props.name }),
    FormMessage: () => null,
    FormSwitch: Switch,
  };
});
vi.mock('@/components/ui/SubmitButton', () => ({
  SubmitButton: ({ children }: { children: React.ReactNode }) => (
    <button type="submit">{children}</button>
  ),
}));
vi.mock('./TimeZoneField', () => ({ TimeZoneField: () => null }));

import { NotificationsMatrix } from './NotificationsMatrix';

const preferences: NotificationPreferences = {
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
    { app: 'SWIPE', kind: 'LOVED', centre: false, push: false, mandatory: false },
  ],
};

async function render() {
  return renderToStaticMarkup(
    await NotificationsMatrix({
      locale: 'es',
      preferences,
      apps: ['CRUISING', 'SWIPE'],
      emails: {
        cruising: { emailAlerts: true, favoriteEmails: false, showVisits: false },
        swipe: null,
      },
    }),
  ).replace(/_([a-zA-Z]+)_[0-9a-f]{6}/g, '$1');
}

describe('the notification matrix without what the API did not answer', () => {
  it('still offers the emails, says the alerts could not load, and carries no centre part', async () => {
    const html = await NotificationsMatrix({
      locale: 'es',
      preferences: null,
      apps: [],
      emails: {
        cruising: { emailAlerts: true, favoriteEmails: false, showVisits: null },
        swipe: { emailAlerts: true },
      },
    });
    const out = renderToStaticMarkup(html).replace(/_([a-zA-Z]+)_[0-9a-f]{6}/g, '$1');
    expect(out).toContain('loadError');
    expect(out).toContain('name="part" value="cruising"');
    expect(out).toContain('name="part" value="swipe"');
    expect(out).not.toContain('value="settings"');
    expect(out).not.toContain('<table');
    expect(out).not.toContain('centre-quiet');
    // Visits could not be read: no switch for them, and no marker that would write them back.
    expect(out).not.toContain('cruising/showVisits');
    expect(out.match(/type="submit"/g)).toHaveLength(1);
  });
});

describe('the notification matrix', () => {
  it('marks the visits switch as shown, so a save writes it', async () => {
    const html = await render();
    expect(html).toContain('name="cruising/showVisitsShown"');
  });

  it('is one form with one save button, whatever the number of apps', async () => {
    const html = await render();
    expect(html.match(/<form/g)).toHaveLength(1);
    expect(html.match(/type="submit"/g)).toHaveLength(1);
  });

  it('has a table per app with a row per event and two columns, Centre and Push', async () => {
    const html = await render();
    expect(html.match(/<table/g)).toHaveLength(2);
    expect(html.match(/<th scope="col">centreColumn<\/th>/g)).toHaveLength(2);
    expect(html.match(/<th scope="col">pushColumn<\/th>/g)).toHaveLength(2);
    expect(html.match(/<th scope="row"/g)).toHaveLength(5);
  });

  it('names the parts it carries, for the action to split', async () => {
    const html = await render();
    for (const part of ['settings', 'kinds:CRUISING', 'kinds:SWIPE', 'cruising']) {
      expect(html).toContain(`name="part" value="${part}"`);
    }
    expect(html).not.toContain('value="swipe"');
    expect(html).not.toContain('kinds:VIDEOCHAT');
  });

  it('locks a mandatory centre switch, with its reason, and sends no value for it', async () => {
    const html = await render();
    expect(html).toContain('reasonRequired');
    expect(html).not.toContain('name="kinds:CRUISING/centre:SPOT_PUBLISHED"');
    expect(html).toContain('name="kinds:CRUISING/centre:MESSAGE"');
  });

  it('locks the push switches of an app whose push is off, with the reason, and keeps what was saved', async () => {
    const html = await render();
    expect(html.match(/reasonPushOff/g)).toHaveLength(2);
    // The saved "on" goes back as it was; the saved "off" sends nothing (absent is off).
    expect(html).toContain('<input type="hidden" name="kinds:SWIPE/push:MATCH" value="on"/>');
    expect(html).not.toContain('kinds:SWIPE/push:LOVED');
    // Cruising's push is on: its switches are the person's.
    expect(html).toContain('name="kinds:CRUISING/push:MESSAGE"');
  });

  it('shows an event that never pushes as a dash with its words for a screen reader', async () => {
    const html = await render();
    expect(html).toContain('reasonNoPush');
    expect(html).not.toContain('push:VISITS');
  });
});
