import { describe, expect, it } from 'vitest';
import { PROTECTED_PATH } from './constants';

describe('the paths that need a session', () => {
  it.each(['en', 'es', 'fr', 'de', 'it', 'pt'])(
    'include the composer and My Flashes in %s',
    (l) => {
      expect(PROTECTED_PATH.test(`/${l}/swipe/create`)).toBe(true);
      expect(PROTECTED_PATH.test(`/${l}/swipe/my-flashes`)).toBe(true);
    },
  );

  it('leave the upload route to answer its own 401: the browser posts there, not a page', () => {
    expect(PROTECTED_PATH.test('/es/swipe/api/flash')).toBe(false);
  });
});
