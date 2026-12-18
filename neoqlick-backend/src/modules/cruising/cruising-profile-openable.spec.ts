import { describe, expect, it, vi } from 'vitest';
import { ProfileOpenableRegistry } from '../adult/profile-openable.js';
import { CruisingProfileOpenable } from './cruising-profile-openable.js';
import { memberPageOpen } from './cruising.rules.js';
import type { CruisingRepository } from './cruising.repository.js';

const NOW = new Date('2026-12-18T12:00:00Z');
const HOUR = 60 * 60 * 1000;
const profile = (over = {}) => ({
  userId: 'target',
  nickname: 'nick',
  suspendedAt: null,
  suspendedUntil: null,
  ...over,
});

describe('memberPageOpen', () => {
  it('needs a nickname, no suspension in force and no block either way', () => {
    expect(memberPageOpen(profile(), 'viewer', [], NOW)).toBe(true);
    expect(memberPageOpen(null, 'viewer', [], NOW)).toBe(false);
    expect(memberPageOpen(profile({ nickname: null }), 'viewer', [], NOW)).toBe(false);
    expect(memberPageOpen(profile(), 'viewer', ['target'], NOW)).toBe(false);
    const suspended = { suspendedAt: new Date(NOW.getTime() - HOUR) };
    expect(memberPageOpen(profile(suspended), 'viewer', [], NOW)).toBe(false);
    const over = { ...suspended, suspendedUntil: new Date(NOW.getTime() - 1) };
    expect(memberPageOpen(profile(over), 'viewer', [], NOW)).toBe(true);
  });
});

function build(state: { target?: object | null; hidden?: string[]; shared?: boolean }) {
  const repository = {
    findProfile: vi.fn().mockResolvedValue(state.target === undefined ? profile() : state.target),
    hiddenIds: vi.fn().mockResolvedValue(state.hidden ?? []),
    hasSharedSuspension: vi.fn().mockResolvedValue(state.shared ?? false),
    // Anything that would record a visit or write: it must never be touched.
    recordVisit: vi.fn(),
    countMiss: vi.fn(),
  };
  const registry = new ProfileOpenableRegistry();
  const check = new CruisingProfileOpenable(repository as unknown as CruisingRepository, registry);
  check.onModuleInit();
  return { repository, registry, check };
}

describe('CruisingProfileOpenable', () => {
  it('registers itself and answers like the page', async () => {
    const t = build({});
    expect(await t.registry.openable('CRUISING', 'viewer', 'target', NOW)).toBe(true);
  });

  it.each([
    ['a block', { hidden: ['target'] }],
    ['a shared suspension', { shared: true }],
    ['no profile', { target: null }],
  ])('is false with %s, after the same reads', async (_label, state) => {
    const t = build(state);
    expect(await t.check.profileOpenableBy('viewer', 'target', NOW)).toBe(false);
    expect(t.repository.findProfile).toHaveBeenCalledTimes(1);
    expect(t.repository.hiddenIds).toHaveBeenCalledTimes(1);
    expect(t.repository.hasSharedSuspension).toHaveBeenCalledTimes(1);
    expect(t.repository.recordVisit).not.toHaveBeenCalled();
  });
});
