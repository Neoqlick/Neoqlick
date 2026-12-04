import { randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { SwipeProfile } from '../../generated/prisma/client.js';
import type { SwipeFlashLifeRepository } from './swipe-flash-life.repository.js';
import type { SwipeFlashViewRepository } from './swipe-flash-view.repository.js';
import { hashToken, newFlashToken, OPENS_PER_HOUR } from './swipe-flash-view.rules.js';
import { SwipeFlashViewService } from './swipe-flash-view.service.js';
import type { SwipeRepository } from './swipe.repository.js';
import { SWIPE_TERMS_VERSION } from './swipe.schemas.js';
import type { FlashStorage } from './swipe.storage.js';

const NOW = new Date('2026-12-02T12:00:00.000Z');
const ME = 'u-1';

const profile = (extra: Partial<SwipeProfile> = {}): SwipeProfile =>
  ({
    userId: ME,
    nickname: 'me',
    termsVersion: SWIPE_TERMS_VERSION,
    suspendedAt: null,
    suspendedUntil: null,
    seeking: [],
    ageMin: 18,
    ageMax: 99,
    sameCountry: false,
    country: null,
    ...extra,
  }) as SwipeProfile;

function build(
  options: {
    profile?: SwipeProfile | null;
    allowed?: boolean;
    own?: boolean;
    open?: unknown;
    closed?: unknown;
    head?: { viewerId: string; storageKey: string | null } | null;
    bytes?: Buffer | undefined;
    serve?: boolean | Error;
    react?: boolean;
    /** What `ownLiveKey` answers, one per call (the last one repeats). */
    ownKeys?: (string | null)[];
  } = {},
) {
  const calls: string[] = [];
  const ownKeys = [...(options.ownKeys ?? [null])];
  const views = {
    ownLiveKey: vi.fn(async () => {
      calls.push('ownKey');
      return (ownKeys.length > 1 ? ownKeys.shift() : ownKeys[0]) ?? null;
    }),
    isOwnLive: vi.fn(async () => options.own ?? false),
    open: vi.fn(async () => {
      calls.push('open');
      return options.open === undefined ? null : options.open;
    }),
    closed: vi.fn(async () => (options.closed === undefined ? null : options.closed)),
    tokenHead: vi.fn(async () => {
      calls.push('head');
      return options.head === undefined ? null : options.head;
    }),
    react: vi.fn(async () => {
      calls.push('react');
      return options.react ?? true;
    }),
    unreact: vi.fn(async () => {
      calls.push('unreact');
    }),
    serve: vi.fn(async () => {
      calls.push('serve');
      if (options.serve instanceof Error) throw options.serve;
      return options.serve ?? true;
    }),
  };
  const life = { viewerAllowed: vi.fn(async () => options.allowed ?? true) };
  const swipe = {
    findProfile: vi.fn(async () => (options.profile === undefined ? profile() : options.profile)),
  };
  const storage = {
    readAll: vi.fn(async () => {
      calls.push('read');
      return 'bytes' in options ? options.bytes : Buffer.from('file');
    }),
  };
  const service = new SwipeFlashViewService(
    views as unknown as SwipeFlashViewRepository,
    life as unknown as SwipeFlashLifeRepository,
    swipe as unknown as SwipeRepository,
    storage as unknown as FlashStorage,
  );
  return { service, views, life, swipe, storage, calls };
}

const rejects = (promise: Promise<unknown>) =>
  promise.then(
    () => ({ status: 200 as number | undefined, body: undefined as unknown }),
    (error: { status?: number; response?: unknown }) => ({
      status: error.status,
      body: error.response,
    }),
  );

describe('SwipeFlashViewService.open: the order of the answers', () => {
  const id = randomUUID();

  it('answers 409 to a person who has not entered or is on other terms, before the body', async () => {
    for (const p of [null, profile({ termsVersion: 'old' })]) {
      const { service, views } = build({ profile: p });
      expect((await rejects(service.open(ME, id, undefined, NOW))).status).toBe(409);
      expect(views.open).not.toHaveBeenCalled();
    }
  });

  it('answers 403 to a suspended person (Swipe or shared) or an inactive one, before the body', async () => {
    const suspended = build({ profile: profile({ suspendedAt: new Date(NOW.getTime() - 1000) }) });
    expect((await rejects(suspended.service.open(ME, id, undefined, NOW))).status).toBe(403);
    const shared = build({ allowed: false });
    expect((await rejects(shared.service.open(ME, id, undefined, NOW))).status).toBe(403);
  });

  it('answers 409 ACCOUNT_INCOMPLETE to a person with no username unless the Flash is their own', async () => {
    const stranger = build({ profile: profile({ nickname: null }), own: false });
    const res = await rejects(stranger.service.open(ME, id, true, NOW));
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: 'ACCOUNT_INCOMPLETE' });
    // A garbage id gets the same 409: nothing says whether a Flash exists.
    expect((await rejects(stranger.service.open(ME, 'garbage', true, NOW))).status).toBe(409);
    const own = build({
      profile: profile({ nickname: null }),
      own: true,
      open: { token: 't', width: 1, height: 2, once: false },
    });
    expect((await rejects(own.service.open(ME, id, true, NOW))).status).toBe(200);
  });

  it('answers 400 unless ackListed is exactly true, and a refusal costs no open and writes nothing', async () => {
    const { service, views } = build();
    for (const body of [undefined, null, false, 'true', 1, {}, [true]]) {
      expect((await rejects(service.open(ME, id, body, NOW))).status).toBe(400);
    }
    expect(views.open).not.toHaveBeenCalled();
    // None of the refusals counted: all 60 opens are still there.
    for (let i = 0; i < OPENS_PER_HOUR; i += 1) {
      expect((await rejects(service.open(ME, id, true, NOW))).status).toBe(404);
    }
  });

  it('answers 429 from the 61st open of the hour, a garbage id and a missing Flash costing the same', async () => {
    const { service, views } = build();
    for (let i = 0; i < OPENS_PER_HOUR; i += 1) {
      const target = i % 2 === 0 ? id : 'garbage';
      expect((await rejects(service.open(ME, target, true, NOW))).status).toBe(404);
    }
    expect((await rejects(service.open(ME, id, true, NOW))).status).toBe(429);
    expect((await rejects(service.open(ME, 'garbage', true, NOW))).status).toBe(429);
    // The garbage ones never reached the database; the others did, and the 429 stopped the rest.
    expect(views.open).toHaveBeenCalledTimes(OPENS_PER_HOUR / 2);
    // The window is the member's own.
    expect((await rejects(service.open('u-2', id, true, NOW))).status).toBe(404);
  });

  it('answers a token, the sizes, `once` and the reaction the person already gave', async () => {
    const { service } = build({
      open: { token: 'tok', width: 3, height: 4, once: true, myReaction: 'FIRE' },
    });
    expect(await service.open(ME, id, true, NOW)).toEqual({
      token: 'tok',
      expiresIn: 60,
      width: 3,
      height: 4,
      once: true,
      myReaction: 'FIRE',
    });
  });
});

