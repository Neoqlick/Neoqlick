import { randomUUID } from 'node:crypto';
import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { sharesContact } from './swipe-chat-guard.js';
import { LIVE_TRANSCRIPT_MAX } from './swipe-live.rules.js';
import type { LiveTranscriptLine } from './swipe-live.repository.js';
import type { LiveWsClientMessage } from './swipe-live.schemas.js';
import { SwipeLiveService } from './swipe-live.service.js';
import { SwipeLiveHiddenWordsService } from './swipe-live-hidden-words.service.js';
import {
  kickOutcome,
  LIVE_QUESTIONS_EVERY_MS,
  namingOutcome,
  namingTarget,
  roleOf,
  shownTo,
  verdict,
  type KickOutcome,
  type LiveQuestion,
} from './swipe-live-room.rules.js';
import type { LiveConnection, LiveRoom } from './swipe-live-room.types.js';
import { SwipeLiveStageService } from './swipe-live-stage.service.js';
import type { OpenGuest } from './swipe-live-guest.repository.js';

/** A write of the room's rows is tried this many times, with a growing pause between tries. */
const WRITE_ATTEMPTS = 3;
const WRITE_PAUSE_MS = 50;

/**
 * What kind of fault this was, never its message: a database error carries the query's values, and
 * here those are made of a comment's or a question's text.
 */
export function errorKind(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === 'string' ? `${error.name} ${code}` : error.name;
  }
  return 'unknown';
}

/** What the gateway lends: its sockets and the few things only it does. */
export interface RoomSink {
  /** The room is still the one the gateway holds (not closed, not made again). */
  isOpen(room: LiveRoom): boolean;
  send(conn: LiveConnection, message: Record<string, unknown>): void;
  /** The host and the viewers who have joined (their blocks are loaded). */
  recipients(room: LiveRoom): LiveConnection[];
  /** The host's removal of a person: sockets closed, no return, off camera, the SFU told. */
  removePerson(room: LiveRoom, person: { userId: string; nickname: string }, block: boolean): void;
  /** The comments switch, stored with the host's id. */
  setCommentsOn(room: LiveRoom, on: boolean): void;
  /** The list of viewers changed: it goes out as the count does, grouped. */
  refreshList(room: LiveRoom): void;
}

type QuestionMessage = Extract<LiveWsClientMessage, { type: 'question' }>;
type KickMessage = Extract<LiveWsClientMessage, { type: 'kick' }>;

/**
 * The room's fourth delivery on the API: questions, moderators and what each role may do. The
 * gateway passes messages in and lends its sockets (`RoomSink`); the rules are in
 * `swipe-live-room.rules.ts`. Every action reads the role at the moment it runs and again after any
 * wait; nothing here ever logs a person's text.
 */
@Injectable()
export class SwipeLiveRoomService implements OnModuleDestroy {
  private readonly logger = new Logger(SwipeLiveRoomService.name);
  /** The pauses between tries of a write, by room: each can be cut short, and none outlives its room. */
  private readonly pauses = new Map<LiveRoom, Set<() => void>>();
  private stopping = false;
  private sink: RoomSink | null = null;

  constructor(
    private readonly live: SwipeLiveService,
    private readonly hiddenWords: SwipeLiveHiddenWordsService,
    private readonly stage: SwipeLiveStageService,
  ) {}

  onModuleDestroy(): void {
    this.stopping = true;
    for (const room of this.pauses.keys()) this.roomClosed(room);
  }

  /** The room is over: a write waiting between tries stops waiting and tries once more. */
  roomClosed(room: LiveRoom): void {
    for (const cut of this.pauses.get(room) ?? []) cut();
    this.pauses.delete(room);
  }

  /** Waits; false when the room closed or the API stopped meanwhile. No timer is left behind. */
  private pause(room: LiveRoom, ms: number): Promise<boolean> {
    // The write that failed may have ended after the room did: nobody would cut this one.
    if (this.stopping || !this.out.isOpen(room)) return Promise.resolve(false);
    return new Promise((resolve) => {
      const cuts = this.pauses.get(room) ?? new Set<() => void>();
      this.pauses.set(room, cuts);
      const end = (waited: boolean): void => {
        clearTimeout(timer);
        cuts.delete(cut);
        if (cuts.size === 0) this.pauses.delete(room);
        resolve(waited);
      };
      const timer = setTimeout(() => end(true), ms);
      const cut = (): void => end(false);
      cuts.add(cut);
    });
  }

