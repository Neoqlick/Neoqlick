/**
 * The colour theme (architecture 10.5.1): `system` follows the browser's `prefers-color-scheme`,
 * `light` and `dark` are the person's own choice, kept in a host-only cookie the server reads, so
 * the page is never painted in the wrong theme. Pure helpers, safe for the server and the browser.
 */
import type { Viewport } from 'next';

export const THEME_COOKIE = 'neoqlick_theme';
export const THEMES = ['system', 'light', 'dark'] as const;
export type Theme = (typeof THEMES)[number];
export const DEFAULT_THEME: Theme = 'system';

/** One year, in seconds. */
const THEME_MAX_AGE = 60 * 60 * 24 * 365;

/** The cookie's value as a theme; anything else is `system`. */
export function parseTheme(value: unknown): Theme {
  return typeof value === 'string' && (THEMES as readonly string[]).includes(value)
    ? (value as Theme)
    : DEFAULT_THEME;
}

/** The `data-theme` of `<html>`: absent for `system`, which the stylesheet resolves. */
export function themeAttribute(theme: Theme): 'light' | 'dark' | undefined {
  return theme === 'system' ? undefined : theme;
}

/** The theme cookie's attributes: only the server reads it (the layout), so scripts never do. */
export function themeCookieOptions(secure: boolean) {
  return { httpOnly: true, secure, sameSite: 'lax', path: '/', maxAge: THEME_MAX_AGE } as const;
}

/** The browser's own chrome: white on light, night on dark. */
export const THEME_COLORS = { light: '#ffffff', dark: '#1a1033' } as const;

/**
 * The `theme-color` meta for a theme: one colour when the person chose, one per scheme when the
 * system decides.
 */
export function themeViewport(theme: Theme): Viewport {
  if (theme !== 'system') return { themeColor: THEME_COLORS[theme], colorScheme: theme };
  return {
    themeColor: [
      { media: '(prefers-color-scheme: light)', color: THEME_COLORS.light },
      { media: '(prefers-color-scheme: dark)', color: THEME_COLORS.dark },
    ],
    colorScheme: 'light dark',
  };
}
