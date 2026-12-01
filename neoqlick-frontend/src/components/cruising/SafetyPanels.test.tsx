import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const listTrustedContacts = vi.hoisted(() => vi.fn());

vi.mock('next-intl/server', () => ({
  getTranslations:
    async ({ namespace }: { namespace: string }) =>
    (key: string) =>
      `${namespace}.${key}`,
}));
vi.mock('@/app/[locale]/cruising/safety-actions', () => ({
  addContactAction: { bind: () => 'add-contact' },
  removeContactAction: { bind: () => 'remove-contact' },
  saveHealthAction: { bind: () => 'save-health' },
}));
vi.mock('@/lib/api/cruising-safety', () => ({ getMyHealth: vi.fn(), listTrustedContacts }));
vi.mock('@/components/app/LeaveGuard', () => ({
  LeaveGuard: ({ message }: { message: string }) => <i data-leave={message} />,
}));
vi.mock('@/components/app/ActionForm', () => ({
  ActionForm: ({ action, children }: { action: string; children: ReactNode }) => (
    <form data-action={action}>{children}</form>
  ),
  FormInput: ({ name }: { name: string }) => <input name={name} />,
  FormCheckbox: ({ name }: { name: string }) => <input type="checkbox" name={name} />,
  FormSelect: ({ name }: { name: string }) => <select name={name} aria-label={name} />,
}));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('./TimerPanel', () => ({ TimerPanel: () => <i data-timer /> }));

import { SafetyPanels } from './SafetyPanels';

async function render(): Promise<string> {
  return renderToStaticMarkup(
    await SafetyPanels({ locale: 'es', checkInSpot: null, part: 'safety' }),
  );
}

describe('the safety page’s trusted contacts', () => {
  beforeEach(() => {
    listTrustedContacts.mockReset();
    listTrustedContacts.mockResolvedValue([]);
  });

  it('guards the invitation’s form: an address half typed is not lost without a question', async () => {
    const form = (await render()).split('<form').find((part) => part.includes('add-contact'))!;
    expect(form).toContain('data-leave="Cruising.me.leave"');
    expect(form).toContain('name="email"');
  });

  it('has no form to guard at the limit', async () => {
    listTrustedContacts.mockResolvedValue([
      { id: '1', email: 'a@x.test', displayName: 'A', status: 'ACCEPTED' },
      { id: '2', email: 'b@x.test', displayName: 'B', status: 'PENDING' },
    ]);
    const out = await render();
    expect(out).not.toContain('add-contact');
    expect(out).not.toContain('data-leave');
  });
});