  attach(sink: RoomSink): void {
    this.sink = sink;
  }

  private get out(): RoomSink {
    if (!this.sink) throw new Error('The room service has no gateway');
    return this.sink;
  }

  // ---- The queue of one author -----------------------------------------------------------------

  /**
   * Runs `work` after everything the same author sent before it that is still waiting (a comment
   * and a question share the one queue, so their order never changes); the room's map holds the tail.
   */
  enqueue(room: LiveRoom, userId: string, work: () => Promise<void>, what: string): void {
    const previous = room.checking.get(userId) ?? Promise.resolve();
    const turn: Promise<void> = previous
      .then(work)
      .catch((error: unknown) => {
        this.logger.error(`Swipe Live ${what} check failed: ${errorKind(error)}`);
      })
      .finally(() => {
        if (room.checking.get(userId) === turn) room.checking.delete(userId);
      });
    room.checking.set(userId, turn);
  }

  // ---- Who is who -------------------------------------------------------------------------------

  /** A moderator now: named, on a page of protocol 4, with a socket in the room. */
  isModerator(room: LiveRoom, conn: LiveConnection): boolean {
    return (
      conn.v4 &&
      conn.admitted &&
      conn.session?.role === 'viewer' &&
      room.viewers.get(conn.id) === conn &&
      room.moderators.has(conn.session.userId)
    );
  }

  private onCamera(guests: readonly OpenGuest[], userId: string): boolean {
    return guests.some((guest) => guest.userId === userId);
  }

  /**
   * What a moderator's message gets, read now (the people on camera are the stage's list, kept in
   * memory when it is not stale) and checked again by the caller after the wait.
   */
  private async moderatorGate(
    room: LiveRoom,
    conn: LiveConnection,
    action: 'comments-switch' | 'kick',
  ): Promise<{ guests: readonly OpenGuest[] } | null> {
    if (!this.isModerator(room, conn) || !conn.session) return null;
    const userId = conn.session.userId;
    const guests = await this.stage.preload(room.streamId);
    // After the wait: still the room, still their socket, still a moderator.
    if (!this.out.isOpen(room) || !this.isModerator(room, conn)) return null;
    const role = roleOf({
      isHost: false,
      isModerator: true,
      onCamera: this.onCamera(guests, userId),
      v4: conn.v4,
    });
    if (verdict(role, action) === 'forbidden') {
      this.out.send(conn, { type: 'error', code: 'FORBIDDEN' });
      return null;
    }
    return { guests };
  }

  /** A moderator tried what only the host does: `FORBIDDEN`. Anybody else is ignored, as today. */
  hostOnly(room: LiveRoom, conn: LiveConnection): void {
    if (!conn.v4 || !conn.session) return;
    if (conn.session.role === 'viewer' && room.moderators.has(conn.session.userId)) {
      this.out.send(conn, { type: 'error', code: 'FORBIDDEN' });
    }
  }

  // ---- What `ready` and the lists carry -------------------------------------------------------

  /** The host's page joined (or came back): whether it speaks protocol 4 decides if questions are asked. */
  hostJoined(room: LiveRoom, host: LiveConnection): void {
    const before = room.hostV4;
    room.hostV4 = host.v4;
    if (before === room.hostV4) return;
    for (const to of this.out.recipients(room)) {
      if (to.v4 && to !== host) this.out.send(to, { type: 'asking', on: room.hostV4 });
    }
    // An older page cannot show a question: the one on screen ends (the others wait in memory).
    if (!room.hostV4 && room.questions.clearShown()) this.sendShown(room);
  }

