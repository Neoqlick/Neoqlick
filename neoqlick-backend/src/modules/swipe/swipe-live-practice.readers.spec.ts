import { describe, expect, it, vi } from 'vitest';
import type { SfuEvent } from '../../common/sfu/sfu-event.js';
import { AccountRepository } from '../auth/account.repository.js';
import { SwipeLiveGuestRepository } from './swipe-live-guest.repository.js';
import { SwipeLiveRepository } from './swipe-live.repository.js';
import { SwipeLiveSfuRepository } from './swipe-live-sfu.repository.js';
import { decideSfuEvent } from './swipe-live-sfu.rules.js';

/**
 * The readers of a practice Live, one test for each row of the table of readers: a practice is a
 * status of the row, so every reader that asks for LIVE leaves it out without being touched, and the
 * readers that must see it say so. A reader that is forgotten fails here, not in production.
 *
 * The database is a recorder: it keeps the `where` of every query a reader makes and the text of
 * every raw statement, and a small evaluator says whether a row of a given status (and host) would
 * be read by it.
 */

const NOW = new Date('2026-12-25T12:00:00Z');
const STREAM = '11111111-1111-4111-8111-111111111111';
const HOST = 'host-1';

type Where = Record<string, unknown> | undefined;

/** Whether a row with this status and host passes the status part of a `where` (a missing one passes). */
function passes(where: Where, row: { status: string; hostId: string }): boolean {
  if (!where) return true;
  const status = where.status;
  if (typeof status === 'string' && status !== row.status) return false;
  if (status && typeof status === 'object') {
    const condition = status as { in?: string[]; not?: string };
    if (condition.in && !condition.in.includes(row.status)) return false;
    if (condition.not !== undefined && condition.not === row.status) return false;
  }
  if (typeof where.hostId === 'string' && where.hostId !== row.hostId) return false;
  if (Array.isArray(where.OR) && !where.OR.some((one) => passes(one as Where, row))) return false;
  if (where.stream && !passes(where.stream as Where, row)) return false;
  if (where.host && typeof where.host === 'object') return true;
  return true;
}

/** Whether a `where` says anything about the status. */
function mentionsStatus(where: Where): boolean {
  if (!where) return false;
  if ('status' in where) return true;
  if (Array.isArray(where.OR) && where.OR.some((one) => mentionsStatus(one as Where))) return true;
  return where.stream ? mentionsStatus(where.stream as Where) : false;
}

interface Recorded {
  model: string;
  method: string;
  where: Where;
}

function recorder(overrides: Record<string, unknown> = {}) {
  const calls: Recorded[] = [];
  const raw: string[] = [];
  const model = (name: string) =>
    new Proxy(
      {},
      {
        get: (_target, method: string) => async (args?: { where?: Where }) => {
          calls.push({ model: name, method, where: args?.where });
          const key = `${name}.${method}`;
          if (key in overrides) return overrides[key];
          if (method === 'findMany') return [];
          if (method === 'count') return 0;
          if (method.startsWith('update') || method.startsWith('delete')) return { count: 0 };
          return null;
        },
      },
    );
  const tx: Record<string, unknown> = new Proxy(
    {},
    {
      get: (_target, property: string) => {
        if (property === '$queryRaw' || property === '$executeRaw') {
          return async (strings: TemplateStringsArray) => {
            raw.push(strings.join('?').replace(/\s+/g, ' ').trim());
            return [];
          };
        }
        if (property === '$transaction') {
          return async (run: (inner: unknown) => unknown) => run(tx);
        }
        return model(property);
      },
    },
  );
  return { prisma: tx, calls, raw };
}

/** The `where` of the queries that name a status, for one reader. */
const statusWheres = (calls: Recorded[]): Where[] =>
  calls.filter((call) => mentionsStatus(call.where)).map((call) => call.where);

/** Runs a reader and forgets what it throws: a recorder answers with nothing, and only the questions matter. */
async function ask(run: () => unknown): Promise<void> {
  try {
    await run();
  } catch {
    // The answers are empty on purpose.
  }
}

