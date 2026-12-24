import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addHearts,
  addLine,
  createHeartBatcher,
  heartLane,
  heartsDrawn,
  isJoinLine,
  joinedSentence,
  NO_QUESTIONS,
  parseComment,
  parseJoined,
  parseQuestions,
  parseShown,
  parseViewerRows,
  type CommentLine,
  type Heart,
  type RoomLine,
} from './live-room';

const person = { nickname: 'Ana', verified: false, isHost: false };
const comment = (id: string): CommentLine => ({ id, from: person, text: id });

describe('the lines of a room', () => {
  it('keeps the newest hundred, comments and joins together', () => {
    let lines: RoomLine[] = [];
    for (let i = 0; i < 130; i += 1) {
      lines = addLine(
        lines,
        i % 5 === 0 ? { id: `j${i}`, joined: { names: ['Ana'], others: 0 } } : comment(`c${i}`),
      );
    }
    expect(lines).toHaveLength(100);
    expect(lines[0]!.id).toBe('j30');
    expect(lines.at(-1)!.id).toBe('c129');
    expect(lines.filter(isJoinLine).length).toBeGreaterThan(0);
  });

  it('reads a comment, and refuses what is not one', () => {
    const fallback = () => 'made-up';
    expect(
      parseComment(
        { id: 'x', from: { nickname: 'Ana', verified: true, isHost: true }, text: 'Hi' },
        fallback,
      ),
    ).toEqual({ id: 'x', from: { nickname: 'Ana', verified: true, isHost: true }, text: 'Hi' });
    expect(parseComment({ from: { nickname: 'Ana' }, text: 5 }, fallback)).toEqual({
      id: 'made-up',
      from: { nickname: 'Ana', verified: false, isHost: false },
      text: '5',
    });
    for (const bad of [null, undefined, 'x', 3, {}, { from: null }, { from: { nickname: 3 } }]) {
      expect(parseComment(bad, fallback)).toBeNull();
    }
  });

  it('reads a join with one to three names and a number of others', () => {
    expect(parseJoined({ names: ['Ana'], others: 0 }, 'j')).toEqual({
      id: 'j',
      joined: { names: ['Ana'], others: 0 },
    });
    expect(parseJoined({ names: ['A', 'B', 'C', 'D'], others: 12.9 }, 'j')!.joined).toEqual({
      names: ['A', 'B', 'C'],
      others: 12,
    });
    expect(parseJoined({ names: ['A', 3, ''], others: -4 }, 'j')!.joined).toEqual({
      names: ['A'],
      others: 0,
    });
    expect(parseJoined({ names: ['A'] }, 'j')!.joined.others).toBe(0);
    for (const bad of [{}, { names: [] }, { names: 'Ana' }, { names: [1, 2] }]) {
      expect(parseJoined(bad, 'j')).toBeNull();
    }
  });

  it('puts a join into words by how many are named and whether there are others', () => {
    expect(joinedSentence({ names: ['Ana'], others: 0 })).toEqual({
      key: 'joined',
      values: { shown: 1, a: 'Ana', b: '', c: '' },
    });
    expect(joinedSentence({ names: ['Ana', 'Luis'], others: 0 }).values).toMatchObject({
      shown: 2,
    });
    expect(joinedSentence({ names: ['Ana', 'Luis', 'Sam'], others: 12 })).toEqual({
      key: 'joinedMore',
      values: { shown: 3, a: 'Ana', b: 'Luis', c: 'Sam', others: 12 },
    });
  });
});

describe('the hearts of a room', () => {
  it('draws at most eight for one message, and none for nonsense', () => {
    expect(heartsDrawn(1)).toBe(1);
    expect(heartsDrawn(8)).toBe(8);
    expect(heartsDrawn(20)).toBe(8);
    expect(heartsDrawn(3.7)).toBe(3);
    for (const bad of [0, -2, NaN, Infinity, '3', null, undefined])
      expect(heartsDrawn(bad)).toBe(0);
  });

  it('keeps about 24 on screen, the oldest let go first', () => {
    const make = (from: number, count: number): Heart[] =>
      Array.from({ length: count }, (_, i) => ({ id: from + i, x: 0, wait: 0 }));
    const shown = addHearts(make(1, 20), make(21, 8));
    expect(shown).toHaveLength(24);
    expect(shown[0]!.id).toBe(5);
    expect(shown.at(-1)!.id).toBe(28);
  });

  it('spreads them over a narrow lane, the same place for the same heart', () => {
    const lanes = new Set(Array.from({ length: 30 }, (_, id) => heartLane(id)));
    expect(lanes.size).toBeGreaterThan(10);
    for (const lane of lanes) {
      expect(lane).toBeGreaterThanOrEqual(0);
      expect(lane).toBeLessThanOrEqual(40);
    }
    expect(heartLane(7)).toBe(heartLane(7));
  });
});