  /** What `ready` adds for a page of protocol 4. `onCamera` is the list read for the page. */
  readyFor(
    room: LiveRoom,
    to: LiveConnection,
    onCamera: readonly OpenGuest[],
  ): Record<string, unknown> {
    const userId = to.session?.userId ?? '';
    const fields: Record<string, unknown> = {
      asking: room.hostV4,
      shown: shownTo(room.questions.shown, room.blocks.get(userId)),
    };
    if (to.session?.role === 'host') {
      fields.questions = room.questions.listed();
      return fields;
    }
    const moderator = room.moderators.has(userId);
    fields.moderator = moderator;
    if (moderator) {
      fields.viewers = this.moderatorRows(room, to, onCamera);
      fields.viewerCount = this.countFor(room, to);
    }
    return fields;
  }

  /** The rows of the host's list of viewers; a page of protocol 4 also gets `moderator` and `canMod`. */
  hostRows(room: LiveRoom, host: LiveConnection): Record<string, unknown>[] {
    return [...room.viewers.values()].map((viewer) => ({
      viewerId: viewer.id,
      nickname: viewer.session?.nickname ?? '—',
      verified: viewer.session?.verified ?? false,
      ...(host.v3 ? { canGuest: viewer.v3 } : {}),
      ...(host.v4
        ? { moderator: room.moderators.has(viewer.session?.userId ?? ''), canMod: viewer.v4 }
        : {}),
    }));
  }

  /** What a moderator sees of the viewers: nobody they have a block with. */
  private moderatorRows(
    room: LiveRoom,
    to: LiveConnection,
    onCamera: readonly OpenGuest[],
  ): Record<string, unknown>[] {
    const blocked = room.blocks.get(to.session?.userId ?? '');
    const rows: Record<string, unknown>[] = [];
    for (const viewer of room.viewers.values()) {
      // Somebody whose blocks are still loading is not in the list yet, nor in the count.
      if (!viewer.admitted) continue;
      const userId = viewer.session?.userId ?? '';
      if (viewer !== to && blocked?.has(userId)) continue;
      rows.push({
        viewerId: viewer.id,
        nickname: viewer.session?.nickname ?? '—',
        verified: viewer.session?.verified ?? false,
        moderator: room.moderators.has(userId),
        onCamera: this.onCamera(onCamera, userId),
      });
    }
    return rows;
  }

  /** How many are watching, as this person may know it: a moderator's count leaves out their blocks. */
  countFor(room: LiveRoom, to: LiveConnection): number {
    if (!to.v4 || !room.moderators.has(to.session?.userId ?? '')) return room.viewers.size;
    const blocked = room.blocks.get(to.session?.userId ?? '');
    let count = 0;
    for (const viewer of room.viewers.values()) {
      if (!viewer.admitted) continue;
      if (viewer === to || !blocked?.has(viewer.session?.userId ?? '')) count += 1;
    }
    return count;
  }

  /** The list reaches each moderator: their rows, read with the people on camera. */
  sendModeratorLists(room: LiveRoom): void {
    const moderators = [...room.viewers.values()].filter((viewer) =>
      this.isModerator(room, viewer),
    );
    if (moderators.length === 0) return;
    this.stage
      .preload(room.streamId)
      .then((guests) => {
        if (!this.out.isOpen(room)) return;
        for (const moderator of moderators) {
          // Still a moderator, still there, as they are now.
          if (!this.isModerator(room, moderator)) continue;
          const rows = this.moderatorRows(room, moderator, guests);
          this.out.send(moderator, { type: 'viewers', count: rows.length, list: rows });
        }
      })
      .catch((error: unknown) => {
        this.logger.error(`Swipe Live moderators' list failed: ${errorKind(error)}`);
      });
  }

  /** Somebody left the room: the host and the moderators who may know them are told. */
  viewerLeft(room: LiveRoom, viewerId: string, userId: string, admitted = true): void {
    if (room.host) this.out.send(room.host, { type: 'viewer-left', viewerId });
    // A moderator never heard of somebody whose blocks were still loading.
    if (!admitted) return;
    for (const viewer of room.viewers.values()) {
      if (!this.isModerator(room, viewer)) continue;
      if (room.blocks.get(viewer.session?.userId ?? '')?.has(userId)) continue;
      this.out.send(viewer, { type: 'viewer-left', viewerId });
    }
  }

  // ---- Questions ------------------------------------------------------------------------------------

