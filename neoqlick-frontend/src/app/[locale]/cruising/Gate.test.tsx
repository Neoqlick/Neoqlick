import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const getMyTimer = vi.hoisted(() => vi.fn());
vi.mock('next-intl/server', () => ({
  getTranslations: async () => Object.assign((key: string) => key, { rich: (key: string) => key }),
}));
vi.mock('@/lib/api/cruising-safety', () => ({ getMyTimer, listTrustedContacts: vi.fn() }));
vi.mock('@/components/cruising/TimerPanel', () => ({ RunningTimer: () => <p>running timer</p> }));
vi.mock('@/components/app/ActionForm', () => ({
  ActionForm: () => <form aria-label="entry" />,
  FormCheckbox: () => null,
}));
vi.mock('@/components/ui/SubmitButton', () => ({ SubmitButton: () => null }));
vi.mock('@/i18n/navigation', () => ({ Link: () => null }));
vi.mock('./actions', () => ({ onboardAction: vi.fn() }));

import type { CruisingStatus } from '@/lib/api/cruising';
import { CruisingGate } from './Gate';

const status = (over: Partial<CruisingStatus>) =>
  ({
    onboarded: true,
    allowed: false,
    suspended: false,
    suspension: null,
    termsVersion: 'new',
    ...over,
  }) as CruisingStatus;
const html = async (over: Partial<CruisingStatus>) =>
  renderToStaticMarkup(await CruisingGate({ locale: 'en', status: status(over) }));

describe('CruisingGate', () => {
  beforeEach(() => {
    getMyTimer.mockReset();
  });

  it('lets someone end a running timer before accepting new terms', async () => {
    getMyTimer.mockResolvedValue({ endsAt: '2026-11-30T10:00:00Z' });
    const out = await html({});
    expect(out.indexOf('running timer')).toBeGreaterThan(-1);
    expect(out.indexOf('running timer')).toBeLessThan(out.indexOf('onboarding.title'));
  });

  it('and while suspended', async () => {
    getMyTimer.mockResolvedValue({ endsAt: '2026-11-30T10:00:00Z' });
    expect(await html({ suspended: true })).toContain('running timer');
  });

  it('gives a running timer the #timer anchor the safety emails link to, without JavaScript', async () => {
    getMyTimer.mockResolvedValue({ endsAt: '2026-11-30T10:00:00Z' });
    expect(await html({})).toContain('id="timer"');
    expect(await html({ suspended: true })).toContain('id="timer"');
    getMyTimer.mockResolvedValue(null);
    expect(await html({})).not.toContain('id="timer"');
  });

  it('shows the entry alone without a timer, also when the API refuses', async () => {
    getMyTimer.mockRejectedValue(new Error('403'));
    const out = await html({});
    expect(out).not.toContain('running timer');
    expect(out).toContain('onboarding.title');
  });

  it('does not ask the API when the person may go on', async () => {
    expect(await CruisingGate({ locale: 'en', status: status({ allowed: true }) })).toBeNull();
    expect(getMyTimer).not.toHaveBeenCalled();
  });
});
