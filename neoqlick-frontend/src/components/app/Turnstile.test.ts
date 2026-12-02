import { describe, expect, it } from 'vitest';
import { turnstileSize } from './Turnstile';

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