describe('counting taps into one message', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('sends every 400 ms what was tapped, as one number, and nothing when quiet', () => {
    const send = vi.fn();
    const batch = createHeartBatcher(send);
    batch.tap();
    batch.tap();
    batch.tap();
    vi.advanceTimersByTime(399);
    expect(send).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(send).toHaveBeenCalledExactlyOnceWith(3);
    // Quiet: no timer runs, nothing goes out.
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(5_000);
    expect(send).toHaveBeenCalledTimes(1);
    // The next tap opens the next window.
    batch.tap();
    vi.advanceTimersByTime(400);
    expect(send).toHaveBeenLastCalledWith(1);
  });

  it('never sends more than 20 at once, however fast the taps', () => {
    const send = vi.fn();
    const batch = createHeartBatcher(send);
    for (let i = 0; i < 500; i += 1) batch.tap();
    vi.advanceTimersByTime(400);
    expect(send).toHaveBeenCalledExactlyOnceWith(20);
  });

  it('drops what was not sent when the page is left', () => {
    const send = vi.fn();
    const batch = createHeartBatcher(send);
    batch.tap();
    batch.stop();
    vi.advanceTimersByTime(1_000);
    expect(send).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('the quiet lines of the stage', () => {
  it('reads "is on camera" and "is off camera" from a joined message with a stage', () => {
    expect(parseJoined({ type: 'joined', stage: 'on', names: ['Ana'], others: 0 }, 'j1')).toEqual({
      id: 'j1',
      joined: { names: ['Ana'], others: 0, stage: 'on' },
    });
    expect(parseJoined({ type: 'joined', stage: 'off', names: ['Ana'] }, 'j2')?.joined.stage).toBe(
      'off',
    );
    // A join as always, and a stage that is neither on nor off, is a join.
    expect(parseJoined({ type: 'joined', names: ['Ana'] }, 'j3')?.joined).not.toHaveProperty(
      'stage',
    );
    expect(
      parseJoined({ type: 'joined', stage: 'dancing', names: ['Ana'] }, 'j4')?.joined,
    ).not.toHaveProperty('stage');
  });

  it('puts them in their own sentence, with the name of the one person', () => {
    expect(joinedSentence({ names: ['Ana'], others: 0, stage: 'on' })).toEqual({
      key: 'stageOn',
      values: { name: 'Ana' },
    });
    expect(joinedSentence({ names: ['Ana'], others: 0, stage: 'off' })).toEqual({
      key: 'stageOff',
      values: { name: 'Ana' },
    });
    expect(joinedSentence({ names: ['Ana'], others: 0 }).key).toBe('joined');
    expect(joinedSentence({ names: ['Ana'], others: 4 }).key).toBe('joinedMore');
  });
});

describe('the questions of a room', () => {
  const ID = '11111111-1111-4111-8111-111111111111';

  it('reads the shown question as who asked and what, and nothing else', () => {
    expect(
      parseShown({
        id: ID,
        from: { nickname: 'Ana', verified: true, userId: 'secret' },
        text: 'Hola',
        at: 'x',
      }),
    ).toEqual({ id: ID, from: { nickname: 'Ana', verified: true }, text: 'Hola' });
  });

  it.each([
    null,
    undefined,
    'x',
    {},
    { id: 'no', from: person, text: 'a' },
    { id: ID, from: person, text: '' },
  ])('reads %j as no question on screen', (value) => {
    expect(parseShown(value)).toBeNull();
  });

  it('reads the host’s list: rows that are not questions are left out, and `more` is a count', () => {
    const rows = [
      { id: ID, nickname: 'Ana', verified: true, text: 'Una' },
      { id: 'not-an-id', nickname: 'Luis', verified: false, text: 'Dos' },
      { id: ID, nickname: 5, text: 'Tres' },
      null,
    ];
    expect(parseQuestions({ items: rows, more: 3 })).toEqual({
      items: [{ id: ID, nickname: 'Ana', verified: true, text: 'Una' }],
      more: 3,
    });
    expect(parseQuestions({ items: rows, more: -2 }).more).toBe(0);
    expect(parseQuestions({ items: rows, more: 'a lot' }).more).toBe(0);
    expect(parseQuestions(undefined)).toBe(NO_QUESTIONS);
    expect(parseQuestions({ items: 'x' })).toEqual({ items: [], more: 0 });
  });

  it('reads the rows of who is watching with the flags of protocol 4 only when they are booleans', () => {
    expect(
      parseViewerRows([
        { viewerId: 'a', nickname: 'Ana', verified: true, canMod: true, moderator: false },
        { viewerId: 'b', nickname: 'Luis', onCamera: true, canGuest: 'yes' },
        { nickname: 'no id' },
        'x',
      ]),
    ).toEqual([
      { viewerId: 'a', nickname: 'Ana', verified: true, canMod: true, moderator: false },
      { viewerId: 'b', nickname: 'Luis', verified: false, onCamera: true },
    ]);
    expect(parseViewerRows(undefined)).toEqual([]);
  });
});