  /** `question { text }`: the same checks as a comment, and the same brake; the queue is the author's. */
  question(
    room: LiveRoom,
    conn: LiveConnection,
    message: QuestionMessage,
    brake: () => boolean,
  ): void {
    const session = conn.session;
    if (!session || !conn.v4 || !conn.admitted) return;
    // Ignored from the host; a guest is found out on the author's turn (it reads the stage).
    if (session.role === 'host') return;
    if (!room.hostV4) {
      this.out.send(conn, { type: 'error', code: 'UNAVAILABLE' });
      return;
    }
    if (!room.commentsOn) {
      this.out.send(conn, { type: 'error', code: 'COMMENTS_OFF' });
      return;
    }
    if (!brake()) {
      this.out.send(conn, { type: 'error', code: 'RATE_LIMIT' });
      return;
    }
    if (sharesContact(message.text)) {
      this.out.send(conn, { type: 'error', code: 'CONTACT_BLOCKED' });
      return;
    }
    const asked: LiveQuestion = {
      id: randomUUID(),
      userId: session.userId,
      nickname: session.nickname,
      verified: session.verified,
      text: message.text,
      at: new Date().toISOString(),
    };
    this.enqueue(room, session.userId, () => this.checkQuestion(room, conn, asked), 'question');
  }

  /**
   * One question after its turn: not from a guest, then the host's hidden words (if they may have
   * any), then what can have changed during the waits is read again, and it is kept. A question with
   * a hidden word, or whose words cannot be read, goes nowhere and the author is told nothing: no
   * line of theirs is ever different. Nothing here logs the text.
   */
  private async checkQuestion(
    room: LiveRoom,
    conn: LiveConnection,
    asked: LiveQuestion,
  ): Promise<void> {
    let hidden = false;
    if (room.hostHasWords) {
      try {
        hidden = await this.hiddenWords.matches(room.hostUserId, asked.text);
      } catch (error) {
        hidden = true;
        this.logger.warn(`Swipe Live hidden words could not be read: ${errorKind(error)}`);
      }
    }
    const guests = await this.stage.preload(room.streamId);
    // After the waits: the room, the author's place in it (not gone, removed, blocked by the host
    // or on camera now), the host's page and the comments switch, all as they are now.
    if (!this.out.isOpen(room)) return;
    if (room.viewers.get(conn.id) !== conn || !conn.admitted || !conn.session) return;
    if (room.kickedUsers.has(conn.session.userId)) return;
    if (this.onCamera(guests, conn.session.userId)) return;
    if (!room.hostV4) {
      this.out.send(conn, { type: 'error', code: 'UNAVAILABLE' });
      return;
    }
    if (!room.commentsOn) {
      this.out.send(conn, { type: 'error', code: 'COMMENTS_OFF' });
      return;
    }
    if (hidden) return;
    room.questions.add(asked);
    this.scheduleQuestions(room);
  }

  /** `question-show { id }`, host only: replaces the one on screen, which stays open. */
  questionShow(room: LiveRoom, conn: LiveConnection, id: string): void {
    if (!this.isHostV4(room, conn)) {
      this.hostOnly(room, conn);
      return;
    }
    const question = room.questions.show(id);
    if (!question) {
      this.out.send(conn, { type: 'error', code: 'QUESTION_GONE' });
      return;
    }
    // What was on screen goes into the transcript kept for reports (the last 30 lines).
    const line: LiveTranscriptLine = {
      id: question.id,
      from: question.nickname,
      text: question.text,
      at: question.at,
      question: true,
    };
    // Once: showing the same ones again and again would push the comments out of what is kept.
    if (!room.transcript.some((entry) => entry.id === line.id)) {
      room.transcript.push(line);
      if (room.transcript.length > LIVE_TRANSCRIPT_MAX) {
        const dropped = room.transcript.shift();
        if (dropped?.id) room.authors.delete(dropped.id);
      }
    }
    this.sendShown(room);
  }

  /** `question-done { id }`, host only: it leaves the list and, if shown, the screen. */
  questionDone(room: LiveRoom, conn: LiveConnection, id: string): void {
    if (!this.isHostV4(room, conn)) {
      this.hostOnly(room, conn);
      return;
    }
    const result = room.questions.done(id);
    if (!result.found) {
      this.out.send(conn, { type: 'error', code: 'QUESTION_GONE' });
      return;
    }
    if (result.cleared) this.sendShown(room);
    this.scheduleQuestions(room);
  }

