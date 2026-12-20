import { describe, expect, it } from 'vitest';
import { flashUploadPath } from './upload-path';
import { routing } from '@/i18n/routing';

describe('the address of the upload', () => {
  it.each(routing.locales)('is the route folder itself in %s', (locale) => {
    expect(flashUploadPath(locale)).toBe(`/${locale}/swipe/api/flash`);
  });
});
