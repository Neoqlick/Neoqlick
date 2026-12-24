import { describe, expect, it } from 'vitest';
import {
  kickOutcome,
  LIVE_QUESTIONS_LISTED,
  LiveQuestions,
  namingOutcome,
  namingTarget,
  roleOf,
  shownTo,
  verdict,
  type KickFacts,
  type LiveQuestion,
} from './swipe-live-room.rules.js';

const ask = (n: number, userId = `user-${n}`): LiveQuestion => ({
  id: `q-${n}`,
  userId,
  nickname: `Nick ${n}`,
  verified: n % 2 === 0,
  text: `Question ${n}`,
  at: `2026-12-24T10:00:${String(n % 60).padStart(2, '0')}.000Z`,
});

const role = (over: Partial<Parameters<typeof roleOf>[0]> = {}) =>
  roleOf({ isHost: false, isModerator: false, onCamera: false, v4: true, ...over });

describe('swipe-live-room rules: who may do what', () => {
  it('R1 a question: a moderator and a viewer may, the host and a guest are ignored', () => {
    expect(verdict(role({ isHost: true }), 'question')).toBe('ignore');
    expect(verdict(role({ isModerator: true }), 'question')).toBe('allow');
    expect(verdict(role({ onCamera: true }), 'question')).toBe('ignore');
    expect(verdict(role(), 'question')).toBe('allow');
  });

  it('R2 the comments switch: the host and a moderator; a guest and a viewer are ignored', () => {
    expect(verdict(role({ isHost: true }), 'comments-switch')).toBe('allow');
    expect(verdict(role({ isModerator: true }), 'comments-switch')).toBe('allow');
    expect(verdict(role({ onCamera: true }), 'comments-switch')).toBe('ignore');
    expect(verdict(role(), 'comments-switch')).toBe('ignore');
  });

  it('R3 removing a person: the host and a moderator; a guest and a viewer are ignored', () => {
    expect(verdict(role({ isHost: true }), 'kick')).toBe('allow');
    expect(verdict(role({ isModerator: true }), 'kick')).toBe('allow');
    expect(verdict(role({ onCamera: true }), 'kick')).toBe('ignore');
    expect(verdict(role(), 'kick')).toBe('ignore');
  });

  it('R4 what only the host does: FORBIDDEN to a moderator, ignored for a guest and a viewer', () => {
    expect(verdict(role({ isHost: true }), 'host-only')).toBe('allow');
    expect(verdict(role({ isModerator: true }), 'host-only')).toBe('forbidden');
    expect(verdict(role({ onCamera: true }), 'host-only')).toBe('ignore');
    expect(verdict(role(), 'host-only')).toBe('ignore');
  });

  it('R5 a moderator on camera: FORBIDDEN to the moderator messages, and no question as a guest', () => {
    const both = role({ isModerator: true, onCamera: true });
    expect(both).toBe('moderator-guest');
    expect(verdict(both, 'comments-switch')).toBe('forbidden');
    expect(verdict(both, 'kick')).toBe('forbidden');
    expect(verdict(both, 'host-only')).toBe('forbidden');
    expect(verdict(both, 'question')).toBe('ignore');
  });

  it('R6 a moderator on a page below 4 is a viewer: nothing of a moderator reaches it', () => {
    const older = role({ isModerator: true, v4: false });
    expect(older).toBe('viewer');
    expect(verdict(older, 'kick')).toBe('ignore');
    expect(verdict(older, 'comments-switch')).toBe('ignore');
  });
});

const facts = (over: Partial<KickFacts>): KickFacts => ({
  sender: 'moderator',
  by: 'viewerId',
  block: false,
  target: 'viewer',
  blockedWithSender: false,
  ...over,
});

