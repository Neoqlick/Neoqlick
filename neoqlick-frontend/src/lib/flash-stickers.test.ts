import { describe, expect, it } from 'vitest';
import { ANSWER_MAX } from './flash-composer/limits';
import {
  answerFailure,
  cleanAnswerText,
  holdsViewer,
  initialStickerState,
  parseViewStickers,
  reduceSticker,
  type StickerState,
  type ViewSticker,
} from './flash-stickers';

const at = { x: 0.5, y: 0.4, scale: 1, rotation: 0 };
const apiPoll = {
  id: 'p1',
  type: 'POLL',
  prompt: 'Tea?',
  options: ['Tea', 'Coffee'],
  ...at,
  myAnswer: null,
  results: null,
};

describe('reading the stickers of a view', () => {
  it('reads each kind with what the API sent', () => {
    const read = parseViewStickers([
      apiPoll,
      { id: 'q1', type: 'QUESTION', prompt: 'Ask', ...at, myAnswer: { text: 'hi' } },
      { id: 's1', type: 'SLIDER', prompt: 'How', emoji: '🔥', ...at, results: { average: 61 } },
      { id: 'm1', type: 'MENTION', matchId: 'match-1', ...at },
    ]);
    expect(read.map((one) => one.type)).toEqual(['POLL', 'QUESTION', 'SLIDER', 'MENTION']);
    expect(read[1]).toMatchObject({ myAnswer: { text: 'hi' } });
    expect(read[2]).toMatchObject({ results: { average: 61 } });
    expect(read[3]).toMatchObject({ matchId: 'match-1' });
  });

  it('draws nothing for a type it does not know, a mention with no match, or a broken entry', () => {
    expect(
      parseViewStickers([
        { id: 'x', type: 'GAME', prompt: 'x', ...at },
        { id: 'm', type: 'MENTION', nickname: 'ana', ...at },
        { id: 'p', type: 'POLL', prompt: 'x', options: ['a'], ...at },
        { type: 'QUESTION', prompt: 'no id' },
        { id: 'q', type: 'QUESTION', prompt: '' },
        'text',
        null,
      ]),
    ).toEqual([]);
    expect(parseViewStickers(undefined)).toEqual([]);
    expect(parseViewStickers({})).toEqual([]);
  });

  it('keeps a placement inside the ranges the composer knows', () => {
    const [one] = parseViewStickers([{ ...apiPoll, x: 3, y: -2, scale: 99, rotation: 5 }]);
    expect(one).toMatchObject({ x: 1, y: 0, scale: 4, rotation: 1 });
  });
});

describe('what an answer is kept as while it is typed', () => {
  it('turns control characters and overrides into spaces and stops at 200', () => {
    expect(cleanAnswerText('a\nb\u202ec')).toBe('a b c');
    expect(Array.from(cleanAnswerText('😀'.repeat(300)))).toHaveLength(ANSWER_MAX);
  });
});

describe('why the API refused an answer', () => {
  it.each([
    [409, 'ANSWERED', 'answered'],
    [404, undefined, 'gone'],
    [429, undefined, 'tooMany'],
    [400, 'CONTACT_SHARING', 'contact'],
    [400, 'OTHER', 'failed'],
    [409, 'OTHER', 'failed'],
    [500, undefined, 'failed'],
  ])('%s %s is %s', (status, code, expected) => {
    expect(answerFailure(status, code)).toBe(expected);
  });
});