  private isHostV4(room: LiveRoom, conn: LiveConnection): boolean {
    return conn.v4 && conn.session?.role === 'host' && room.host === conn;
  }

  /** The shown question (or its end) to every page of protocol 4, each as it may see it. */
  private sendShown(room: LiveRoom): void {
    for (const to of this.out.recipients(room)) {
      if (!to.v4) continue;
      this.out.send(to, {
        type: 'question-shown',
        question: shownTo(room.questions.shown, room.blocks.get(to.session?.userId ?? '')),
      });
    }
  }

  /** Whoever now has a block with the shown question's author stops seeing it. */
  blockedWithShown(room: LiveRoom, a: string, b: string): void {
    const author = room.questions.shown?.userId;
    if (author !== a && author !== b) return;
    const other = author === a ? b : a;
    for (const to of this.out.recipients(room)) {
      if (to.v4 && to.session?.userId === other) {
        this.out.send(to, { type: 'question-shown', question: null });
      }
    }
  }

  /** The list of open questions to the host: the first goes at once, the rest one a second. No timer when idle. */
  private scheduleQuestions(room: LiveRoom): void {
    if (room.questionsTimer) return;
    const wait = room.questionsSentAt + LIVE_QUESTIONS_EVERY_MS - Date.now();
    if (wait <= 0) {
      this.sendQuestions(room);
      return;
    }
    room.questionsTimer = setTimeout(() => {
      room.questionsTimer = undefined;
      if (this.out.isOpen(room)) this.sendQuestions(room);
    }, wait);
    room.questionsTimer.unref();
  }

  private sendQuestions(room: LiveRoom): void {
    room.questionsSentAt = Date.now();
    const host = room.host;
    if (host?.admitted && host.v4) {
      this.out.send(host, { type: 'questions', ...room.questions.listed() });
    }
  }

  // ---- A person goes ----------------------------------------------------------------------------------

  /**
   * The person is removed, blocked by the host or out of standing: their questions go (and the
   * line on screen), they are no moderator, and a naming of theirs still being written is undone
   * by its own check. Leaving the page or the Live is not this: those questions stay.
   */
  personRemoved(room: LiveRoom, userId: string): void {
    const { removed, cleared } = room.questions.removeAuthor(userId);
    if (cleared) this.sendShown(room);
    if (removed > 0) this.scheduleQuestions(room);
    // A naming still being written loses its turn, and its row is cleared once it is written.
    const named = room.moderators.delete(userId);
    if (named || room.moderatorWrites.has(userId)) {
      this.nextTurn(room, userId);
      this.queueWrite(room, userId, () => this.unnameWritten(room, userId));
    }
  }

  // ---- Removing, by a moderator or by a comment ---------------------------------------------------

  /** `kick`: the host's (by a viewer, or by a comment on protocol 4) and a moderator's. */
  kick(room: LiveRoom, conn: LiveConnection, message: KickMessage): void {
    if (!conn.session || !conn.admitted) return;
    const by = message.commentId === undefined ? 'viewerId' : 'commentId';
    // A page below 4 sends a viewer only; what it cannot send is ignored.
    if (by === 'commentId' && !conn.v4) return;
    if (conn.session.role === 'host') {
      this.applyKick(room, conn, message, by, 'host', []);
      return;
    }
    if (!conn.v4 || !room.moderators.has(conn.session.userId)) return;
    this.moderatorKick(room, conn, message, by).catch((error: unknown) => {
      this.logger.error(`Swipe Live moderator's removal failed: ${errorKind(error)}`);
      this.out.send(conn, { type: 'error', code: 'UNAVAILABLE' });
    });
  }

  private async moderatorKick(
    room: LiveRoom,
    conn: LiveConnection,
    message: KickMessage,
    by: 'viewerId' | 'commentId',
  ): Promise<void> {
    const gate = await this.moderatorGate(room, conn, 'kick');
    if (!gate) return;
    this.applyKick(room, conn, message, by, 'moderator', gate.guests);
  }

