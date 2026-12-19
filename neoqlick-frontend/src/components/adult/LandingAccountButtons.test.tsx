import type { ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { LandingAccountButtons } from './LandingAccountButtons';

// The app's navigation pulls in Next.js's router, which doesn't load under Vitest.
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children, ...props }: ComponentProps<'a'> & { href: string }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

describe('LandingAccountButtons', () => {
  it('puts "Create account" first and primary, "Sign in" second and secondary', () => {
    const html = renderToStaticMarkup(
      <LandingAccountButtons
        registerLabel="Create an account"
        signInLabel="Sign in"
        registerHref="/register?next=%2Fen%2Fswipe%2Fdeck"
        signInHref="/login?next=%2Fen%2Fswipe%2Fdeck"
      />,
    );
    const links = [...html.matchAll(/<a href="([^"]+)" class="([^"]*)">([^<]+)<\/a>/g)];
    expect(links.map((l) => [l[1], l[3]])).toEqual([
      ['/register?next=%2Fen%2Fswipe%2Fdeck', 'Create an account'],
      ['/login?next=%2Fen%2Fswipe%2Fdeck', 'Sign in'],
    ]);
    expect(links[0]![2]).not.toMatch(/secondary/);
    expect(links[1]![2]).toMatch(/secondary/);
  });
});