describe('one sticker while its viewer answers', () => {
  const idle = initialStickerState(parseViewStickers([apiPoll])[0]!);

  it('starts answered when the viewer had answered before, with the results the API gave', () => {
    const [answered] = parseViewStickers([
      { ...apiPoll, myAnswer: { choice: 1 }, results: { percent: [40, 60] } },
    ]);
    expect(initialStickerState(answered!)).toEqual({
      phase: 'answered',
      answer: { choice: 1 },
      results: { percent: [40, 60] },
      note: null,
    });
    expect(idle).toEqual({ phase: 'idle', error: null });
  });

  it('never answers a sticker twice: a second send or draft is ignored once sent or sending', () => {
    const sending = reduceSticker(idle, { t: 'send', text: '', value: 0 });
    expect(sending.phase).toBe('sending');
    expect(reduceSticker(sending, { t: 'send', text: '', value: 1 })).toBe(sending);
    expect(reduceSticker(sending, { t: 'draft', text: 'x' })).toBe(sending);
    const done = reduceSticker(sending, {
      t: 'sent',
      answer: { choice: 0 },
      results: null,
    });
    expect(reduceSticker(done, { t: 'send', text: '', value: 0 })).toBe(done);
    expect(reduceSticker(done, { t: 'draft' })).toBe(done);
  });

  it('keeps what was written when a question fails, and goes back to idle when a poll fails', () => {
    const failedDraft = reduceSticker(
      { phase: 'sending', text: 'long text', value: 50 },
      { t: 'failed', why: 'failed', text: 'long text', value: 50, draft: true },
    );
    expect(failedDraft).toEqual({
      phase: 'drafting',
      text: 'long text',
      value: 50,
      error: 'failed',
    });
    expect(
      reduceSticker(
        { phase: 'sending', text: '', value: 0 },
        { t: 'failed', why: 'tooMany', text: '', value: 0, draft: false },
      ),
    ).toEqual({ phase: 'idle', error: 'tooMany' });
  });

  it('is answered, asking nothing again, when the API says it already was', () => {
    expect(
      reduceSticker(idle, { t: 'failed', why: 'answered', text: '', value: 0, draft: false }),
    ).toEqual({ phase: 'answered', answer: null, results: null, note: 'already' });
  });

  it('drops the draft on cancel, and leaves an answered sticker alone', () => {
    const drafting = reduceSticker(idle, { t: 'draft', text: 'x' });
    expect(reduceSticker(drafting, { t: 'cancel' })).toEqual({ phase: 'idle', error: null });
    const done = reduceSticker(idle, { t: 'sent', answer: { choice: 0 }, results: null });
    expect(reduceSticker(done, { t: 'cancel' })).toBe(done);
    expect(reduceSticker(done, { t: 'withdrawn' })).toMatchObject({ note: 'withdrawn' });
  });
});

describe('taking an answer back', () => {
  const answered: StickerState = {
    phase: 'answered',
    answer: { text: 'hi' },
    results: null,
    note: null,
  };

  it('is sent first, and holds the Flash while it is on its way', () => {
    const going = reduceSticker(answered, { t: 'withdrawStart' });
    expect(going).toEqual({ phase: 'withdrawing', answer: { text: 'hi' } });
    expect(holdsViewer(going, { pointerDown: false, focusInside: false })).toBe(true);
  });

  it('keeps the answer and flags the failure when it does not go through, and can be tried again', () => {
    const failed = reduceSticker(reduceSticker(answered, { t: 'withdrawStart' }), {
      t: 'withdrawFailed',
    });
    expect(failed).toMatchObject({
      phase: 'answered',
      answer: { text: 'hi' },
      withdrawFailed: true,
    });
    expect(holdsViewer(failed, { pointerDown: true, focusInside: true })).toBe(false);
    expect(reduceSticker(failed, { t: 'withdrawStart' }).phase).toBe('withdrawing');
  });

  it('ignores a withdrawal of what is not answered, or already taken back', () => {
    const idle: StickerState = { phase: 'idle', error: null };
    expect(reduceSticker(idle, { t: 'withdrawStart' })).toBe(idle);
    expect(reduceSticker(idle, { t: 'withdrawFailed' })).toBe(idle);
    const taken = reduceSticker(answered, { t: 'withdrawn' });
    expect(reduceSticker(taken, { t: 'withdrawStart' })).toBe(taken);
  });
});

describe('when a sticker holds the viewer', () => {
  const still = { pointerDown: false, focusInside: false };
  const states: Record<string, StickerState> = {
    idle: { phase: 'idle', error: null },
    drafting: { phase: 'drafting', text: '', value: 50, error: null },
    sending: { phase: 'sending', text: '', value: 50 },
    answered: { phase: 'answered', answer: { choice: 0 }, results: null, note: null },
  };

  it('holds while drafting or sending, with nobody touching it', () => {
    expect(holdsViewer(states.drafting!, still)).toBe(true);
    expect(holdsViewer(states.sending!, still)).toBe(true);
    expect(holdsViewer(states.idle!, still)).toBe(false);
  });

  it('holds an unanswered sticker while pressed or keyboard-focused, and an answered one never', () => {
    expect(holdsViewer(states.idle!, { pointerDown: true, focusInside: false })).toBe(true);
    expect(holdsViewer(states.idle!, { pointerDown: false, focusInside: true })).toBe(true);
    expect(holdsViewer(states.answered!, { pointerDown: true, focusInside: true })).toBe(false);
  });

  it('never holds for a mention', () => {
    const mention = parseViewStickers([
      { id: 'm', type: 'MENTION', matchId: 'x', ...at },
    ])[0] as ViewSticker;
    expect(holdsViewer(initialStickerState(mention), still)).toBe(false);
  });
});
