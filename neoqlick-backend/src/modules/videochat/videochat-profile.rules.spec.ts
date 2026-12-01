import { describe, expect, it } from 'vitest';
import { planSettingsPatch, type PatchableSettings } from './videochat-profile.rules.js';
import { settingsPatchSchema } from './videochat.schemas.js';

const stored: PatchableSettings = {
  nickname: null,
  seeking: ['MAN'],
  interests: ['music'],
  country: 'ES',
  language: 'es',
  sameCountryOnly: false,
  sameLanguageOnly: false,
  peakAlerts: false,
};

const parse = (body: unknown) => settingsPatchSchema.safeParse(body);
const plan = (body: unknown, row: PatchableSettings = stored, username: string | null = 'ana') => {
  const parsed = parse(body);
  if (!parsed.success) throw new Error('the body does not parse');
  return planSettingsPatch(row, parsed.data, username);
};

describe('PATCH /videochat/profile: the body (6.1)', () => {
  it('takes an empty body and every field alone, without a default', () => {
    expect(parse({}).data).toEqual({});
    expect(parse({ language: null }).data).toEqual({ language: null });
  });

  it.each([
    ['null seeking', { seeking: null }],
    ['null interests', { interests: null }],
    ['null booleans', { showName: null }],
    ['a bad language', { language: 'FR' }],
    ['six interests', { interests: ['music', 'art', 'books', 'food', 'tech', 'pets'] }],
    ['four genders', { seeking: ['MAN', 'WOMAN', 'NONBINARY', 'MAN'] }],
    ['gender', { gender: 'MAN' }],
    ['country', { country: 'ES' }],
    ['a nickname', { nickname: 'x' }],
    ['pushAlerts, which no row has', { pushAlerts: true }],
  ])('refuses %s', (_name, body) => {
    expect(parse(body).success).toBe(false);
  });
});

describe('PATCH /videochat/profile: the plan on the stored row', () => {
  it('writes only what differs', () => {
    expect(plan({ seeking: ['MAN'], language: 'es', peakAlerts: false })).toEqual({ data: {} });
    expect(plan({ peakAlerts: true, interests: [] })).toEqual({
      data: { peakAlerts: true, interests: [] },
    });
  });

  it('sameCountryOnly true needs the stored country', () => {
    expect(plan({ sameCountryOnly: true }, { ...stored, country: null })).toEqual({
      problem: { path: 'sameCountryOnly', message: expect.any(String) },
    });
    expect(plan({ sameCountryOnly: true })).toEqual({ data: { sameCountryOnly: true } });
  });

  it('a body that speaks of neither writes neither, whatever was stored', () => {
    const odd = { ...stored, language: null, sameLanguageOnly: true };
    expect(plan({}, odd)).toEqual({ data: {} });
  });

  it('sameLanguageOnly true needs the language the person ends with', () => {
    const none = { ...stored, language: null };
    expect(plan({ sameLanguageOnly: true }, none)).toMatchObject({
      problem: { path: 'sameLanguageOnly' },
    });
    expect(plan({ language: 'fr', sameLanguageOnly: true }, none)).toEqual({
      data: { language: 'fr', sameLanguageOnly: true },
    });
    expect(plan({ language: null, sameLanguageOnly: true })).toMatchObject({
      problem: { path: 'sameLanguageOnly' },
    });
  });

  it('clearing the language turns sameLanguageOnly off', () => {
    expect(plan({ language: null }, { ...stored, sameLanguageOnly: true })).toEqual({
      data: { language: null, sameLanguageOnly: false },
    });
  });

  it('showName writes the username read under the lock, or null, or says there is none', () => {
    expect(plan({ showName: true })).toEqual({ data: { nickname: 'ana' } });
    expect(plan({ showName: false }, { ...stored, nickname: 'ana' })).toEqual({
      data: { nickname: null },
    });
    expect(plan({ showName: true }, stored, null)).toEqual({ noUsername: true });
    expect(plan({ showName: false }, stored, null)).toEqual({ data: {} });
  });
});
