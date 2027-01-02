/**
 * Pure rules of the room's fourth delivery: who may do what (host, moderator, guest, viewer), what a
 * moderator's `kick` does, how a naming ends, and the open questions of a room. The sockets and the
 * reads are the gateway's and `swipe-live-room.service.ts`'s; nothing here awaits.
 *
 * Protocol 4 reaches only a socket that sent `v: 4`: for a page of version 1, 2 or 3 the room is as
 * it was (no new message, and a moderator's row set by another tab means nothing to it).
 *
 * CASE TABLE (every row has a unit test in swipe-live-room.rules.spec.ts)
 *
 * What a message of each kind gets from each role (`verdict`; "ignored" is silence, as for the pin
 * today; a moderator who tries what is not theirs is told `FORBIDDEN`). A moderator who is also on
 * camera is `moderator-guest`: the guest's rights, and `FORBIDDEN` to the moderator's messages.
 *
 * | #  | Action                                              | host  | moderator | guest  | viewer |
 * |----|-----------------------------------------------------|-------|-----------|--------|--------|
 * | R1 | ask a question                                      | no    | yes       | no     | yes    |
 * | R2 | comments on or off                                  | yes   | yes       | no     | no     |
 * | R3 | remove a person (the rules of `kickOutcome`)        | yes   | yes       | no     | no     |
 * | R4 | pin, invite, accept, decline, take off camera,      | yes   | FORBIDDEN | no     | no     |
 * |    | show or finish a question, name a moderator, end    |       |           |        |        |
 * | R5 | a moderator on camera: R2, R3, R4                   |       | FORBIDDEN |        |        |
 * | R6 | a moderator on a page below 4: the same as a viewer |       | no        |        |        |
 *
 * What a `kick` does (`kickOutcome`; the sender is the host or a moderator; "gone" is `VIEWER_GONE`
 * by `viewerId` and `COMMENT_GONE` by `commentId`; the host keeps today's silence for a person who
 * is not there when asked by `viewerId`):
 *
 * | #  | Sender, target                                                    | Outcome           |
 * |----|-------------------------------------------------------------------|-------------------|
 * | K1 | host, a person in the room (any role but the host)                | remove            |
 * | K2 | host, by `viewerId`, nobody there                                 | ignore            |
 * | K3 | host, by `commentId`, no such comment, or the host's own          | `COMMENT_GONE`    |
 * | K4 | moderator, with `block`                                           | `FORBIDDEN`       |
 * | K5 | moderator, a person who has a block with them                     | gone              |
 * | K6 | moderator, nobody there, or a comment that is not there           | gone              |
 * | K7 | moderator, the host                                               | `FORBIDDEN`       |
 * | K8 | moderator, a guest on camera, or a moderator                      | `FORBIDDEN`       |
 * | K9 | moderator, a plain viewer, or the author of a comment who left    | remove            |
 *
 * How a naming ends (`namingOutcome`; one write, "where kicked_at is null", one at a time per
 * person, and what can have changed during it is read again):
 *
 * | #  | The write and the room afterwards                                     | Outcome         |
 * |----|-----------------------------------------------------------------------|-----------------|
 * | N1 | the write changed nothing (removed, no row) or failed                 | `unavailable`   |
 * | N2 | written, the person still in the room, not removed, nothing newer     | `effective`     |
 * | N3 | written, but the person left, was removed or the room is gone         | `undo`          |
 * | N4 | written, but a newer naming or unnaming of that person came          | `superseded`    |
 *
 * A target of a naming (`namingTarget`): the person in the room, on a page of protocol 4 (N5); the
 * host, somebody absent or a page below 4 is `VIEWER_GONE` (N6).
 *
 * Questions (`LiveQuestions`):
 *
 * | #  | Case                                                                | Outcome           |
 * |----|---------------------------------------------------------------------|-------------------|
 * | Q1 | a question is asked                                                 | open, last        |
 * | Q2 | the host lists                                                      | oldest 20, `more` |
 * | Q3 | show an open question                                               | it is the shown   |
 * | Q4 | show another                                                        | replaces; the first stays open |
 * | Q5 | show one that is not open                                           | `QUESTION_GONE`   |
 * | Q6 | done, one that is not shown                                         | leaves the list   |
 * | Q7 | done, the shown one                                                 | list and screen   |
 * | Q8 | done, one that is not open                                          | `QUESTION_GONE`   |
 * | Q9 | an author is removed, blocked by the host or loses standing         | their questions go; the shown one too |
 * | Q10| an author leaves the page                                           | nothing changes   |
 * | Q11| who sees the shown one                                              | not somebody with a block with the author |
 */

