import { describe, expect, it } from 'vitest';
import { appsOf, signupAppOf, type UserWithUsage } from './account-kind.js';

function user(over: Partial<UserWithUsage> = {}) {
  return {
    role: 'CLIENT',
    signupApp: null,
    videochatProfile: null,
    swipeProfile: null,
    cruisingProfile: null,
    ...over,
  } as UserWithUsage;
}

describe('apps of an account', () => {
  it('lists the apps it has a profile in, in the order of WEBAPPS', () => {
    expect(
      appsOf(user({ cruisingProfile: { userId: 'u' }, videochatProfile: { userId: 'u' } })),
    ).toEqual(['videochat', 'cruising']);
  });

  it('counts the app it signed up from even without a profile', () => {
    expect(appsOf(user({ signupApp: 'swipe' }))).toEqual(['swipe']);
    expect(appsOf(user())).toEqual([]);
  });

  it('knows the sign-up app only when it is one of ours', () => {
    expect(signupAppOf({ signupApp: 'cruising' })).toBe('cruising');
    expect(signupAppOf({ signupApp: 'cloud' })).toBeNull();
    expect(signupAppOf({ signupApp: null })).toBeNull();
  });
});
