import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { SWIPE_TERMS_VERSION } from '@/lib/swipe-terms';

vi.mock('next-intl/server', () => ({
  getTranslations: async () =>
    Object.assign((key: string) => key, {
      rich: (
        key: string,
        parts: Record<string, (chunks: string) => React.ReactNode>,
      ): React.ReactNode => [
        key,
        ...Object.entries(parts).map(([name, part]) => <span key={name}>{part(name)}</span>),
      ],
    }),
}));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('./actions', () => ({ onboardAction: vi.fn() }));
vi.mock('@/components/app/ActionForm', () => ({
  ActionForm: ({ children }: { children: React.ReactNode }) => <form>{children}</form>,
  FormCheckbox: ({ details, hint }: { details?: React.ReactNode; hint?: React.ReactNode }) => (
    <div>
      <p>{hint}</p>
      <details>{details}</details>
    </div>
  ),
}));
vi.mock('@/components/ui/SubmitButton', () => ({ SubmitButton: () => null }));

import { SwipeGate } from './Gate';

describe('the entry step of Swipe', () => {
  it("shows the website's own version of the rules, whatever version the API has", async () => {
    const status = { suspended: false, onboarded: false, termsVersion: 'the-api-version' };
    const out = renderToStaticMarkup(await SwipeGate({ locale: 'en', status: status as never }));
    expect(out).toContain(`name="termsVersion" value="${SWIPE_TERMS_VERSION}"`);
    expect(out).not.toContain('the-api-version');
  });

  it('shows the upload declaration before the person accepts', async () => {
    const status = { suspended: false, onboarded: false };
    const out = renderToStaticMarkup(await SwipeGate({ locale: 'en', status: status as never }));
    expect(out).toContain('rules.declaration');
  });

  it('says in view that Lives are recorded, for who accepted when they were not', async () => {
    const status = { suspended: false, onboarded: false };
    const out = renderToStaticMarkup(await SwipeGate({ locale: 'en', status: status as never }));
    expect(out).toContain('<p>rules.recording</p>');
    expect(out.indexOf('rules.recording')).toBeLessThan(out.indexOf('name="termsVersion"'));
  });

  it('keeps the way to withdraw consent in view and only the legal reference collapsed', async () => {
    const status = { suspended: false, onboarded: false };
    const out = renderToStaticMarkup(await SwipeGate({ locale: 'en', status: status as never }));
    expect(out).toContain('<p>onboarding.consentWithdraw</p>');
    expect(out).toContain('<details>onboarding.consentHint</details>');
  });

  it('tells how to report without accepting anything', async () => {
    const status = { suspended: false, onboarded: false };
    const out = renderToStaticMarkup(await SwipeGate({ locale: 'en', status: status as never }));
    expect(out).toContain('onboarding.reportWithout');
    expect(out).toContain('href="/swipe/takedown"');
    expect(out).toContain('mailto:hello@neoqlick.com');
  });
});