const PRACTICE = { status: 'PRACTICE', hostId: HOST };
const LIVE = { status: 'LIVE', hostId: HOST };

describe('practice: the readers that leave it out (they ask for LIVE and are not touched)', () => {
  const leftOut: [string, (r: ReturnType<typeof recorder>) => unknown][] = [
    [
      "createStream's count of the host's active Lives",
      (r) =>
        new SwipeLiveRepository(r.prisma as never).createStream(
          { hostId: HOST, title: '', audience: 'DECK' },
          NOW,
        ),
    ],
    [
      'the Lives list: listActiveForViewer',
      (r) => new SwipeLiveRepository(r.prisma as never).listActiveForViewer('viewer', NOW),
    ],
    [
      'the rings and circles: activeOfHosts',
      (r) => new SwipeLiveRepository(r.prisma as never).activeOfHosts([HOST]),
    ],
    [
      'the team list: listLiveAdmin',
      (r) => new SwipeLiveRepository(r.prisma as never).listLiveAdmin(),
    ],
    [
      'the team review: markReviewedAdmin',
      (r) => new SwipeLiveRepository(r.prisma as never).markReviewedAdmin(STREAM, NOW),
    ],
    [
      'the announcement: stillOnAir',
      (r) => new SwipeLiveRepository(r.prisma as never).stillOnAir(STREAM, NOW),
    ],
    [
      'viewers: admitViewer',
      (r) =>
        new SwipeLiveSfuRepository(r.prisma as never).admitViewer(
          { streamId: STREAM, userId: 'v', identity: 'v_x', now: NOW },
          { release: async () => undefined, reserve: async () => true },
        ),
    ],
    [
      'roles: nameModerator',
      (r) => new SwipeLiveSfuRepository(r.prisma as never).nameModerator(STREAM, 'v', NOW),
    ],
    [
      'roles: attendanceOfUser',
      (r) => new SwipeLiveSfuRepository(r.prisma as never).attendanceOfUser('v'),
    ],
    [
      'roles: attendanceWithHost',
      (r) => new SwipeLiveSfuRepository(r.prisma as never).attendanceWithHost(HOST, 'v'),
    ],
    [
      'guests: hostOf',
      (r) => new SwipeLiveGuestRepository(r.prisma as never, {} as never).hostOf(STREAM),
    ],
    [
      'the mesh: expiredMeshIds',
      (r) => new SwipeLiveRepository(r.prisma as never).expiredMeshIds(NOW),
    ],
  ];

  for (const [name, run] of leftOut) {
    it(`${name} does not read a practice, and does read a Live on air`, async () => {
      const r = recorder();
      await ask(() => run(r));
      const wheres = statusWheres(r.calls);
      expect(wheres.length).toBeGreaterThan(0);
      for (const where of wheres) {
        expect(passes(where, PRACTICE)).toBe(false);
      }
      // At least one question is about the Lives on air, so the reader still works for them.
      expect(wheres.some((where) => passes(where, LIVE))).toBe(true);
    });
  }

  it('the clean-up of ended Lives (deleteOldEnded and cleanup) reads only what ended', async () => {
    const r = recorder();
    await new SwipeLiveRepository(r.prisma as never).deleteOldEnded(NOW);
    await new SwipeLiveSfuRepository(r.prisma as never).cleanup(NOW, NOW);
    const wheres = statusWheres(r.calls);
    expect(wheres).toHaveLength(2);
    for (const where of wheres) {
      expect(passes(where, PRACTICE)).toBe(false);
      expect(passes(where, LIVE)).toBe(false);
      expect(passes(where, { status: 'ENDED', hostId: HOST })).toBe(true);
      expect(passes(where, { status: 'ENDED_BY_TEAM', hostId: HOST })).toBe(true);
    }
  });

  it('the announcement: claimStartNotified and updateViewerCount write only a Live on air', async () => {
    const r = recorder();
    const repository = new SwipeLiveRepository(r.prisma as never);
    await repository.claimStartNotified(STREAM, NOW);
    await repository.updateViewerCount(STREAM, 3);
    expect(r.raw).toHaveLength(2);
    for (const sql of r.raw) expect(sql).toContain("status = 'LIVE'");
  });
});