/** The protocol of this delivery: questions, moderators, and the host's `commentId` removal. */
export const LIVE_ROOM_PROTOCOL_VERSION = 4;
/**
 * The protocol of the recordings: `ready` says `record` and `recording`, and `recording { on }` follows
 * the recorder. A page below it that meets a recorded Live gets `RELOAD` and the close 4010: it could
 * never read "never recorded" there.
 */
export const LIVE_RECORD_PROTOCOL_VERSION = 5;
/** The close code that goes with `RELOAD`. */
export const LIVE_RELOAD_CLOSE = 4010;
/** The host's list shows this many open questions (a size for a phone); `more` counts the rest. */
export const LIVE_QUESTIONS_LISTED = 20;
/** The host's list of questions goes out at most this often. */
export const LIVE_QUESTIONS_EVERY_MS = 1_000;

export type RoomRole = 'host' | 'moderator' | 'moderator-guest' | 'guest' | 'viewer';

export type RoomAction =
  | 'question'
  | 'comments-switch'
  | 'kick'
  /** pin, unpin, guest-invite, guest-accept, guest-decline, guest-off, question-show, question-done, moderator, end */
  | 'host-only';

export type Verdict = 'allow' | 'ignore' | 'forbidden';

/**
 * The role of a person with a socket in the room, for the messages of protocol 4: a moderator of an
 * older page is a viewer, and one on camera has both roles.
 */
export function roleOf(facts: {
  isHost: boolean;
  isModerator: boolean;
  onCamera: boolean;
  v4: boolean;
}): RoomRole {
  if (facts.isHost) return 'host';
  if (facts.isModerator && facts.v4) return facts.onCamera ? 'moderator-guest' : 'moderator';
  return facts.onCamera ? 'guest' : 'viewer';
}

export function verdict(role: RoomRole, action: RoomAction): Verdict {
  if (role === 'host') return action === 'question' ? 'ignore' : 'allow';
  if (role === 'moderator') return action === 'host-only' ? 'forbidden' : 'allow';
  if (role === 'moderator-guest') return action === 'question' ? 'ignore' : 'forbidden';
  if (role === 'guest') return 'ignore';
  // A viewer: asks, and nothing else.
  return action === 'question' ? 'allow' : 'ignore';
}

export type KickOutcome = 'remove' | 'ignore' | 'forbidden' | 'viewer-gone' | 'comment-gone';

export interface KickFacts {
  sender: 'host' | 'moderator';
  by: 'viewerId' | 'commentId';
  block: boolean;
  /** What is at the target: nobody (or a comment not there), the host, a guest on camera, a moderator, a plain viewer. */
  target: 'absent' | 'host' | 'guest' | 'moderator' | 'viewer';
  /** The target has a block with the sender. */
  blockedWithSender: boolean;
}

export function kickOutcome(facts: KickFacts): KickOutcome {
  const gone = facts.by === 'commentId' ? 'comment-gone' : 'viewer-gone';
  if (facts.sender === 'host') {
    if (facts.target === 'absent') return facts.by === 'commentId' ? 'comment-gone' : 'ignore';
    if (facts.target === 'host') return facts.by === 'commentId' ? 'comment-gone' : 'ignore';
    return 'remove';
  }
  // A moderator can never deduce a block: it is answered as nobody there, before anything else
  // about the target is said, and what is not theirs to touch is `FORBIDDEN`.
  if (facts.block) return 'forbidden';
  if (facts.blockedWithSender || facts.target === 'absent') return gone;
  if (facts.target === 'viewer') return 'remove';
  return 'forbidden';
}

export type NamingTarget = 'ok' | 'gone';

