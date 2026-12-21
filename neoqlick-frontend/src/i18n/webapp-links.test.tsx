import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

const pushed = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }));
vi.mock('./intl-navigation', () => ({
  Link: ({ href, children }: { href: string | { pathname: string }; children: ReactNode }) => (
    <a href={typeof href === 'string' ? href : href.pathname}>{children}</a>
  ),
  useRouter: () => pushed,
}));

import { Link, useRouter, WebappProvider } from './webapp-links';

/** The address of a link written as a route, on a page whose host is (or is not) the app's own. */
function linkOn(app: string | null, href: string): string {
  const html = renderToStaticMarkup(
    <WebappProvider app={app}>
      <Link href={href}>x</Link>
    </WebappProvider>,
  );
  return /href="([^"]+)"/.exec(html)![1]!;
}

describe('links written as an app’s routes', () => {
  it('are short on the app’s own host', () => {
    expect(linkOn('swipe', '/swipe/deck')).toBe('/deck');
    expect(linkOn('swipe', '/swipe')).toBe('/');
  });

  it('stay whole on the app host, where the apps repeat names', () => {
    for (const href of ['/swipe/deck', '/cruising/me', '/videochat', '/videochat/me/search']) {
      expect(linkOn(null, href)).toBe(href);
    }
  });

  it('go the same way through the router', () => {
    function Go() {
      useRouter().push('/swipe/matches');
      return null;
    }
    for (const [app, address] of [
      ['swipe', '/matches'],
      [null, '/swipe/matches'],
    ] as const) {
      pushed.push.mockClear();
      renderToStaticMarkup(
        <WebappProvider app={app}>
          <Go />
        </WebappProvider>,
      );
      expect(pushed.push.mock.calls[0]![0]).toBe(address);
    }
  });
});
