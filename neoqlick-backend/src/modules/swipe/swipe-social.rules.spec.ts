import { describe, expect, it } from 'vitest';
import {
  SOCIAL_STAGES,
  higherStage,
  lowerStage,
  needsLaunchOk,
  nowCityId,
  stageAllows,
  stageRank,
} from './swipe-social.rules.js';

const who = (admin: boolean, invited: boolean) => ({ admin, invited });

describe('stages', () => {
  it('are ordered OFF < TEAM < INVITED < EVERYONE', () => {
    expect(SOCIAL_STAGES.map(stageRank)).toEqual([0, 1, 2, 3]);
  });

  it('take the lower and the higher of two', () => {
    expect(lowerStage('EVERYONE', 'TEAM')).toBe('TEAM');
    expect(lowerStage('OFF', 'EVERYONE')).toBe('OFF');
    expect(higherStage('INVITED', 'TEAM')).toBe('INVITED');
    expect(lowerStage('TEAM', 'TEAM')).toBe('TEAM');
  });

  it('let in exactly who the spec says', () => {
    for (const [admin, invited] of [
      [false, false],
      [false, true],
      [true, false],
      [true, true],
    ] as const) {
      expect(stageAllows('OFF', who(admin, invited))).toBe(false);
      expect(stageAllows('TEAM', who(admin, invited))).toBe(admin);
      expect(stageAllows('INVITED', who(admin, invited))).toBe(admin || invited);
      expect(stageAllows('EVERYONE', who(admin, invited))).toBe(true);
    }
  });

  it('need the owner confirmation only from INVITED', () => {
    expect(SOCIAL_STAGES.filter(needsLaunchOk)).toEqual(['INVITED', 'EVERYONE']);
  });
});

describe('Now city ids', () => {
  it('are the country and the slug', () => {
    expect(nowCityId('ES', 'Málaga')).toBe('ES-malaga');
    expect(nowCityId('MX', '  Ciudad de México ')).toBe('MX-ciudad-de-mexico');
  });

  it('are null for a name with no letters or digits', () => {
    expect(nowCityId('ES', '!!!')).toBeNull();
  });
});