export function namingTarget(facts: {
  present: boolean;
  isHost: boolean;
  v4: boolean;
}): NamingTarget {
  return facts.present && !facts.isHost && facts.v4 ? 'ok' : 'gone';
}

export type NamingOutcome = 'effective' | 'unavailable' | 'undo' | 'superseded';

export function namingOutcome(facts: {
  /** The conditional write changed a row. */
  written: boolean;
  /** The room is the same, the person's socket is still in it and they were not removed. */
  stillThere: boolean;
  /** No newer naming or unnaming of that person came while it waited. */
  latest: boolean;
}): NamingOutcome {
  if (!facts.written) return 'unavailable';
  if (!facts.latest) return 'superseded';
  return facts.stillThere ? 'effective' : 'undo';
}

/** A question as the room keeps it, until it is done, its author is removed, or the Live ends. */
export interface LiveQuestion {
  id: string;
  userId: string;
  nickname: string;
  verified: boolean;
  text: string;
  at: string;
}

export interface QuestionView {
  id: string;
  nickname: string;
  verified: boolean;
  text: string;
  at: string;
}

export const questionView = (question: LiveQuestion): QuestionView => ({
  id: question.id,
  nickname: question.nickname,
  verified: question.verified,
  text: question.text,
  at: question.at,
});

/** What the shown question is for somebody: nothing when they have a block with its author. */
export function shownTo(
  shown: LiveQuestion | null,
  blockedWithReader: ReadonlySet<string> | undefined,
): { id: string; from: { nickname: string; verified: boolean }; text: string; at: string } | null {
  if (!shown || blockedWithReader?.has(shown.userId)) return null;
  return {
    id: shown.id,
    from: { nickname: shown.nickname, verified: shown.verified },
    text: shown.text,
    at: shown.at,
  };
}

/** The open questions of one room, oldest first. Memory only: nothing here is stored. */
export class LiveQuestions {
  private readonly open = new Map<string, LiveQuestion>();
  private shownId: string | null = null;
  /** A copy of the question on screen: it outlives nothing, but it is read after `done` of others. */
  private shownCopy: LiveQuestion | null = null;

  get size(): number {
    return this.open.size;
  }

  get shown(): LiveQuestion | null {
    return this.shownCopy;
  }

  add(question: LiveQuestion): void {
    this.open.set(question.id, question);
  }

  /** The accounts that have an open question (the shown one is among them). */
  authors(): string[] {
    return [...new Set([...this.open.values()].map((question) => question.userId))];
  }

  /** Q2: the oldest 20, and how many more there are. */
  listed(): { items: QuestionView[]; more: number } {
    const items: QuestionView[] = [];
    for (const question of this.open.values()) {
      if (items.length === LIVE_QUESTIONS_LISTED) break;
      items.push(questionView(question));
    }
    return { items, more: this.open.size - items.length };
  }

  /** Q3, Q4: the question becomes the shown one (the one it replaces stays open); null for Q5. */
  show(id: string): LiveQuestion | null {
    const question = this.open.get(id);
    if (!question) return null;
    this.shownId = id;
    this.shownCopy = question;
    return question;
  }

  /** Q6, Q7: false for Q8. `cleared` says the screen's line went with it. */
  done(id: string): { found: boolean; cleared: boolean } {
    if (!this.open.delete(id)) return { found: false, cleared: false };
    const cleared = this.shownId === id;
    if (cleared) this.clearShown();
    return { found: true, cleared };
  }

  /** Q9: whatever the person asked goes, and so does their line on screen. */
  removeAuthor(userId: string): { removed: number; cleared: boolean } {
    let removed = 0;
    for (const [id, question] of this.open) {
      if (question.userId !== userId) continue;
      this.open.delete(id);
      removed += 1;
    }
    const cleared = this.shownCopy?.userId === userId;
    if (cleared) this.clearShown();
    return { removed, cleared };
  }

  /** The host's page is older than 4: nothing is on screen (the questions wait). */
  clearShown(): boolean {
    const had = this.shownCopy !== null;
    this.shownId = null;
    this.shownCopy = null;
    return had;
  }
}
