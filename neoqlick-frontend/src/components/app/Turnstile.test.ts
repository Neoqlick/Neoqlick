import { describe, expect, it } from 'vitest';
import { turnstileSize, turnstileTheme } from './Turnstile';

describe('turnstileSize', () => {
  it('uses the compact widget where the flexible one (300 px at least) would overflow', () => {
    expect(turnstileSize(230)).toBe('compact');
    expect(turnstileSize(299)).toBe('compact');
  });

  it('keeps the flexible widget when it fits, or when the width is not known yet', () => {
    expect(turnstileSize(300)).toBe('flexible');
    expect(turnstileSize(358)).toBe('flexible');
    expect(turnstileSize(0)).toBe('flexible');
  });
});

describe('turnstileTheme', () => {
  it("follows the page's chosen theme, else the browser's", () => {
    expect(turnstileTheme('dark')).toBe('dark');
    expect(turnstileTheme('light')).toBe('light');
    expect(turnstileTheme(undefined)).toBe('auto');
    expect(turnstileTheme('other')).toBe('auto');
  });
});