describe('swipe-live-room rules: what a kick does', () => {
  it('K1 the host removes a person of any role but the host', () => {
    for (const target of ['viewer', 'guest', 'moderator'] as const) {
      expect(kickOutcome(facts({ sender: 'host', target }))).toBe('remove');
      expect(kickOutcome(facts({ sender: 'host', target, block: true }))).toBe('remove');
    }
  });

  it('K2 the host, by viewerId, nobody there: silence, as today', () => {
    expect(kickOutcome(facts({ sender: 'host', target: 'absent' }))).toBe('ignore');
  });

  it('K3 the host, by commentId, a comment that is not there or is the host: COMMENT_GONE', () => {
    expect(kickOutcome(facts({ sender: 'host', by: 'commentId', target: 'absent' }))).toBe(
      'comment-gone',
    );
    expect(kickOutcome(facts({ sender: 'host', by: 'commentId', target: 'host' }))).toBe(
      'comment-gone',
    );
  });

  it('K4 a moderator with the block flag: FORBIDDEN, whoever the target is', () => {
    for (const target of ['viewer', 'absent', 'host', 'guest', 'moderator'] as const) {
      expect(kickOutcome(facts({ block: true, target }))).toBe('forbidden');
    }
    expect(kickOutcome(facts({ block: true, blockedWithSender: true }))).toBe('forbidden');
  });

  it('K5 a moderator, a person who has a block with them: gone, never FORBIDDEN', () => {
    for (const target of ['viewer', 'guest', 'moderator'] as const) {
      expect(kickOutcome(facts({ target, blockedWithSender: true }))).toBe('viewer-gone');
      expect(kickOutcome(facts({ target, by: 'commentId', blockedWithSender: true }))).toBe(
        'comment-gone',
      );
    }
  });

  it('K6 a moderator, nobody there or a comment that is not there: gone', () => {
    expect(kickOutcome(facts({ target: 'absent' }))).toBe('viewer-gone');
    expect(kickOutcome(facts({ target: 'absent', by: 'commentId' }))).toBe('comment-gone');
  });

  it('K7 a moderator, the host: FORBIDDEN', () => {
    expect(kickOutcome(facts({ target: 'host' }))).toBe('forbidden');
    expect(kickOutcome(facts({ target: 'host', by: 'commentId' }))).toBe('forbidden');
  });

  it('K8 a moderator, a guest on camera or a moderator: FORBIDDEN', () => {
    expect(kickOutcome(facts({ target: 'guest' }))).toBe('forbidden');
    expect(kickOutcome(facts({ target: 'moderator' }))).toBe('forbidden');
  });

  it('K9 a moderator, a plain viewer (or the author of a comment who left): the removal', () => {
    expect(kickOutcome(facts({ target: 'viewer' }))).toBe('remove');
    expect(kickOutcome(facts({ target: 'viewer', by: 'commentId' }))).toBe('remove');
  });
});

describe('swipe-live-room rules: how a naming ends', () => {
  it('N1 the write changed nothing: unavailable', () => {
    expect(namingOutcome({ written: false, stillThere: true, latest: true })).toBe('unavailable');
    expect(namingOutcome({ written: false, stillThere: false, latest: false })).toBe('unavailable');
  });

  it('N2 written, the person is there and nothing is newer: effective', () => {
    expect(namingOutcome({ written: true, stillThere: true, latest: true })).toBe('effective');
  });

  it('N3 written, but the person left or was removed: undone', () => {
    expect(namingOutcome({ written: true, stillThere: false, latest: true })).toBe('undo');
  });

  it('N4 written, but something newer came: superseded', () => {
    expect(namingOutcome({ written: true, stillThere: true, latest: false })).toBe('superseded');
    expect(namingOutcome({ written: true, stillThere: false, latest: false })).toBe('superseded');
  });

  it('N5 a person in the room on a page of protocol 4 can be named', () => {
    expect(namingTarget({ present: true, isHost: false, v4: true })).toBe('ok');
  });

  it('N6 nobody there, the host, or a page below 4: gone', () => {
    expect(namingTarget({ present: false, isHost: false, v4: true })).toBe('gone');
    expect(namingTarget({ present: true, isHost: true, v4: true })).toBe('gone');
    expect(namingTarget({ present: true, isHost: false, v4: false })).toBe('gone');
  });
});

