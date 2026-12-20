import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdultPendingVerification } from '@/lib/api/adult';

const state = vi.hoisted(() => ({ items: [] as unknown[] }));
vi.mock('next-intl/server', () => ({
  getTranslations:
    async ({ namespace }: { namespace: string }) =>
    (key: string) =>
      `${namespace}.${key}`,
}));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('@/lib/api/adult', async (original) => ({
  ...(await original<object>()),
  listAdultVerifications: async () => state.items,
}));
vi.mock('@/app/[locale]/admin/adult/actions', () => ({
  verificationAction: Object.assign(async () => ({}), { bind: () => async () => ({}) }),
}));
vi.mock('@/components/app/ActionForm', () => ({
  ActionForm: ({ children }: { children: ReactNode }) => <form>{children}</form>,
  FormInput: ({ name }: { name: string }) => <input name={name} />,
}));
vi.mock('@/components/ui/SubmitButton', () => ({
  SubmitButton: ({
    children,
    value,
    confirm,
  }: {
    children: ReactNode;
    value?: string;
    confirm?: string;
  }) => (
    <button type="submit" value={value} data-confirm={confirm}>
      {children}
    </button>
  ),
}));

import { AdultVerificationQueue, publicPhotoSrc } from './AdultVerificationQueue';

const U = '0b1f5c2e-3a4d-4e6f-8a9b-0c1d2e3f4a5b';
const item = (extra: Partial<AdultPendingVerification> = {}): AdultPendingVerification => ({
  userId: U,
  name: 'Ana',
  email: 'ana@example.com',
  memberSince: '2026-01-01T00:00:00Z',
  names: { cruising: 'ana_c', username: 'ana' },
  method: 'BODY',
  verifiedName: null,
  sourceApp: 'SWIPE',
  sentAt: '2026-12-19T10:00:00Z',
  publicPhotos: [],
  ...extra,
});
const render = async () => renderToStaticMarkup(await AdultVerificationQueue({ locale: 'es' }));

beforeEach(() => {
  state.items = [];
});

describe('the shared verification queue', () => {
  it('says when there is nothing to review', async () => {
    expect(await render()).toContain('AdminAdult.queue.empty');
  });

  it('opens the photo only through the logged admin route, in the language of the page', async () => {
    state.items = [item()];
    expect(await render()).toContain(`src="/es/admin/adult/verification/${U}"`);
  });

  it('shows the public photos beside it (Swipe photos and Cruising files) and no more than the API sends', async () => {
    state.items = [
      item({
        publicPhotos: [
          { app: 'SWIPE', kind: 'photo', id: 'p1' },
          { app: 'CRUISING', kind: 'file', id: 'f1' },
        ],
      }),
    ];
    const html = await render();
    expect(html).toContain('src="/es/admin/swipe/img/photo/p1"');
    expect(html).toContain('src="/es/admin/cruising/media/file/f1"');
    expect(html).not.toContain('AdminAdult.queue.noPublic');
    expect(publicPhotoSrc('en', { app: 'SWIPE', kind: 'photo', id: 'x' })).toBe(
      '/en/admin/swipe/img/photo/x',
    );
  });

  it('says that having no public photos is not a reason to reject', async () => {
    state.items = [item()];
    expect(await render()).toContain('AdminAdult.queue.noPublic');
  });

  it('shows the review text for a new photo and the paper check only for an old one', async () => {
    state.items = [item()];
    const body = await render();
    expect(body).toContain('AdminAdult.queue.review');
    expect(body).not.toContain('AdminAdult.queue.paperCheck');
    state.items = [item({ method: 'PAPER', verifiedName: 'ana' })];
    const paper = await render();
    expect(paper).toContain('AdminAdult.queue.paperCheck');
    expect(paper).not.toContain('AdminAdult.queue.review');
  });

  it('has the three decisions, and only "possible minor" asks to confirm', async () => {
    state.items = [item()];
    const html = await render();
    expect(html).toMatch(/value="approve"[^>]*>AdminAdult.queue.approve/);
    expect(html).toMatch(/value="reject"[^>]*>AdminAdult.queue.reject/);
    expect(html).toMatch(
      /value="minor" data-confirm="AdminAdult.queue.minorConfirm">AdminAdult.queue.minor</,
    );
    expect(html.match(/data-confirm=/g)).toHaveLength(1);
    expect(html).toContain('name="note"');
  });
});