describe('practice: the readers that admit it on purpose (a Live on air and a practice)', () => {
  const admitted: [string, (r: ReturnType<typeof recorder>) => unknown][] = [
    ['commentsOnOf', (r) => new SwipeLiveRepository(r.prisma as never).commentsOnOf(STREAM)],
    [
      'setCommentsOn',
      (r) => new SwipeLiveRepository(r.prisma as never).setCommentsOn(STREAM, HOST, false),
    ],
    ['activeStreams', (r) => new SwipeLiveRepository(r.prisma as never).activeStreams()],
    ['activeIdsOfHost', (r) => new SwipeLiveRepository(r.prisma as never).activeIdsOfHost(HOST)],
    ['activeSfuStreams', (r) => new SwipeLiveSfuRepository(r.prisma as never).activeSfuStreams()],
    [
      'activeSfuStream',
      (r) => new SwipeLiveSfuRepository(r.prisma as never).activeSfuStream(STREAM),
    ],
    [
      'markHostAway',
      (r) => new SwipeLiveSfuRepository(r.prisma as never).markHostAway(STREAM, NOW),
    ],
    ['markOnAir', (r) => new SwipeLiveSfuRepository(r.prisma as never).markOnAir(STREAM, NOW)],
  ];

  for (const [name, run] of admitted) {
    it(`${name} reads a practice and a Live on air alike, and nothing else`, async () => {
      const r = recorder();
      await ask(() => run(r));
      const wheres = statusWheres(r.calls);
      expect(wheres.length).toBeGreaterThan(0);
      for (const where of wheres) {
        expect(passes(where, PRACTICE)).toBe(true);
        expect(passes(where, LIVE)).toBe(true);
        expect(passes(where, { status: 'ENDED', hostId: HOST })).toBe(false);
      }
    });
  }

  it('claimHostIdentity gives a practice its host identity, and an ended Live none', async () => {
    for (const [status, expected] of [
      ['PRACTICE', null],
      ['LIVE', null],
      ['ENDED', false],
    ] as const) {
      const r = recorder({
        'swipeLiveStream.findUnique': { hostIdentity: null, status },
      });
      const claimed = await new SwipeLiveSfuRepository(r.prisma as never).claimHostIdentity(
        STREAM,
        'h_abc',
      );
      expect(claimed).toBe(expected);
    }
  });

  it('syncRoom writes the room of a practice, and not that of an ended Live', async () => {
    for (const [status, written] of [
      ['PRACTICE', true],
      ['LIVE', true],
      ['ENDED', false],
    ] as const) {
      const r = recorder({
        'swipeLiveStream.findUnique': { status, sfuSid: null, sfuSidAt: null },
      });
      await new SwipeLiveSfuRepository(r.prisma as never).syncRoom(
        STREAM,
        { sid: 'RM_1', createdAt: NOW },
        null,
        null,
      );
      expect(r.calls.some((call) => call.method === 'update')).toBe(written);
    }
  });

  it("the webhook's decideSfuEvent reads the events of a practice as those of a Live on air", () => {
    const stream = (status: 'LIVE' | 'PRACTICE' | 'ENDED') => ({
      status,
      sfuRoom: STREAM,
      sfuSid: 'RM_1',
      sfuSidAt: new Date(1_000),
      hostIdentity: 'h_abc',
      phase: 'STARTING' as const,
      phaseAt: NOW,
      eventAt: null,
    });
    const event: SfuEvent = {
      id: 'EV_1',
      kind: 'track_published',
      room: STREAM,
      identity: 'h_abc',
      at: new Date(2_000),
      sid: 'RM_1',
      roomCreatedAt: new Date(1_000),
      replaced: false,
      canPublish: true,
    };
    const live = decideSfuEvent(stream('LIVE'), null, true, event);
    const practice = decideSfuEvent(stream('PRACTICE'), null, true, event);
    expect(practice).toEqual(live);
    expect(practice.phase).toBe('ON_AIR');
    expect(decideSfuEvent(stream('ENDED'), null, true, event).ignored).toBe('ended');
  });
});

