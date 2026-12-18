import { describe, expect, it, vi } from 'vitest';
import { ProfileOpenableRegistry } from '../adult/profile-openable.js';
import type { PersonFacts } from './swipe-people.rules.js';
import { SwipeProfileOpenable } from './swipe-profile-openable.js';
import type { SwipeRepository } from './swipe.repository.js';

const NOW = new Date('2026-12-18T12:00:00Z');

function facts(over: Partial<PersonFacts> = {}): PersonFacts {
  return {
    owner: {
      id: 'target',
      isActive: true,
      verified: false,
      profile: {
        nickname: 'nick',
        gender: null,
        interests: [],
        bio: null,
        birthYear: 1990,
        country: null,
        termsVersion: null,
        suspendedAt: null,
        suspendedUntil: null,
      },
    },
    sharedSuspension: false,
    blocked: false,
    matchId: null,
    iReported: false,
    theyReported: false,
    loves: false,
    myVote: null,
    matched: false,
    photos: [{ id: 'p', ref: 'r', width: 1, height: 1 }],
    ...over,
  };
}

function build(page: PersonFacts) {
  const repository = {
    personFacts: vi.fn().mockResolvedValue(page),
    countMiss: vi.fn(),
  };
  const registry = new ProfileOpenableRegistry();
  const check = new SwipeProfileOpenable(repository as unknown as SwipeRepository, registry);
  check.onModuleInit();
  return { repository, registry, check };
}

describe('SwipeProfileOpenable', () => {
  it('is the page rule: a live photo, or a living match', async () => {
    expect(await build(facts()).check.profileOpenableBy('v', 'target', NOW)).toBe(true);
    expect(await build(facts({ photos: [] })).check.profileOpenableBy('v', 'target', NOW)).toBe(
      false,
    );
    expect(
      await build(facts({ photos: [], matchId: 'm' })).check.profileOpenableBy('v', 'target', NOW),
    ).toBe(true);
  });

  it.each([
    ['blocked', { blocked: true }],
    ['a shared suspension', { sharedSuspension: true }],
    ['reported by them', { theyReported: true }],
    ['reported by the viewer', { iReported: true }],
  ])('is false when %s', async (_label, over) => {
    const t = build(facts(over));
    expect(await t.check.profileOpenableBy('v', 'target', NOW)).toBe(false);
  });

  it('reads the facts of the target by id and counts no miss', async () => {
    const t = build(facts());
    await t.registry.openable('SWIPE', 'v', 'target', NOW);
    expect(t.repository.personFacts).toHaveBeenCalledWith('v', { id: 'target' }, NOW);
    expect(t.repository.countMiss).not.toHaveBeenCalled();
  });
});
