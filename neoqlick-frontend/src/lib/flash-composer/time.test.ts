import { describe, expect, it } from 'vitest';
import { formatTime } from './time';

describe('formatTime', () => {
  const afternoon = new Date(2026, 11, 21, 14, 5);

  it('writes the hour and minute as the page’s language does', () => {
    expect(formatTime(afternoon, 'de')).toMatch(/^14:05$/);
    expect(formatTime(afternoon, 'es')).toMatch(/^14:05$/);
    expect(formatTime(afternoon, 'en')).toMatch(/^2:05\s?PM$/i);
  });

  it('writes Brazilian Portuguese’s own tag without failing', () => {
    expect(formatTime(afternoon, 'pt-br')).toMatch(/14:05/);
  });

  it('falls back to English for a tag the browser rejects', () => {
    expect(formatTime(afternoon, 'not a locale')).toMatch(/2:05/);
  });
});