describe('practice: the readers with a rule of their own', () => {
  it('findActiveById: a practice only when its host asks, for anyone else it is not there', async () => {
    const repository = (r: ReturnType<typeof recorder>) =>
      new SwipeLiveRepository(r.prisma as never);

    const nobody = recorder();
    await repository(nobody).findActiveById(STREAM);
    const [anon] = statusWheres(nobody.calls);
    expect(passes(anon, PRACTICE)).toBe(false);
    expect(passes(anon, LIVE)).toBe(true);

    const host = recorder();
    await repository(host).findActiveById(STREAM, HOST);
    const [asked] = statusWheres(host.calls);
    expect(passes(asked, PRACTICE)).toBe(true);
    expect(passes(asked, LIVE)).toBe(true);

    const stranger = recorder();
    await repository(stranger).findActiveById(STREAM, 'somebody-else');
    const [other] = statusWheres(stranger.calls);
    expect(passes(other, PRACTICE)).toBe(false);
    expect(passes(other, LIVE)).toBe(true);
  });

  it('findForShare: a practice is not found, the host included (the card is unavailable)', async () => {
    const r = recorder();
    await new SwipeLiveRepository(r.prisma as never).findForShare([STREAM]);
    const [where] = statusWheres(r.calls);
    expect(passes(where, PRACTICE)).toBe(false);
    expect(passes(where, LIVE)).toBe(true);
    expect(passes(where, { status: 'ENDED', hostId: HOST })).toBe(true);
  });

  it('findAnyById: a practice is a 404', async () => {
    const r = recorder();
    await new SwipeLiveRepository(r.prisma as never).findAnyById(STREAM);
    const [where] = statusWheres(r.calls);
    expect(passes(where, PRACTICE)).toBe(false);
    expect(passes(where, LIVE)).toBe(true);
    expect(passes(where, { status: 'ENDED_BY_TEAM', hostId: HOST })).toBe(true);
  });

  it('reportLiveStream: a practice has nothing to report, and nothing is written', async () => {
    const r = recorder();
    const result = await new SwipeLiveRepository(r.prisma as never).reportLiveStream(
      {
        reporterId: 'reporter',
        streamId: STREAM,
        reason: 'OTHER',
        details: null,
        transcript: [],
        mayEnd: true,
      },
      NOW,
    );
    expect(result).toBeNull();
    const [where] = statusWheres(r.calls);
    expect(passes(where, PRACTICE)).toBe(false);
    expect(r.calls.some((call) => call.method === 'create')).toBe(false);
  });

  it('the export never lists a practice, the running one included', async () => {
    const r = recorder({
      'user.findUniqueOrThrow': { id: 'u', email: 'u@neoqlick.test' },
    });
    await ask(() => new AccountRepository(r.prisma as never, {} as never).export('u'));
    const streams = r.calls.filter((call) => call.model === 'swipeLiveStream');
    expect(streams).toHaveLength(1);
    expect(passes(streams[0]!.where, { status: 'PRACTICE', hostId: 'u' })).toBe(false);
    for (const status of ['LIVE', 'ENDED', 'ENDED_BY_TEAM']) {
      expect(passes(streams[0]!.where, { status, hostId: 'u' })).toBe(true);
    }
  });
});

describe('practice: the write that reads nothing back', () => {
  it('the raw statements of a practice name its status and nothing else', async () => {
    const r = recorder();
    const repository = new SwipeLiveRepository(r.prisma as never);
    await repository.deleteExpiredPractices(NOW);
    expect(r.raw[0]).toContain("status = 'PRACTICE'");
    expect(r.raw[0]).toContain('started_at <=');
    expect(r.raw[0]).toContain('DELETE FROM swipe_live_streams');
    expect(vi.isMockFunction(repository.deleteExpiredPractices)).toBe(false);
  });
});