describe('swipe-live-room rules: the open questions', () => {
  it('Q1 a question is asked: it is open, after the others', () => {
    const questions = new LiveQuestions();
    questions.add(ask(1));
    questions.add(ask(2));
    expect(questions.size).toBe(2);
    expect(questions.listed().items.map((item) => item.id)).toEqual(['q-1', 'q-2']);
  });

  it('Q2 the host lists the oldest 20 and how many more there are, with no id of the author', () => {
    const questions = new LiveQuestions();
    for (let n = 1; n <= LIVE_QUESTIONS_LISTED + 5; n += 1) questions.add(ask(n));
    const { items, more } = questions.listed();
    expect(items).toHaveLength(LIVE_QUESTIONS_LISTED);
    expect(items[0]?.id).toBe('q-1');
    expect(more).toBe(5);
    expect(Object.keys(items[0] ?? {}).toSorted()).toEqual([
      'at',
      'id',
      'nickname',
      'text',
      'verified',
    ]);
  });

  it('Q3 showing an open question makes it the shown one', () => {
    const questions = new LiveQuestions();
    questions.add(ask(1));
    expect(questions.show('q-1')?.id).toBe('q-1');
    expect(questions.shown?.id).toBe('q-1');
  });

  it('Q4 showing another replaces it, and the first stays open', () => {
    const questions = new LiveQuestions();
    questions.add(ask(1));
    questions.add(ask(2));
    questions.show('q-1');
    questions.show('q-2');
    expect(questions.shown?.id).toBe('q-2');
    expect(questions.listed().items.map((item) => item.id)).toEqual(['q-1', 'q-2']);
  });

  it('Q5 showing one that is not open is nothing, and the shown one stays', () => {
    const questions = new LiveQuestions();
    questions.add(ask(1));
    questions.show('q-1');
    expect(questions.show('q-9')).toBeNull();
    expect(questions.shown?.id).toBe('q-1');
  });

  it('Q6 done, one that is not shown: it leaves the list and the screen keeps its line', () => {
    const questions = new LiveQuestions();
    questions.add(ask(1));
    questions.add(ask(2));
    questions.show('q-1');
    expect(questions.done('q-2')).toEqual({ found: true, cleared: false });
    expect(questions.shown?.id).toBe('q-1');
    expect(questions.size).toBe(1);
  });

  it('Q7 done, the shown one: the list and the screen', () => {
    const questions = new LiveQuestions();
    questions.add(ask(1));
    questions.show('q-1');
    expect(questions.done('q-1')).toEqual({ found: true, cleared: true });
    expect(questions.shown).toBeNull();
    expect(questions.size).toBe(0);
  });

  it('Q8 done, one that is not open: nothing found', () => {
    const questions = new LiveQuestions();
    expect(questions.done('q-1')).toEqual({ found: false, cleared: false });
  });

  it('Q9 an author removed: their questions go, the others stay, and so does their shown line', () => {
    const questions = new LiveQuestions();
    questions.add(ask(1, 'ana'));
    questions.add(ask(2, 'ana'));
    questions.add(ask(3, 'bea'));
    questions.show('q-2');
    expect(questions.removeAuthor('ana')).toEqual({ removed: 2, cleared: true });
    expect(questions.shown).toBeNull();
    expect(questions.listed().items.map((item) => item.id)).toEqual(['q-3']);
    expect(questions.removeAuthor('nobody')).toEqual({ removed: 0, cleared: false });
  });

  it('Q10 an author who leaves the page is not in the rules: the memory has no such call', () => {
    // The room calls `removeAuthor` for a removal, a block by the host or a lost standing, and
    // nothing for a page that closes: so the question and the shown line stay.
    const questions = new LiveQuestions();
    questions.add(ask(1, 'ana'));
    questions.show('q-1');
    expect(questions.size).toBe(1);
    expect(questions.shown?.id).toBe('q-1');
  });

  it('Q11 the shown question is nothing for somebody with a block with its author', () => {
    const shown = ask(1, 'ana');
    expect(shownTo(shown, undefined)).toEqual({
      id: 'q-1',
      from: { nickname: 'Nick 1', verified: false },
      text: 'Question 1',
      at: shown.at,
    });
    expect(shownTo(shown, new Set(['bea']))).not.toBeNull();
    expect(shownTo(shown, new Set(['ana']))).toBeNull();
    expect(shownTo(null, undefined)).toBeNull();
  });

  it('the shown question carries no id of its author', () => {
    expect(JSON.stringify(shownTo(ask(1, 'secret-user-id'), undefined))).not.toContain(
      'secret-user-id',
    );
  });

  it('clearShown tells whether there was a line (a host on an older page ends it)', () => {
    const questions = new LiveQuestions();
    expect(questions.clearShown()).toBe(false);
    questions.add(ask(1));
    questions.show('q-1');
    expect(questions.clearShown()).toBe(true);
    expect(questions.size).toBe(1);
  });
});
