import { describe, expect, it, vi } from 'vitest';

vi.mock('next-intl/server', () => ({ getTranslations: async () => (key: string) => key }));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('@/lib/auth/session', () => ({ requireUser: vi.fn() }));
vi.mock('@/lib/api/videochat', () => ({ getVideochatStatus: vi.fn() }));
vi.mock('@/lib/webapp-request', () => ({ appPath: async (path: string) => path }));
vi.mock('@/i18n/navigation', () => ({ Link: () => null }));

import { VideochatMeFrame } from './shell';

describe('VideochatMeFrame', () => {
  it('has to be told whether the rules were accepted: no page can forget the notice', () => {
    // The type is the test (`npm run typecheck`): a missing `accepted` is an error, so an
    // optional one makes the directive below unused, which is an error too.
    const frame = () =>
      // @ts-expect-error `accepted` is required
      VideochatMeFrame({ locale: 'es', section: 'profile', children: null });
    expect(frame).toBeTypeOf('function');
  });
});
