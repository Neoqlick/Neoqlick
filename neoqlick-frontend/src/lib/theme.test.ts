import { describe, expect, it } from 'vitest';
import {
  parseTheme,
  THEME_COLORS,
  THEME_COOKIE,
  themeAttribute,
  themeCookieOptions,
  themeViewport,
} from './theme';

describe('parseTheme', () => {
  it.each(['system', 'light', 'dark'])('keeps %s', (value) => {
    expect(parseTheme(value)).toBe(value);
  });

  it.each([undefined, null, '', 'Dark', 'blue', 'auto', 42, {}])('reads %j as system', (value) => {
    expect(parseTheme(value)).toBe('system');
  });
});

describe('themeAttribute', () => {
  it('leaves <html> bare for the system, so the stylesheet follows prefers-color-scheme', () => {
    expect(themeAttribute('system')).toBeUndefined();
    expect(themeAttribute('light')).toBe('light');
    expect(themeAttribute('dark')).toBe('dark');
  });
});

describe('theme cookie', () => {
  it('is host-only, for a year, SameSite=Lax and carries the neoqlick prefix', () => {
    expect(THEME_COOKIE).toBe('neoqlick_theme');
    const options = themeCookieOptions(true);
    expect(options).toMatchObject({
      sameSite: 'lax',
      path: '/',
      maxAge: 31_536_000,
      secure: true,
      httpOnly: true,
    });
    // Host-only: no `domain`, so no other host of Neoqlick receives it.
    expect(options).not.toHaveProperty('domain');
    expect(themeCookieOptions(false).secure).toBe(false);
  });
});

describe('themeViewport', () => {
  it('gives the browser one colour per scheme while the system decides', () => {
    expect(themeViewport('system')).toEqual({
      themeColor: [
        { media: '(prefers-color-scheme: light)', color: THEME_COLORS.light },
        { media: '(prefers-color-scheme: dark)', color: THEME_COLORS.dark },
      ],
      colorScheme: 'light dark',
    });
  });

  it('gives one colour when the person chose', () => {
    expect(themeViewport('dark')).toEqual({ themeColor: '#1a1033', colorScheme: 'dark' });
    expect(themeViewport('light')).toEqual({ themeColor: '#ffffff', colorScheme: 'light' });
  });
});
