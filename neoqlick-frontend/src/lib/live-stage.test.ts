import { describe, expect, it } from 'vitest';
import {
  canAsk,
  isNotNow,
  liveGrid,
  LIVE_TILE_GAP,
  NO_STAGE,
  parseAsks,
  parseGuests,
  parseYou,
  reduceStage,
  tileRects,
  tilesOf,
  trackGone,
  wantsCamera,
  type Stage,
} from './live-stage';

const ready = (extra: Record<string, unknown> = {}) => ({
  type: 'ready',
  v: 3,
  guests: { open: true, on: [] },
  ...extra,
});

describe('what the socket says about the stage', () => {
  it('reads the people on camera by slot, and the host-only fields only when they are there', () => {
    const guests = parseGuests({
      open: true,
      on: [
        { nickname: 'Luis', verified: false, slot: 3 },
        { nickname: 'Ana', verified: true, slot: 1, id: 'turn-1', viewerId: null },
        { nickname: 'Eve', verified: false, slot: 2, id: 'turn-2', viewerId: 'sock-9' },
      ],
    });
    expect(guests).toEqual({
      open: true,
      on: [
        { nickname: 'Ana', verified: true, slot: 1, id: 'turn-1', viewerId: null },
        { nickname: 'Eve', verified: false, slot: 2, id: 'turn-2', viewerId: 'sock-9' },
        { nickname: 'Luis', verified: false, slot: 3 },
      ],
    });
  });

  it('drops what is not a person on camera, and anything that is not a list', () => {
    expect(
      parseGuests({
        open: 'yes',
        on: [
          null,
          'Ana',
          { nickname: 4, slot: 1 },
          { nickname: 'Ana', slot: 0 },
          { nickname: 'Ana', slot: 4 },
          { nickname: 'Ana', slot: 1.5 },
        ],
      }),
    ).toEqual({ open: false, on: [] });
    for (const bad of [null, undefined, 'x', 3, {}, { open: true }]) {
      expect(parseGuests(bad), String(bad)).toBeNull();
    }
  });

  it('reads the requests of the host, how many others wait and who was invited', () => {
    expect(
      parseAsks({
        asks: [
          { viewerId: 'a', nickname: 'Ana', verified: true },
          { viewerId: 5, nickname: 'x' },
          { viewerId: 'b', nickname: 'Luis' },
        ],
        more: 3.7,
        invited: ['c', 4],
      }),
    ).toEqual({
      asks: [
        { viewerId: 'a', nickname: 'Ana', verified: true },
        { viewerId: 'b', nickname: 'Luis', verified: false },
      ],
      more: 3,
      invited: ['c'],
    });
    expect(parseAsks({})).toEqual({ asks: [], more: 0, invited: [] });
    expect(parseAsks(null)).toBeNull();
  });

  it('reads where this page stands, and why only when it went back to watching', () => {
    expect(parseYou({ state: 'viewer', why: 'declined' })).toEqual({
      state: 'viewer',
      why: 'declined',
    });
    expect(parseYou({ state: 'guest', why: 'off' })).toEqual({ state: 'guest', why: null });
    expect(parseYou({ state: 'viewer', why: 'because' })).toEqual({ state: 'viewer', why: null });
    expect(parseYou({ state: 'king' })).toBeNull();
    expect(parseYou('guest')).toBeNull();
  });
});

