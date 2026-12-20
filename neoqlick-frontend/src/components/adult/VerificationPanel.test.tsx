import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { AdultApp } from '@/lib/adult';
import type { AdultVerification } from '@/lib/api/adult';

vi.mock('next-intl/server', () => ({
  getTranslations:
    async ({ namespace }: { namespace: string }) =>
    (key: string, values?: Record<string, unknown>) =>
      `${namespace}.${key}${values ? `~${JSON.stringify(values)}` : ''}`,
}));
vi.mock('./VerificationActions', () => ({
  VerificationActions: ({
    canSend,
    canWithdraw,
    labels,
  }: {
    canSend: boolean;
    canWithdraw: boolean;
    labels: { send: string };
  }) => (
    <div data-send={String(canSend)} data-withdraw={String(canWithdraw)} data-label={labels.send} />
  ),
}));

import { VerificationPanel } from './VerificationPanel';

const ok = async () => ({ ok: true as const });
const verification = (extra: Partial<AdultVerification>): AdultVerification => ({
  status: 'NONE',
  note: null,
  hasPhoto: false,
  method: null,
  sourceApp: null,
  verifiedAt: null,
  sentAt: null,
  ...extra,
});
const render = async (v: Partial<AdultVerification>, app: AdultApp = 'SWIPE') =>
  renderToStaticMarkup(
    await VerificationPanel({
      locale: 'es',
      app,
      verification: verification(v),
      send: ok,
      withdraw: ok,
      headingId: 'h',
    }),
  );

describe('the verification panel', () => {
  it.each([
    ['NONE', true, false],
    ['REJECTED', true, false],
    ['PENDING', false, true],
    ['APPROVED', false, true],
  ] as const)('%s: form %s, withdraw %s', async (status, send, withdraw) => {
    const html = await render({ status });
    expect(html).toContain(`Verification.status.${status}`);
    expect(html).toContain(`data-send="${send}"`);
    expect(html).toContain(`data-withdraw="${withdraw}"`);
    // The instructions are for who can send; the others read that it is shared.
    expect(html.includes('Verification.lead'), status).toBe(send);
    expect(html.includes('Verification.shared'), status).toBe(!send);
  });

  it('shows the note only when the photo was rejected', async () => {
    expect(await render({ status: 'REJECTED', note: 'Too dark' })).toContain('Too dark');
    expect(await render({ status: 'APPROVED', note: 'Too dark' })).not.toContain('Too dark');
  });

  it('says "send again" after a rejection', async () => {
    expect(await render({ status: 'REJECTED' })).toContain('data-label="Verification.sendAgain"');
    expect(await render({ status: 'NONE' })).toContain('data-label="Verification.send"');
  });

  it('shows the own photo only while the API says there is one, through the route of the app', async () => {
    expect(await render({ status: 'PENDING', hasPhoto: false })).not.toContain('<img');
    expect(await render({ status: 'PENDING', hasPhoto: true }, 'SWIPE')).toContain(
      'src="/es/swipe/img/verification"',
    );
    expect(await render({ status: 'PENDING', hasPhoto: true }, 'CRUISING')).toContain(
      'src="/es/cruising/verification-photo"',
    );
    expect(await render({ status: 'PENDING', hasPhoto: true }, 'VIDEOCHAT')).toContain(
      'src="/es/videochat/verification-photo"',
    );
  });

  it('says that the 7-day view is open only for an approved photo that can be seen', async () => {
    expect(await render({ status: 'APPROVED', hasPhoto: true })).toContain('Verification.copyOpen');
    expect(await render({ status: 'PENDING', hasPhoto: true })).not.toContain(
      'Verification.copyOpen',
    );
    expect(await render({ status: 'APPROVED', hasPhoto: false })).not.toContain(
      'Verification.copyOpen',
    );
  });
});
