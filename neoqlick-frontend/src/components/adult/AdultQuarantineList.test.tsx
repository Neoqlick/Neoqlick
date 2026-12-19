import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdultQuarantineItem } from '@/lib/api/adult';

const state = vi.hoisted(() => ({ items: [] as unknown[] }));
vi.mock('next-intl/server', () => ({
  getTranslations:
    async ({ namespace }: { namespace: string }) =>
    (key: string, values?: Record<string, unknown>) =>
      `${namespace}.${key}${values && 'days' in values ? `:${String(values.days)}` : ''}`,
}));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('@/lib/api/adult', async (original) => ({
  ...(await original<object>()),
  listAdultQuarantine: async () => state.items,
}));
vi.mock('@/app/[locale]/admin/adult/actions', () => {
  const action = (name: string) =>
    Object.assign(async () => ({}), {
      bind: () => Object.assign(async () => ({}), { actionName: name }),
    });
  return {
    verificationAction: action('verification'),
    reportQuarantineAction: action('report'),
    holdQuarantineAction: action('hold'),
  };
});
vi.mock('@/components/app/ActionForm', () => ({
  ActionForm: ({ children, action }: { children: ReactNode; action: { actionName: string } }) => (
    <form data-action={action.actionName}>{children}</form>
  ),
  FormInput: ({ name }: { name: string }) => <input name={name} />,
}));
vi.mock('@/components/ui/SubmitButton', () => ({
  SubmitButton: ({ children, confirm }: { children: ReactNode; confirm?: string }) => (
    <button type="submit" data-confirm={confirm}>
      {children}
    </button>
  ),
}));

import { AdultQuarantineList, daysLeft } from './AdultQuarantineList';

const DAY = 86_400_000;
const row = (extra: Partial<AdultQuarantineItem> = {}): AdultQuarantineItem => ({
  id: 'q1',
  state: 'QUARANTINED',
  userId: 'u1',
  sourceApp: 'VIDEOCHAT',
  createdAt: '2026-12-19T10:00:00Z',
  deleteAfter: new Date(Date.now() + 10.5 * DAY).toISOString(),
  suspendedAt: '2026-12-19T10:05:00Z',
  reportedAt: null,
  authorityRef: null,
  holdUntil: null,
  unfinished: false,
  ...extra,
});
const render = async () => renderToStaticMarkup(await AdultQuarantineList({ locale: 'es' }));

beforeEach(() => {
  state.items = [];
});

describe('the held and quarantined photos', () => {
  it('says when there are none', async () => {
    expect(await render()).toContain('AdminAdult.quarantine.empty');
  });

  it('shows metadata only: no image, no link to a file', async () => {
    state.items = [row(), row({ id: 'q2', state: 'DECISION_HOLD', suspendedAt: null })];
    const html = await render();
    expect(html).not.toContain('<img');
    expect(html).not.toMatch(/\/file|verification\/|<a [^>]*\.(webp|jpg|png)/);
    expect(html).toContain('href="/admin/adult/users/u1"');
  });

  it('counts the days left, rounded up, never below zero', () => {
    expect(daysLeft(new Date(Date.now() + 10.5 * DAY).toISOString())).toBe(11);
    expect(daysLeft(new Date(Date.now() - DAY).toISOString())).toBe(0);
    expect(daysLeft('2026-12-20T00:00:00Z', Date.parse('2026-12-19T00:00:00Z'))).toBe(1);
  });

  it('offers the report and the hold only for a quarantined photo', async () => {
    state.items = [row()];
    const html = await render();
    expect(html).toContain('data-action="report"');
    expect(html).toContain('data-action="hold"');
    expect(html).toContain('name="authorityRef"');
    expect(html).toContain('name="holdUntil"');
    expect(html).toContain('name="note"');
    expect(html).not.toContain('data-action="verification"');
    expect(html).toContain('AdminAdult.quarantine.notReported');
  });

  it('offers "possible minor", with its confirmation, only for a photo held 24 hours', async () => {
    state.items = [row({ state: 'DECISION_HOLD', suspendedAt: null })];
    const html = await render();
    expect(html).toContain('data-action="verification"');
    expect(html).toContain('data-confirm="AdminAdult.quarantine.minorConfirm"');
    expect(html).not.toContain('data-action="report"');
    expect(html).not.toContain('data-action="hold"');
  });

  it('says where the report and the suspension stand', async () => {
    state.items = [row({ reportedAt: '2026-12-19T12:00:00Z', authorityRef: 'REF-9' })];
    const html = await render();
    expect(html).toContain('AdminAdult.quarantine.reported');
    expect(html).not.toContain('AdminAdult.quarantine.notReported');
    expect(html).toContain('AdminAdult.quarantine.suspended');
  });

  it('says that a case stopped halfway is to be finished', async () => {
    state.items = [row({ unfinished: true, suspendedAt: null })];
    const html = await render();
    expect(html).toContain('AdminAdult.quarantine.unfinished');
    expect(html).toContain('AdminAdult.quarantine.notSuspended');
    state.items = [row()];
    expect(await render()).not.toContain('AdminAdult.quarantine.unfinished');
  });
});
