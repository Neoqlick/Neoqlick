import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const requireUser = vi.hoisted(() => vi.fn());
const getCruisingStatus = vi.hoisted(() => vi.fn());
const gate = vi.hoisted(() => vi.fn());
const redirect = vi.hoisted(() =>
  vi.fn((to: string) => {
    throw new Error(`redirect:${to}`);
  }),
);
vi.mock('next-intl/server', () => ({
  getTranslations: async () => (key: string) => key,
}));
vi.mock('next/navigation', () => ({ redirect }));
vi.mock('@/lib/auth/session', () => ({ requireUser }));
vi.mock('@/lib/api/cruising', () => ({ getCruisingStatus }));
vi.mock('@/lib/webapp-request', () => ({ appPath: async (path: string) => path }));
vi.mock('../Gate', () => ({ CruisingGate: gate }));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children, ...rest }: React.ComponentProps<'a'> & { href: string }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

import type { CruisingStatus } from '@/lib/api/cruising';
import { loadMe, MeFrame } from './shell';

const params = Promise.resolve({ locale: 'es' });
const status = (nickname: string | null) =>
  ({ allowed: true, suspended: false, profile: { nickname } }) as unknown as CruisingStatus;

describe('the pages of /me', () => {
  beforeEach(() => {
    requireUser.mockReset();
    getCruisingStatus.mockReset();
    gate.mockReset();
    redirect.mockClear();
    gate.mockResolvedValue(null);
  });

  it('ask for the account first, each page sending the person back to itself', async () => {
    getCruisingStatus.mockResolvedValue(status('ana'));
    await loadMe(params);
    await loadMe(params, 'safety');
    expect(requireUser).toHaveBeenNthCalledWith(1, 'es', '/es/cruising/me');
    expect(requireUser).toHaveBeenNthCalledWith(2, 'es', '/es/cruising/me/safety');
  });

  it('show Cruising’s gate (entry, suspension) instead of the page', async () => {
    getCruisingStatus.mockResolvedValue(status('ana'));
    gate.mockResolvedValue(<p>entry</p>);
    for (const section of [undefined, 'profile', 'privacy'] as const) {
      const context = await loadMe(params, section);
      expect(context.ok).toBe(false);
      expect(renderToStaticMarkup(context.ok ? null : context.gate)).toBe('<p>entry</p>');
    }
    expect(redirect).not.toHaveBeenCalled();
  });

  it('send someone without a username from the sections that need one to the overview', async () => {
    getCruisingStatus.mockResolvedValue(status(null));
    await expect(loadMe(params, 'media')).rejects.toThrow('redirect:/es/cruising/me');
    await expect(loadMe(params, 'verification')).rejects.toThrow('redirect:/es/cruising/me');
    for (const section of ['profile', 'notifications', 'safety', 'privacy'] as const) {
      expect((await loadMe(params, section)).ok).toBe(true);
    }
    expect((await loadMe(params)).ok).toBe(true);
  });

  it('lets an account with no Cruising profile at all see the overview and the open sections', async () => {
    getCruisingStatus.mockResolvedValue({ allowed: true, suspended: false, profile: null });
    expect((await loadMe(params)).ok).toBe(true);
    expect((await loadMe(params, 'safety')).ok).toBe(true);
    await expect(loadMe(params, 'media')).rejects.toThrow('redirect:/es/cruising/me');
  });

  it('let a member with a username into every section', async () => {
    getCruisingStatus.mockResolvedValue(status('ana'));
    for (const section of ['profile', 'media', 'verification', 'notifications'] as const) {
      expect((await loadMe(params, section)).ok).toBe(true);
    }
    expect(redirect).not.toHaveBeenCalled();
  });
});

describe('the frame of /me', () => {
  const frame = async (nickname: string | null, section?: 'safety') =>
    renderToStaticMarkup(
      await MeFrame({
        locale: 'es',
        status: status(nickname),
        section,
        title: 'Title',
        children: <p>content</p>,
      }),
    );

  it('links the overview and every section, marking the page the person is on', async () => {
    const out = await frame('ana', 'safety');
    for (const path of [
      '/cruising/me',
      ...['profile', 'media', 'verification'].map((s) => `/cruising/me/${s}`),
    ]) {
      expect(out).toContain(`href="${path}"`);
    }
    expect(out.match(/aria-current="page"/g)).toHaveLength(1);
    expect(out).toMatch(/<a href="\/cruising\/me\/safety" [^>]*aria-current="page"/);
    expect(out).toContain('<h1');
  });

  it('marks the overview on its own page', async () => {
    expect(await frame('ana')).toMatch(/<a href="\/cruising\/me" [^>]*aria-current="page"/);
  });

  it('leaves out the sections that need a username before there is one', async () => {
    const out = await frame(null);
    expect(out).not.toContain('/cruising/me/media');
    expect(out).not.toContain('/cruising/me/verification');
    expect(out).toContain('/cruising/me/safety');
  });
});