  /** Who is at the target of a kick, as the room has it now, and the person to remove. */
  private resolveTarget(
    room: LiveRoom,
    message: KickMessage,
    by: 'viewerId' | 'commentId',
    guests: readonly OpenGuest[],
  ): {
    kind: 'absent' | 'host' | 'guest' | 'moderator' | 'viewer';
    userId: string;
    nickname: string;
  } {
    const absent = { kind: 'absent', userId: '', nickname: '' } as const;
    let userId: string;
    let nickname: string;
    if (by === 'viewerId') {
      if (message.viewerId === room.host?.id) {
        return { kind: 'host', userId: room.hostUserId, nickname: '' };
      }
      const target = room.viewers.get(message.viewerId ?? '');
      if (!target?.session) return absent;
      userId = target.session.userId;
      nickname = target.session.nickname;
    } else {
      const id = message.commentId ?? '';
      const line = room.transcript.find((entry) => entry.id === id);
      const author = room.authors.get(id);
      // As the pin reads it: comment lines only, and not of somebody removed.
      if (!line || line.question || !author || room.kickedUsers.has(author.userId)) return absent;
      userId = author.userId;
      nickname = author.from.nickname;
    }
    if (userId === room.hostUserId) return { kind: 'host', userId, nickname };
    if (this.onCamera(guests, userId)) return { kind: 'guest', userId, nickname };
    if (room.moderators.has(userId)) return { kind: 'moderator', userId, nickname };
    return { kind: 'viewer', userId, nickname };
  }

  private applyKick(
    room: LiveRoom,
    conn: LiveConnection,
    message: KickMessage,
    by: 'viewerId' | 'commentId',
    sender: 'host' | 'moderator',
    guests: readonly OpenGuest[],
  ): void {
    if (!conn.session) return;
    const target = this.resolveTarget(room, message, by, guests);
    const outcome: KickOutcome = kickOutcome({
      sender,
      by,
      block: message.block === true,
      target: target.kind,
      blockedWithSender:
        target.userId !== '' && (room.blocks.get(conn.session.userId)?.has(target.userId) ?? false),
    });
    switch (outcome) {
      case 'remove':
        this.out.removePerson(
          room,
          { userId: target.userId, nickname: target.nickname },
          message.block === true,
        );
        return;
      case 'ignore':
        return;
      case 'forbidden':
        this.out.send(conn, { type: 'error', code: 'FORBIDDEN' });
        return;
      case 'viewer-gone':
        this.out.send(conn, { type: 'error', code: 'VIEWER_GONE' });
        return;
      case 'comment-gone':
        this.out.send(conn, { type: 'error', code: 'COMMENT_GONE' });
        return;
    }
  }

  /** `comments { on }` from a moderator (the host's is the gateway's). */
  moderatorComments(room: LiveRoom, conn: LiveConnection, on: boolean): void {
    if (!conn.v4 || !conn.session || !room.moderators.has(conn.session.userId)) return;
    this.moderatorGate(room, conn, 'comments-switch')
      .then((gate) => {
        if (gate) this.out.setCommentsOn(room, on);
      })
      .catch((error: unknown) => {
        this.logger.error(`Swipe Live moderator's switch failed: ${errorKind(error)}`);
        this.out.send(conn, { type: 'error', code: 'UNAVAILABLE' });
      });
  }

  // ---- Naming -------------------------------------------------------------------------------------------

  private nextTurn(room: LiveRoom, userId: string): number {
    const turn = (room.moderatorTurns.get(userId) ?? 0) + 1;
    room.moderatorTurns.set(userId, turn);
    return turn;
  }

  /** One at a time per person: their writes wait for each other. */
  private queueWrite(room: LiveRoom, userId: string, work: () => Promise<void>): void {
    const previous = room.moderatorWrites.get(userId) ?? Promise.resolve();
    const turn: Promise<void> = previous
      .then(work)
      .catch((error: unknown) => {
        this.logger.error(`Swipe Live moderator write failed: ${errorKind(error)}`);
      })
      .finally(() => {
        if (room.moderatorWrites.get(userId) === turn) {
          room.moderatorWrites.delete(userId);
          // Nothing is waiting any more: the turn counter of a person who is no moderator goes.
          if (!room.moderators.has(userId)) room.moderatorTurns.delete(userId);
        }
      });
    room.moderatorWrites.set(userId, turn);
  }