describe('SwipeFlashViewService.react and unreact', () => {
  const id = randomUUID();

  it('answers 409 and 403 of the entry before a body that is wrong, and 400 before any 404', async () => {
    const off = build({ profile: null });
    expect((await rejects(off.service.react(ME, id, { kind: 'nope' }, NOW))).status).toBe(409);
    const old = build({ profile: profile({ termsVersion: 'old' }) });
    expect((await rejects(old.service.react(ME, id, { kind: 'FIRE' }, NOW))).status).toBe(409);
    const suspended = build({ allowed: false });
    expect((await rejects(suspended.service.react(ME, id, { kind: 'nope' }, NOW))).status).toBe(
      403,
    );
    const unnamed = build({ profile: profile({ nickname: null }) });
    expect((await rejects(unnamed.service.react(ME, id, { kind: 'FIRE' }, NOW))).status).toBe(409);
    for (const body of [
      undefined,
      null,
      {},
      { kind: 'fire' },
      { kind: 'LOVE' },
      { kind: 3 },
      'FIRE',
    ]) {
      const { service, views } = build();
      expect([body, (await rejects(service.react(ME, id, body, NOW))).status]).toEqual([body, 400]);
      expect(views.react).not.toHaveBeenCalled();
    }
  });

  it('takes each of the six kinds, 404 for an id that is none or a Flash that cannot be reacted to', async () => {
    for (const kind of ['HEART', 'FIRE', 'EYES', 'WOW', 'LAUGH', 'CLAP']) {
      const { service, views } = build();
      await service.react(ME, id, { kind }, NOW);
      expect(views.react).toHaveBeenCalledWith(ME, id, kind);
    }
    const garbage = build();
    expect((await rejects(garbage.service.react(ME, 'x', { kind: 'FIRE' }, NOW))).status).toBe(404);
    expect(garbage.views.react).not.toHaveBeenCalled();
    const refused = build({ react: false });
    expect((await rejects(refused.service.react(ME, id, { kind: 'FIRE' }, NOW))).status).toBe(404);
  });

  it('takes the reaction away with no gate at all, and touches nothing for an id that is none', async () => {
    const { service, views, swipe, life } = build({ profile: null, allowed: false });
    await service.unreact(ME, id);
    expect(views.unreact).toHaveBeenCalledWith(ME, id);
    await service.unreact(ME, 'x');
    expect(views.unreact).toHaveBeenCalledTimes(1);
    expect(swipe.findProfile).not.toHaveBeenCalled();
    expect(life.viewerAllowed).not.toHaveBeenCalled();
  });
});

