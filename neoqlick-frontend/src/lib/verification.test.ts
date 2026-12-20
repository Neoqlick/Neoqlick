import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { routing } from '@/i18n/routing';
import {
  uploadErrorKey,
  VERIFICATION_CONSENT_VERSION,
  VERIFICATION_PHOTO_ROUTE,
  type VerificationErrorKey,
} from './verification';

describe('uploadErrorKey', () => {
  it.each<[string, Parameters<typeof uploadErrorKey>[0], VerificationErrorKey]>([
    ['no consent', { status: 400, code: 'CONSENT_REQUIRED' }, 'consentMissing'],
    ['a refused photo', { status: 400, code: 'PHOTO_REFUSED' }, 'photoRefused'],
    ['a photo in use', { status: 400, code: 'PHOTO_ALREADY_USED' }, 'photoAlreadyUsed'],
    ['a file that is not an image', { status: 400 }, 'notImage'],
    ['another 400 code', { status: 400, code: 'SOMETHING' }, 'notImage'],
    ['no access to the app', { status: 403 }, 'notAllowed'],
    ['the rules not accepted', { status: 409, detail: 'Accept the rules first' }, 'rulesFirst'],
    ['the age not confirmed', { status: 409, detail: 'Confirm your age first' }, 'rulesFirst'],
    ['verified already', { status: 409, detail: 'You are verified already' }, 'alreadyVerified'],
    ['a photo waiting', { status: 409, detail: 'Your photo is waiting for the team' }, 'conflict'],
    ['a 409 with no detail', { status: 409 }, 'conflict'],
    ['too big', { status: 413 }, 'tooLarge'],
    ['too many today', { status: 429 }, 'tooManyToday'],
    ['the server down', { status: 500 }, 'error'],
  ])('maps %s', (_name, input, expected) => {
    expect(uploadErrorKey(input)).toBe(expected);
  });

  it('has a text for every key in the six languages', () => {
    const keys: VerificationErrorKey[] = [
      'noFile',
      'tooBig',
      'consentMissing',
      'notImage',
      'photoRefused',
      'photoAlreadyUsed',
      'notAllowed',
      'rulesFirst',
      'alreadyVerified',
      'conflict',
      'tooLarge',
      'tooManyToday',
      'error',
    ];
    for (const locale of routing.locales) {
      const messages = JSON.parse(
        readFileSync(new URL(`../messages/${locale}.json`, import.meta.url), 'utf8'),
      ) as { Verification: { errors: Record<string, string> } };
      for (const key of keys)
        expect(messages.Verification.errors[key], `${locale} ${key}`).toBeTruthy();
    }
  });
});

describe('the verification constants', () => {
  it("keeps the consent version equal to the API's", () => {
    const api = readFileSync(
      new URL('../../../neoqlick-backend/src/common/terms-versions.ts', import.meta.url),
      'utf8',
    );
    expect(api).toContain(
      `export const VERIFICATION_CONSENT_VERSION = '${VERIFICATION_CONSENT_VERSION}';`,
    );
  });

  it('has one photo route per app, each a folder the robots rules keep private', () => {
    const rules = readFileSync(new URL('./robots-rules.ts', import.meta.url), 'utf8');
    expect(VERIFICATION_PHOTO_ROUTE).toEqual({
      SWIPE: 'swipe/img/verification',
      CRUISING: 'cruising/verification-photo',
      VIDEOCHAT: 'videochat/verification-photo',
    });
    expect(rules).toContain("'verification-photo'");
    expect(rules).toContain("'img'");
  });
});