  /** The unnaming's write, tried a few times: the memory already says so. */
  private async unnameWritten(room: LiveRoom, userId: string): Promise<void> {
    for (let attempt = 1; attempt <= WRITE_ATTEMPTS; attempt += 1) {
      try {
        await this.live.unnameModerator(room.streamId, userId);
        return;
      } catch (error) {
        if (attempt === WRITE_ATTEMPTS) {
          this.logger.error(`Swipe Live unnaming could not be written: ${errorKind(error)}`);
          return;
        }
        // No more waiting (the room closed or the API stops): one last try, now.
        if (!(await this.pause(room, WRITE_PAUSE_MS * attempt))) attempt = WRITE_ATTEMPTS - 1;
      }
    }
  }

  /** `moderator { viewerId, on }`, host only. */
  moderator(room: LiveRoom, conn: LiveConnection, viewerId: string, on: boolean): void {
    if (!this.isHostV4(room, conn)) {
      this.hostOnly(room, conn);
      return;
    }
    const target = room.viewers.get(viewerId);
    const found = namingTarget({
      present: target !== undefined && target.admitted && target.session !== undefined,
      isHost: viewerId === room.host?.id,
      v4: target?.v4 ?? false,
    });
    if (found === 'gone' || !target?.session) {
      this.out.send(conn, { type: 'error', code: 'VIEWER_GONE' });
      return;
    }
    const userId = target.session.userId;
    // Nothing to change; a naming still being written is not nothing (an unnaming must beat it).
    if (on && room.moderators.has(userId)) return;
    if (!on && !room.moderators.has(userId) && !room.moderatorWrites.has(userId)) return;

    const turn = this.nextTurn(room, userId);
    if (!on) {
      // Unnaming takes effect now and never fails for the host; the write is retried.
      // Told only if they were one: a naming still being written was never announced.
      if (room.moderators.delete(userId)) this.tell(room, target, false);
      this.queueWrite(room, userId, () => this.unnameWritten(room, userId));
      return;
    }
    this.queueWrite(room, userId, () => this.nameWritten(room, conn, target, userId, turn));
  }

  /** The naming's write and what is read again after it. */
  private async nameWritten(
    room: LiveRoom,
    host: LiveConnection,
    target: LiveConnection,
    userId: string,
    turn: number,
  ): Promise<void> {
    let written = false;
    try {
      written = await this.live.nameModerator(room.streamId, userId);
    } catch (error) {
      this.logger.warn(`Swipe Live naming could not be written: ${errorKind(error)}`);
    }
    const stillThere =
      this.out.isOpen(room) &&
      room.viewers.get(target.id) === target &&
      target.admitted &&
      !room.kickedUsers.has(userId);
    const outcome = namingOutcome({
      written,
      stillThere,
      latest: room.moderatorTurns.get(userId) === turn,
    });
    switch (outcome) {
      case 'effective':
        room.moderators.add(userId);
        this.tell(room, target, true);
        return;
      case 'undo':
        await this.unnameWritten(room, userId);
        this.out.send(host, { type: 'error', code: 'UNAVAILABLE' });
        return;
      case 'unavailable':
        this.out.send(host, { type: 'error', code: 'UNAVAILABLE' });
        return;
      case 'superseded':
        return;
    }
  }

  /** Their own state to the person, and the row to the host and the moderators who may know them. */
  private tell(room: LiveRoom, target: LiveConnection, on: boolean): void {
    const userId = target.session?.userId ?? '';
    this.out.send(target, { type: 'moderator-you', on });
    const row = { type: 'moderator', viewerId: target.id, on };
    if (room.host?.v4) this.out.send(room.host, row);
    for (const viewer of room.viewers.values()) {
      if (viewer === target || !this.isModerator(room, viewer)) continue;
      if (room.blocks.get(viewer.session?.userId ?? '')?.has(userId)) continue;
      this.out.send(viewer, row);
    }
    this.out.refreshList(room);
  }
}