describe('SwipeFlashViewService.closed', () => {
  it('shows what the repository found, 404 for nothing and for a garbage id, 409 and 403 first', async () => {
    const id = randomUUID();
    const shown = {
      id,
      nickname: 'a',
      verified: false,
      once: false,
      seen: false,
      fromMatch: false,
      mine: false,
    };
    expect(await build({ closed: shown }).service.closed(ME, id, NOW)).toEqual(shown);
    expect((await rejects(build().service.closed(ME, id, NOW))).status).toBe(404);
    const garbage = build({ closed: shown });
    expect((await rejects(garbage.service.closed(ME, 'garbage', NOW))).status).toBe(404);
    expect(garbage.views.closed).not.toHaveBeenCalled();
    expect((await rejects(build({ profile: null }).service.closed(ME, id, NOW))).status).toBe(409);
    expect((await rejects(build({ allowed: false }).service.closed(ME, id, NOW))).status).toBe(403);
  });
});

describe('SwipeFlashViewService.file: nothing is served without its check', () => {
  const { token } = newFlashToken();
  const head = { viewerId: ME, storageKey: `${randomUUID()}.webp` };

  it('serves the bytes only after the transaction said yes, in that order', async () => {
    const t = build({ head, bytes: Buffer.from('the-image') });
    expect((await t.service.file(ME, token, 'GET')).toString()).toBe('the-image');
    expect(t.calls).toEqual(['head', 'read', 'serve']);
    expect(t.views.tokenHead).toHaveBeenCalledWith(hashToken(token));
    expect(t.views.serve).toHaveBeenCalledWith(ME, hashToken(token), head.storageKey, undefined);
  });

  it('answers 404 and spends nothing when the transaction says no, and returns no byte', async () => {
    const t = build({ head, serve: false });
    expect((await rejects(t.service.file(ME, token, 'GET'))).status).toBe(404);
    expect(t.calls).toEqual(['head', 'read', 'serve']);
  });

  it('answers 404 to a HEAD with no read of any kind', async () => {
    const t = build({ head });
    for (const method of ['HEAD', 'head']) {
      expect((await rejects(t.service.file(ME, token, method))).status).toBe(404);
    }
    expect(t.calls).toEqual([]);
  });

  it('answers 404 to anything that is not shaped like a token with no read of any kind', async () => {
    const t = build({ head });
    for (const bad of ['', 'garbage', `${token}x`, token.slice(1), `${token.slice(1)}=`]) {
      expect((await rejects(t.service.file(ME, bad, 'GET'))).status).toBe(404);
    }
    expect(t.calls).toEqual([]);
  });

  it('answers 404 to a token nobody holds or somebody else holds, before it reads the file', async () => {
    const nobody = build({ head: null });
    expect((await rejects(nobody.service.file(ME, token, 'GET'))).status).toBe(404);
    expect(nobody.calls).toEqual(['head']);
    const foreign = build({ head: { ...head, viewerId: 'someone-else' } });
    expect((await rejects(foreign.service.file(ME, token, 'GET'))).status).toBe(404);
    expect(foreign.calls).toEqual(['head']);
  });

  it('answers 404 and spends nothing when the file is gone from the disk or the row has no key', async () => {
    // An unreadable file is the same 404, and the line it logs names neither the token nor the file.
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const missing = build({ head, bytes: undefined });
    expect((await rejects(missing.service.file(ME, token, 'GET'))).status).toBe(404);
    expect(missing.views.serve).not.toHaveBeenCalled();
    expect(JSON.stringify(warn.mock.calls)).not.toContain(token);
    expect(JSON.stringify(warn.mock.calls)).not.toContain(head.storageKey);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
    const keyless = build({ head: { viewerId: ME, storageKey: null } });
    expect((await rejects(keyless.service.file(ME, token, 'GET'))).status).toBe(404);
    expect(keyless.storage.readAll).not.toHaveBeenCalled();
    expect(keyless.views.serve).not.toHaveBeenCalled();
  });

  it('lets a failing database through as the error it is, with nothing sent, and works again after', async () => {
    const down = new Error('the pool is empty');
    const t = build({ head, serve: down });
    await expect(t.service.file(ME, token, 'GET')).rejects.toBe(down);
    t.views.serve.mockResolvedValueOnce(true);
    expect((await t.service.file(ME, token, 'GET')).length).toBeGreaterThan(0);
  });
});

