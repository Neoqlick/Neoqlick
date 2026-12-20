import { describe, expect, it } from 'vitest';
import { routing } from '@/i18n/routing';
import { OPTIONAL_SESSION_PATH, PROTECTED_PATH } from './constants';

describe('the paths that need a session', () => {
  it.each(routing.locales)('include the composer and My Flashes in %s', (l) => {
    expect(PROTECTED_PATH.test(`/${l}/swipe/create`)).toBe(true);
    expect(PROTECTED_PATH.test(`/${l}/swipe/my-flashes`)).toBe(true);
  });

  it('include Brazilian Portuguese, and not a language that does not exist', () => {
    expect(PROTECTED_PATH.test('/pt-br/account')).toBe(true);
    expect(PROTECTED_PATH.test('/pt-br/cruising/messages')).toBe(true);
    expect(PROTECTED_PATH.test('/pt-BR/account')).toBe(false);
    expect(PROTECTED_PATH.test('/xx/account')).toBe(false);
  });

  it('leave the upload route to answer its own 401: the browser posts there, not a page', () => {
    expect(PROTECTED_PATH.test('/es/swipe/api/flash')).toBe(false);
  });
});

describe('the paths that refresh a session without asking for one', () => {
  it.each(routing.locales)('cover the apps in %s', (l) => {
    expect(OPTIONAL_SESSION_PATH.test(`/${l}/swipe`)).toBe(true);
    expect(OPTIONAL_SESSION_PATH.test(`/${l}/cruising/map`)).toBe(true);
    expect(OPTIONAL_SESSION_PATH.test(`/${l}/auth/authorize`)).toBe(true);
  });
});