describe('the stage of a page', () => {
  it('is empty and closed until the API says it speaks protocol 3', () => {
    // The page of today against an API without version 3: not a trace of the stage.
    for (const v of [undefined, 1, 2]) {
      const stage = reduceStage(NO_STAGE, { type: 'ready', v, guests: { open: true, on: [] } });
      expect(stage).toEqual(NO_STAGE);
      expect(canAsk(stage)).toBe(false);
    }
    // And what it says later changes nothing either.
    for (const message of [
      { type: 'guests', open: true, on: [{ nickname: 'Ana', slot: 1 }] },
      { type: 'guest-you', state: 'offered' },
      { type: 'guest-asks', asks: [{ viewerId: 'a', nickname: 'Ana' }], more: 0, invited: [] },
    ]) {
      expect(reduceStage(NO_STAGE, message)).toBe(NO_STAGE);
    }
  });

  it('takes the whole truth from ready: a page that reconnects learns where it stands', () => {
    const stage = reduceStage(
      NO_STAGE,
      ready({
        guests: { open: false, on: [{ nickname: 'Ana', verified: false, slot: 1 }] },
        guestYou: { state: 'guest' },
        guestAsks: {
          asks: [{ viewerId: 'a', nickname: 'Eve', verified: false }],
          more: 2,
          invited: ['b'],
        },
      }),
    );
    expect(stage).toEqual({
      v3: true,
      open: false,
      on: [{ nickname: 'Ana', verified: false, slot: 1 }],
      you: 'guest',
      why: null,
      asks: [{ viewerId: 'a', nickname: 'Eve', verified: false }],
      more: 2,
      invited: ['b'],
    });
    // A ready with nothing of it (a restart of the API) puts the page back as a viewer.
    expect(reduceStage(stage, { type: 'ready', v: 3 })).toMatchObject({
      v3: true,
      open: false,
      on: [],
      you: 'viewer',
      asks: [],
    });
    // And one of version 2 takes the stage away.
    expect(reduceStage(stage, { type: 'ready', v: 2 })).toBe(NO_STAGE);
  });

  it('replaces its part with each message and leaves the others', () => {
    let stage = reduceStage(NO_STAGE, ready());
    stage = reduceStage(stage, {
      type: 'guests',
      open: false,
      on: [{ nickname: 'Ana', verified: false, slot: 2 }],
    });
    expect(stage).toMatchObject({ open: false, on: [{ nickname: 'Ana', slot: 2 }], you: 'viewer' });
    stage = reduceStage(stage, { type: 'guest-you', state: 'viewer', why: 'declined' });
    expect(stage).toMatchObject({ you: 'viewer', why: 'declined' });
    stage = reduceStage(stage, { type: 'guest-you', state: 'asking' });
    expect(stage).toMatchObject({ you: 'asking', why: null });
    stage = reduceStage(stage, {
      type: 'guest-asks',
      asks: [{ viewerId: 'v', nickname: 'Eve' }],
      more: 0,
      invited: [],
    });
    expect(stage.asks).toEqual([{ viewerId: 'v', nickname: 'Eve', verified: false }]);
    expect(stage.on).toHaveLength(1);
    // Nonsense changes nothing.
    expect(reduceStage(stage, { type: 'guest-you', state: 'king' })).toBe(stage);
    expect(reduceStage(stage, { type: 'guests', on: 'many' })).toBe(stage);
    expect(reduceStage(stage, { type: 'comment' })).toBe(stage);
  });

  const stageOf = (extra: Partial<Stage>): Stage => ({
    ...reduceStage(NO_STAGE, ready()),
    ...extra,
  });

  it('offers the button only while the stage is open, or while a request waits to be taken back', () => {
    expect(canAsk(stageOf({}))).toBe(true);
    expect(canAsk(stageOf({ open: false }))).toBe(false);
    expect(canAsk(stageOf({ you: 'asking', open: false }))).toBe(true);
    for (const you of ['invited', 'offered', 'guest'] as const) {
      expect(canAsk(stageOf({ you })), you).toBe(false);
    }
  });

  it('wants a camera for an offer and a turn, and for nothing else', () => {
    expect(
      (['viewer', 'asking', 'invited', 'offered', 'guest'] as const).filter(wantsCamera),
    ).toEqual(['offered', 'guest']);
  });

  it('says "Not now" for a decline, an offer that ran out and a refusal, not for leaving', () => {
    const says = (why: Stage['why']) => isNotNow(stageOf({ why }));
    expect(['declined', 'expired', 'refused'].map((why) => says(why as never))).toEqual([
      true,
      true,
      true,
    ]);
    expect(['left', 'off', 'gone', null].map((why) => says(why as never))).toEqual([
      false,
      false,
      false,
      false,
    ]);
    expect(isNotNow(stageOf({ you: 'asking', why: 'declined' }))).toBe(false);
  });
});

describe('who has a tile', () => {
  const on = [
    { nickname: 'Ana', verified: false, slot: 1, id: 't1' },
    { nickname: 'Eve', verified: true, slot: 3 },
  ];
  const host = { nickname: 'Host', verified: true };

  it('is the host first and the guests in the order they went on', () => {
    expect(tilesOf(host, on, new Set(), null)).toEqual([
      { slot: 0, nickname: 'Host', verified: true },
      { slot: 1, nickname: 'Ana', verified: false, turn: 't1' },
      { slot: 3, nickname: 'Eve', verified: true },
    ]);
  });

  it('closes up when a guest whose media left has no tile, and never takes the page its own', () => {
    expect(tilesOf(host, on, new Set([1]), null).map((tile) => tile.slot)).toEqual([0, 3]);
    expect(tilesOf(host, on, new Set([1]), 1).map((tile) => tile.slot)).toEqual([0, 1, 3]);
  });

  it('draws a guest that was never in the room as a tile, and takes one that left away until it is back', () => {
    // Just went on: listed, never seen: a dark tile.
    let seen: ReadonlySet<number> = new Set();
    let state = trackGone(seen, [], on);
    expect([...state.gone]).toEqual([]);
    // Her picture is here, then her media leaves: the tile goes, although the place is held.
    state = trackGone(state.seen, [1], on);
    expect([...state.gone]).toEqual([]);
    state = trackGone(state.seen, [], on);
    expect([...state.gone]).toEqual([1]);
    // She is back within the 30 seconds.
    state = trackGone(state.seen, [1], on);
    expect([...state.gone]).toEqual([]);
    // She goes again and the API lets her place go: the slot is forgotten, and a new person is new.
    state = trackGone(state.seen, [], on);
    expect([...state.gone]).toEqual([1]);
    state = trackGone(state.seen, [], [on[1]!]);
    expect([...state.gone]).toEqual([]);
    expect([...state.seen]).toEqual([]);
    seen = state.seen;
    expect([...trackGone(seen, [], on).gone]).toEqual([]);
  });
});