describe('SwipeFlashViewService.ownFile: the author looks at their own Flash', () => {
  const id = randomUUID();

  it('serves the bytes of a live own Flash every time, with no open, token, serve or reaction', async () => {
    const { service, views, storage } = build({ ownKeys: ['flash/a.webp'] });
    for (let i = 0; i < 3; i += 1) {
      expect((await service.ownFile(ME, id, 'GET', NOW)).toString()).toBe('file');
    }
    expect(storage.readAll).toHaveBeenCalledWith('flash/a.webp');
    for (const never of [views.open, views.serve, views.tokenHead, views.react]) {
      expect(never).not.toHaveBeenCalled();
    }
  });

  it('works with no username (the gate does not ask one)', async () => {
    const { service } = build({ profile: profile({ nickname: null }), ownKeys: ['k'] });
    expect((await rejects(service.ownFile(ME, id, 'GET', NOW))).status).toBe(200);
  });

  it('asks the entry gate first: 409 not entered or old terms, 403 suspended', async () => {
    for (const [p, status] of [
      [null, 409],
      [profile({ termsVersion: 'old' }), 409],
      [profile({ suspendedAt: new Date(NOW.getTime() - 1000) }), 403],
    ] as const) {
      const { service, views } = build({ profile: p, ownKeys: ['k'] });
      expect((await rejects(service.ownFile(ME, id, 'GET', NOW))).status).toBe(status);
      expect(views.ownLiveKey).not.toHaveBeenCalled();
    }
    const shared = build({ allowed: false, ownKeys: ['k'] });
    expect((await rejects(shared.service.ownFile(ME, id, 'GET', NOW))).status).toBe(403);
  });

  it('answers the one 404 for a HEAD, a garbage id, a Flash that is not live or theirs, or a lost file', async () => {
    const head = build({ ownKeys: ['k'] });
    expect((await rejects(head.service.ownFile(ME, id, 'HEAD', NOW))).status).toBe(404);
    expect(head.storage.readAll).not.toHaveBeenCalled();
    const garbage = build({ ownKeys: ['k'] });
    expect((await rejects(garbage.service.ownFile(ME, 'nope', 'GET', NOW))).status).toBe(404);
    expect(garbage.views.ownLiveKey).not.toHaveBeenCalled();
    const ended = build({ ownKeys: [null] });
    expect((await rejects(ended.service.ownFile(ME, id, 'GET', NOW))).status).toBe(404);
    expect(ended.storage.readAll).not.toHaveBeenCalled();
    const lost = build({ ownKeys: ['k'], bytes: undefined });
    expect((await rejects(lost.service.ownFile(ME, id, 'GET', NOW))).status).toBe(404);
  });

  it('sends nothing when the Flash ended while the bytes were read', async () => {
    const { service } = build({ ownKeys: ['k', null] });
    expect((await rejects(service.ownFile(ME, id, 'GET', NOW))).status).toBe(404);
  });
});
