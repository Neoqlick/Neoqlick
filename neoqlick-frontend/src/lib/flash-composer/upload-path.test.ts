import { describe, expect, it } from 'vitest';
import { flashUploadPath } from './upload-path';

describe('the address of the upload', () => {
  it.each(['en', 'es', 'fr', 'de', 'it', 'pt'])('is the route folder itself in %s', (locale) => {
    expect(flashUploadPath(locale)).toBe(`/${locale}/swipe/api/flash`);
  });
});
