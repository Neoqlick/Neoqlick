import { describe, expect, it } from 'vitest';
import { planProfilePatch, type PatchableProfile } from './swipe-profile.rules.js';
import { profilePatchSchema } from './swipe.schemas.js';

const stored: PatchableProfile = {
  bio: 'old',
  seeking: ['MAN'],
  interests: ['music'],
  ageMin: 20,
  ageMax: 50,
  sameCountry: false,
  emailAlerts: true,
  blurPhotos: false,
  callsOn: true,
  keepArchive: true,
  country: 'ES',
};

const parse = (body: unknown) => profilePatchSchema.safeParse(body);
const plan = (body: unknown, row: PatchableProfile = stored) => {
  const parsed = parse(body);
  if (!parsed.success) throw new Error('the body does not parse');
  return planProfilePatch(row, parsed.data);
};

describe('PATCH /swipe/profile: the body', () => {
  it('takes an empty body and every field alone, without a default', () => {
    expect(parse({}).data).toEqual({});
    expect(parse({ blurPhotos: false }).data).toEqual({ blurPhotos: false });
  });

  it.each([
    ['null seeking', { seeking: null }],
    ['null interests', { interests: null }],
    ['null booleans', { sameCountry: null }],
    ['an age range by halves', { ageMin: 30 }],
    ['the other half', { ageMax: 30 }],
    ['an age range upside down', { ageMin: 40, ageMax: 30 }],
    ['gender', { gender: 'MAN' }],
    ['country', { country: 'ES' }],
    ['a name', { username: 'x' }],
    ['an unknown field', { nope: 1 }],
  ])('refuses %s', (_name, body) => {
    expect(parse(body).success).toBe(false);
  });

  it('puts the age issue on the missing half and on the minimum when upside down', () => {
    expect(parse({ ageMin: 30 }).error?.issues[0]?.path).toEqual(['ageMax']);
    expect(parse({ ageMax: 30 }).error?.issues[0]?.path).toEqual(['ageMin']);
    expect(parse({ ageMin: 40, ageMax: 30 }).error?.issues[0]?.path).toEqual(['ageMin']);
  });

  it('trims the sentence, turns blank into null and removes duplicates', () => {
    expect(parse({ bio: '  hi ' }).data?.bio).toBe('hi');
    expect(parse({ bio: '   ' }).data?.bio).toBeNull();
    expect(parse({ interests: ['art', 'art'] }).data?.interests).toEqual(['art']);
  });
});

describe('PATCH /swipe/profile: the plan on the stored row', () => {
  it('writes only what differs', () => {
    expect(plan({ bio: 'old', seeking: ['MAN'], emailAlerts: true })).toMatchObject({ data: {} });
    expect(plan({ bio: 'new', blurPhotos: true })).toMatchObject({
      data: { bio: 'new', blurPhotos: true },
    });
    expect(plan({ interests: [] })).toMatchObject({ data: { interests: [] } });
  });

  it("takes the person's own switch for calls, and writes it only when it changes", () => {
    expect(plan({ callsOn: false })).toMatchObject({ data: { callsOn: false } });
    expect(plan({ callsOn: true })).toMatchObject({ data: {} });
    expect(parse({ callsOn: 'no' }).success).toBe(false);
  });

  it('answers with the filters the person ends with, the stored ones for what is absent', () => {
    expect(plan({ seeking: ['WOMAN'] })).toMatchObject({
      filters: { seeking: ['WOMAN'], ageMin: 20, ageMax: 50, sameCountry: false },
    });
    expect(plan({ ageMin: 30, ageMax: 40, sameCountry: true })).toMatchObject({
      filters: { seeking: ['MAN'], ageMin: 30, ageMax: 40, sameCountry: true },
    });
  });

  it('sameCountry true needs the stored country, whatever else the body says', () => {
    expect(plan({ sameCountry: true, bio: 'x' }, { ...stored, country: null })).toEqual({
      problem: { path: 'sameCountry', message: expect.any(String) },
    });
    expect(plan({ sameCountry: false }, { ...stored, country: null })).toMatchObject({ data: {} });
    expect(plan({ sameCountry: true })).toMatchObject({ data: { sameCountry: true } });
  });
});
