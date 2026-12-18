import { ConflictException, UnauthorizedException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppConfigService } from '../../config/app-config.service.js';
import type { LinkApp } from '../../generated/prisma/client.js';
import type { CruisingRepository } from '../cruising/cruising.repository.js';
import type { SwipeRepository } from '../swipe/swipe.repository.js';
import { SWIPE_TERMS_VERSION } from '../swipe/swipe.schemas.js';
import type { AdultLinkRepository } from './adult-link.repository.js';
import { AdultLinkService } from './adult-link.service.js';
import { LINKS_TEXT_VERSION, NO_VIEWER } from './adult-links.rules.js';
import type { AdultRepository } from './adult.repository.js';
import { ProfileOpenableRegistry, type ProfileOpenable } from './profile-openable.js';

const NOW = new Date('2026-12-18T12:00:00Z');
const HOUR = 60 * 60 * 1000;
const ME = 'me';
const THEM = 'them';
const CRUISING_TERMS = 'c-terms';

type Entry = {
  termsVersion: string;
  suspendedAt: Date | null;
  suspendedUntil: Date | null;
  name: string | null;
} | null;

const entry = (over: Partial<NonNullable<Entry>> = {}): Entry => ({
  termsVersion: CRUISING_TERMS,
  suspendedAt: null,
  suspendedUntil: null,
  name: 'name',
  ...over,
});

function build(
  state: {
    on?: LinkApp[];
    openable?: Partial<Record<LinkApp, boolean>>;
    entries?: Partial<Record<LinkApp, Entry>>;
    shared?: boolean;
    locked?: boolean;
  } = {},
) {
  const on = state.on ?? [];
  const checks = new Map<LinkApp, ReturnType<typeof vi.fn>>();
  const registry = new ProfileOpenableRegistry();
  for (const app of ['CRUISING', 'SWIPE'] as const) {
    const fn = vi.fn().mockResolvedValue(state.openable?.[app] ?? true);
    checks.set(app, fn);
    registry.register({ app, profileOpenableBy: fn } as ProfileOpenable);
  }
  const db = {
    $queryRaw: vi.fn().mockResolvedValue(state.locked === false ? [] : [{ id: ME }]),
  };
  const calls: string[] = [];
  const repository = {
    settingsOf: vi.fn().mockImplementation(() => {
      calls.push('settings');
      return Promise.resolve(
        on.map((app) => ({ app, enabledAt: new Date('2026-12-18T00:00:00Z'), textVersion: 'v' })),
      );
    }),
    transaction: vi.fn().mockImplementation((work: (db: unknown) => unknown) => work(db)),
    enable: vi.fn().mockResolvedValue(undefined),
    disable: vi.fn().mockResolvedValue(undefined),
  };
  const adult = { activeSuspension: vi.fn().mockResolvedValue(state.shared ? { id: 's' } : null) };
  const names = (label: string) =>
    vi.fn().mockImplementation(() => {
      calls.push(`name:${label}`);
      return Promise.resolve(new Map([[THEM, `${label}-${THEM}`]]));
    });
  const store = (app: LinkApp) => ({
    namesOf: names(app),
    entryOf: vi
      .fn()
      .mockResolvedValue(
        state.entries && app in state.entries ? state.entries[app] : entry({ name: `${app}-me` }),
      ),
  });
  const cruising = store('CRUISING');
  const swipe = store('SWIPE');
  const config = { cruisingTermsVersion: CRUISING_TERMS };
  const service = new AdultLinkService(
    repository as unknown as AdultLinkRepository,
    adult as unknown as AdultRepository,
    config as unknown as AppConfigService,
    registry,
    cruising as unknown as CruisingRepository,
    swipe as unknown as SwipeRepository,
  );
  return { service, repository, adult, db, checks, cruising, swipe, calls };
}