describe('the frame', () => {
  it('is one picture, two rows, a top half over two columns, and two by two', () => {
    expect(liveGrid(1)).toEqual({
      columns: 1,
      rows: 1,
      cells: [{ column: 1, row: 1, columns: 1 }],
    });
    expect(liveGrid(2).cells).toEqual([
      { column: 1, row: 1, columns: 1 },
      { column: 1, row: 2, columns: 1 },
    ]);
    expect(liveGrid(3).cells).toEqual([
      { column: 1, row: 1, columns: 2 },
      { column: 1, row: 2, columns: 1 },
      { column: 2, row: 2, columns: 1 },
    ]);
    expect(liveGrid(4).cells).toEqual([
      { column: 1, row: 1, columns: 1 },
      { column: 2, row: 1, columns: 1 },
      { column: 1, row: 2, columns: 1 },
      { column: 2, row: 2, columns: 1 },
    ]);
    // Never fewer than the host, never more than the host and three.
    expect(liveGrid(0).cells).toHaveLength(1);
    expect(liveGrid(9).cells).toHaveLength(4);
  });

  const sizes = [
    ['360x640', 360, 640],
    ['844x390 (a frame of 219x390)', 219, 390],
    ['1280x800 (a frame of 450x800)', 450, 800],
  ] as const;

  describe.each(sizes)('at %s', (_name, width, height) => {
    it.each([1, 2, 3, 4])(
      'draws %i pictures inside the frame, none over another, with the gap',
      (count) => {
        const rects = tileRects(count, width, height);
        expect(rects).toHaveLength(count);
        for (const rect of rects) {
          expect(rect.width).toBeGreaterThan(0);
          expect(rect.height).toBeGreaterThan(0);
          expect(rect.x).toBeGreaterThanOrEqual(0);
          expect(rect.y).toBeGreaterThanOrEqual(0);
          expect(rect.x + rect.width).toBeLessThanOrEqual(width + 1e-9);
          expect(rect.y + rect.height).toBeLessThanOrEqual(height + 1e-9);
        }
        for (const [i, a] of rects.entries()) {
          for (const b of rects.slice(i + 1)) {
            const apartX =
              a.x + a.width + LIVE_TILE_GAP <= b.x + 1e-9 ||
              b.x + b.width + LIVE_TILE_GAP <= a.x + 1e-9;
            const apartY =
              a.y + a.height + LIVE_TILE_GAP <= b.y + 1e-9 ||
              b.y + b.height + LIVE_TILE_GAP <= a.y + 1e-9;
            expect(apartX || apartY).toBe(true);
          }
        }
      },
    );
  });

  it('gives the sizes of the contract at 360x640', () => {
    const round = (count: number) =>
      tileRects(count, 360, 640).map(({ width, height }) => [
        Math.round(width),
        Math.round(height),
      ]);
    expect(round(1)).toEqual([[360, 640]]);
    expect(round(2)).toEqual([
      [360, 319],
      [360, 319],
    ]);
    expect(round(3)).toEqual([
      [360, 319],
      [179, 319],
      [179, 319],
    ]);
    expect(round(4)).toEqual([
      [179, 319],
      [179, 319],
      [179, 319],
      [179, 319],
    ]);
  });

  it('keeps the guests 9:16 with three and four pictures, whatever the size of the frame', () => {
    for (const [, width, height] of sizes) {
      for (const count of [3, 4]) {
        const [, first, second] = tileRects(count, width, height);
        for (const rect of count === 3 ? [first, second] : tileRects(count, width, height)) {
          // 9:16 within a pixel of rounding.
          expect(Math.abs(rect!.width / rect!.height - 9 / 16)).toBeLessThan(0.01);
        }
      }
    }
  });

  it('is at 844x390 as small as 109x194', () => {
    const [first] = tileRects(4, 219, 390);
    expect(Math.round(first!.width)).toBe(109);
    expect(Math.round(first!.height)).toBe(194);
  });
});