describe('AdultLinkService', () => {
  let t: ReturnType<typeof build>;

  describe('alsoOn', () => {
    it('shows the other app, with its name, when both switches are on and it is openable', async () => {
      t = build({ on: ['CRUISING', 'SWIPE'] });
      expect(await t.service.alsoOn('viewer', THEM, 'CRUISING', NOW)).toEqual([
        { app: 'SWIPE', nickname: `SWIPE-${THEM}` },
      ]);
      expect(t.checks.get('SWIPE')).toHaveBeenCalledWith('viewer', THEM, NOW);
    });

    it.each([
      ['nothing on', [] as LinkApp[], true],
      ['only the page app on', ['CRUISING'] as LinkApp[], true],
      ['only the other app on', ['SWIPE'] as LinkApp[], true],
      ['both on, other profile not openable', ['CRUISING', 'SWIPE'] as LinkApp[], false],
    ])('shows nothing with %s', async (_label, on, openable) => {
      t = build({ on, openable: { SWIPE: openable } });
      expect(await t.service.alsoOn('viewer', THEM, 'CRUISING', NOW)).toEqual([]);
    });

    it('reads the same things in the same order whatever the state', async () => {
      const states = [
        { on: [] as LinkApp[], openable: true },
        { on: ['CRUISING'] as LinkApp[], openable: false },
        { on: ['CRUISING', 'SWIPE'] as LinkApp[], openable: true },
        { on: ['CRUISING', 'SWIPE'] as LinkApp[], openable: false },
      ];
      const traces: string[][] = [];
      for (const state of states) {
        t = build({ on: state.on, openable: { SWIPE: state.openable } });
        await t.service.alsoOn('viewer', THEM, 'CRUISING', NOW);
        expect(t.repository.settingsOf).toHaveBeenCalledTimes(1);
        expect(t.checks.get('SWIPE')).toHaveBeenCalledTimes(1);
        expect(t.checks.get('CRUISING')).not.toHaveBeenCalled();
        expect(t.swipe.namesOf).toHaveBeenCalledTimes(1);
        traces.push(t.calls);
      }
      for (const trace of traces) expect(trace).toEqual(['settings', 'name:SWIPE']);
    });

    it('asks as a stranger on the own page, for both apps', async () => {
      t = build({ on: ['CRUISING', 'SWIPE'] });
      await t.service.alsoOn(ME, ME, 'SWIPE', NOW);
      expect(t.checks.get('CRUISING')).toHaveBeenCalledWith(NO_VIEWER, ME, NOW);
      expect(t.checks.get('SWIPE')).toHaveBeenCalledWith(NO_VIEWER, ME, NOW);
    });

    it('promises nothing on the own page when a stranger could not open it', async () => {
      t = build({ on: ['CRUISING', 'SWIPE'], openable: { SWIPE: false } });
      expect(await t.service.alsoOn(ME, ME, 'SWIPE', NOW)).toEqual([]);
    });
  });

  describe('view', () => {
    it('says shown only when both are on and a stranger could open both', async () => {
      t = build({ on: ['CRUISING', 'SWIPE'] });
      const view = await t.service.view(ME, NOW);
      expect(view.textVersion).toBe(LINKS_TEXT_VERSION);
      expect(view.apps.map((row) => [row.app, row.entered, row.enabled, row.shown])).toEqual([
        ['CRUISING', true, true, true],
        ['SWIPE', true, true, true],
      ]);
      t = build({ on: ['CRUISING', 'SWIPE'], openable: { CRUISING: false } });
      expect((await t.service.view(ME, NOW)).apps.map((row) => row.shown)).toEqual([false, false]);
      t = build({ on: ['CRUISING'] });
      expect((await t.service.view(ME, NOW)).apps.map((row) => row.shown)).toEqual([false, false]);
    });

    it('is not entered without a name there', async () => {
      t = build({ entries: { CRUISING: entry({ name: null }), SWIPE: null } });
      expect((await t.service.view(ME, NOW)).apps.map((row) => row.entered)).toEqual([
        false,
        false,
      ]);
    });
  });

  describe('enable', () => {
    it('writes the row inside the lock of the account', async () => {
      t = build();
      await t.service.enable(ME, 'CRUISING', LINKS_TEXT_VERSION, NOW);
      expect(t.db.$queryRaw).toHaveBeenCalledTimes(1);
      expect(t.repository.enable).toHaveBeenCalledWith(
        t.db,
        ME,
        'CRUISING',
        LINKS_TEXT_VERSION,
        NOW,
      );
    });

    it.each([undefined, '', '2020-01-01.1'])(
      'is LINKS_TEXT_CHANGED for the text %j, with nothing read or written',
      async (version) => {
        t = build();
        const error = await t.service.enable(ME, 'CRUISING', version, NOW).catch((e) => e);
        expect(error).toBeInstanceOf(ConflictException);
        expect(error.getResponse().code).toBe('LINKS_TEXT_CHANGED');
        expect(t.cruising.entryOf).not.toHaveBeenCalled();
        expect(t.repository.transaction).not.toHaveBeenCalled();
      },
    );

    it('is NOT_ENTERED before LINKS_UNAVAILABLE', async () => {
      t = build({ entries: { CRUISING: null }, shared: true });
      const error = await t.service.enable(ME, 'CRUISING', LINKS_TEXT_VERSION, NOW).catch((e) => e);
      expect(error.getResponse().code).toBe('NOT_ENTERED');
      t = build({ entries: { CRUISING: entry({ name: null }) } });
      const nameless = await t.service
        .enable(ME, 'CRUISING', LINKS_TEXT_VERSION, NOW)
        .catch((e) => e);
      expect(nameless.getResponse().code).toBe('NOT_ENTERED');
    });

    it.each([
      [
        'an own suspension',
        { entries: { CRUISING: entry({ suspendedAt: new Date(NOW.getTime() - HOUR) }) } },
      ],
      [
        'a timed suspension still running',
        {
          entries: {
            CRUISING: entry({
              suspendedAt: new Date(NOW.getTime() - HOUR),
              suspendedUntil: new Date(NOW.getTime() + HOUR),
            }),
          },
        },
      ],
      ['a shared suspension', { shared: true }],
      ['old terms', { entries: { CRUISING: entry({ termsVersion: 'old' }) } }],
    ])('is LINKS_UNAVAILABLE with %s, writing nothing', async (_label, state) => {
      t = build(state);
      const error = await t.service.enable(ME, 'CRUISING', LINKS_TEXT_VERSION, NOW).catch((e) => e);
      expect(error).toBeInstanceOf(ConflictException);
      expect(error.getResponse().code).toBe('LINKS_UNAVAILABLE');
      expect(t.repository.transaction).not.toHaveBeenCalled();
    });

    it('lets a suspension that is over go, and checks Swipe against its own terms', async () => {
      t = build({
        entries: {
          SWIPE: entry({
            termsVersion: SWIPE_TERMS_VERSION,
            suspendedAt: new Date(NOW.getTime() - 2 * HOUR),
            suspendedUntil: new Date(NOW.getTime() - HOUR),
          }),
        },
      });
      await t.service.enable(ME, 'SWIPE', LINKS_TEXT_VERSION, NOW);
      expect(t.repository.enable).toHaveBeenCalled();
    });

    it('is a 401 and writes nothing when the account is gone under the lock', async () => {
      t = build({ locked: false });
      await expect(
        t.service.enable(ME, 'CRUISING', LINKS_TEXT_VERSION, NOW),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(t.repository.enable).not.toHaveBeenCalled();
    });
  });

  describe('disable', () => {
    it('asks nothing and deletes the row, whatever the standing', async () => {
      t = build({
        shared: true,
        entries: { CRUISING: entry({ termsVersion: 'old', suspendedAt: NOW }), SWIPE: null },
      });
      await t.service.disable(ME, 'CRUISING');
      expect(t.repository.disable).toHaveBeenCalledWith(ME, 'CRUISING');
      expect(t.cruising.entryOf).not.toHaveBeenCalled();
      expect(t.adult.activeSuspension).not.toHaveBeenCalled();
      expect(t.repository.transaction).not.toHaveBeenCalled();
    });
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });
});

describe('ProfileOpenableRegistry', () => {
  it('answers false for an app that registered nothing and refuses a second check', async () => {
    const registry = new ProfileOpenableRegistry();
    expect(await registry.openable('SWIPE', 'a', 'b', NOW)).toBe(false);
    const check = { app: 'SWIPE', profileOpenableBy: vi.fn().mockResolvedValue(true) } as const;
    registry.register(check);
    expect(await registry.openable('SWIPE', 'a', 'b', NOW)).toBe(true);
    expect(() => registry.register(check)).toThrow('already registered');
  });
});
