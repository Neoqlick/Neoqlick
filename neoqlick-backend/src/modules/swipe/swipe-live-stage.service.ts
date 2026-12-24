import { Injectable, Logger } from '@nestjs/common';
import { joinedLineFor } from './swipe-live.rules.js';
import type { LiveWsClientMessage } from './swipe-live.schemas.js';
import { LiveStageMemory, type StageState } from './swipe-live-guest.room.js';
import type { OpenGuest } from './swipe-live-guest.repository.js';
import { SwipeLiveGuestService, type GuestEvent } from './swipe-live-guest.service.js';
import { LIVE_GUESTS_MAX, stageOpen, type GuestWhy } from './swipe-live-guest.rules.js';

/** A person with a socket in the room, as the stage sees them. */
export interface StagePerson {
  userId: string;
  nickname: string;
  verified: boolean;
  isHost: boolean;
  /** The page speaks protocol 3: it may be invited, and it gets the stage's messages. */
  v3: boolean;
  /** The id the host's page names the person by (their socket's). */
  socketId: string;
  /** The people with a block with them, as the room knows. */
  blockedWith: ReadonlySet<string> | undefined;
}

/** What the gateway lends for one room: the sockets, never the stage's rules. */
export interface StageRoomView {
  streamId: string;
  hostUserId: string;
  onSfu: boolean;
  /** Everyone with a socket who has joined (their blocks are loaded): the host and the viewers. */
  people(): StagePerson[];
  /** The author of one of the last comments, or null when it is not there (as the pin reads them). */
  commentAuthor(commentId: string): string | null;
  /**
   * Reads the blocks of everyone in the room with these people (somebody who went on camera after
   * the others joined was not in what they read), so no list or line reaches a person who has one.
   */
  learn(userIds: readonly string[]): Promise<void>;
  /** To the person's socket; nothing when they have none. */
  send(userId: string, message: Record<string, unknown>): void;
}

export interface StageSink {
  room(streamId: string): StageRoomView | null;
  /** The person leaves the room: their sockets close (a block with someone on camera). */
  remove(streamId: string, userId: string, reason: 'blocked' | 'standing'): void;
}

/** What the person is told when a message cannot be done: `GUEST_FULL`, `GUEST_REFUSED`, `COMMENT_GONE`. */
export class StageError extends Error {
  constructor(readonly code: 'GUEST_FULL' | 'GUEST_REFUSED' | 'COMMENT_GONE') {
    super(code);
  }
}

type GuestMessage = Extract<
  LiveWsClientMessage,
  {
    type:
      | 'guest-ask'
      | 'guest-unask'
      | 'guest-go'
      | 'guest-back'
      | 'guest-invite'
      | 'guest-accept'
      | 'guest-decline'
      | 'guest-off';
  }
>;

export const isGuestMessage = (message: LiveWsClientMessage): message is GuestMessage =>
  message.type.startsWith('guest-');

interface RoomStage {
  memory: LiveStageMemory;
  /** The host's page has spoken protocol 3 in this room: a Live started by an older page stays closed. */
  hostV3: boolean;
}

/**
 * The stage of a room as the gateway lives it: the requests, invitations and offers in the room's
 * memory, the messages of protocol 3 and their answers. The gateway only passes messages in and lends
 * its sockets; the turns themselves (rows, seats, the SFU) are `SwipeLiveGuestService`'s.
 *
 * Nobody learns of somebody they have a block with: every list and line goes through the recipient's
 * blocks, and a refusal names no cause.
 */
@Injectable()
export class SwipeLiveStageService {
  private readonly logger = new Logger(SwipeLiveStageService.name);
  private sink: StageSink | null = null;
  private readonly rooms = new Map<string, RoomStage>();

  constructor(private readonly guests: SwipeLiveGuestService) {
    guests.onEvent((event) => this.onGuestEvent(event));
  }

  attach(sink: StageSink): void {
    this.sink = sink;
  }

  /** Rooms that are over (for a minute): a late message does not make their memory again. */
  private readonly over = new Map<string, number>();

  private stage(streamId: string): RoomStage {
    let room = this.rooms.get(streamId);
    if (!room && (this.over.get(streamId) ?? 0) > Date.now()) {
      // A throwaway: nothing is kept, no timer is left running.
      return { memory: new LiveStageMemory(() => undefined), hostV3: false };
    }
    if (!room) {
      room = {
        memory: new LiveStageMemory((userId) => this.expired(streamId, userId)),
        hostV3: false,
      };
      this.rooms.set(streamId, room);
    }
    return room;
  }

  /** The room is over: nothing of the stage is kept. */
  roomClosed(streamId: string): void {
    this.rooms.get(streamId)?.memory.clear();
    this.rooms.delete(streamId);
    const now = Date.now();
    for (const [id, until] of this.over) if (until <= now) this.over.delete(id);
    this.over.set(streamId, now + 60_000);
  }

  // ---- What the gateway asks ---------------------------------------------------------------------------

  /** The host's page joined (or came back): whether it speaks protocol 3 decides if the stage is open. */
  hostJoined(view: StageRoomView, v3: boolean): void {
    this.stage(view.streamId).hostV3 = v3;
    this.background(this.broadcastGuests(view));
  }

  /** A viewer's page joined: the id the host names them by. */
  bind(view: StageRoomView, userId: string, socketId: string): void {
    this.stage(view.streamId).memory.bind(userId, socketId);
    // A guest whose chat came back: the host's list has their socket again.
    this.background(this.tellHostIfGuest(view, userId));
  }

  /** The person went to watch another Live: their turn here ends at once. */
  movedAway(streamId: string, userId: string): void {
    this.background(this.guests.endTurn(streamId, userId, 'left').then(() => undefined));
  }

  /** The host's `guests` again when the person is on camera (`viewerId` follows their chat). */
  private async tellHostIfGuest(view: StageRoomView, userId: string): Promise<void> {
    const guests = await this.guests.current(view.streamId);
    if (!guests.some((guest) => guest.userId === userId)) return;
    const host = view.people().find((person) => person.isHost && person.v3);
    if (host) view.send(host.userId, { type: 'guests', ...this.guestsFor(view, host, guests) });
  }

  /** The people on camera, read before a page joins (nothing awaits while it is being let in). */
  preload(streamId: string): Promise<OpenGuest[]> {
    return this.guests.current(streamId);
  }

  /**
   * What `ready` adds for a page of protocol 3, from the people on camera read just before. Sync: the
   * gateway builds `ready` with nothing awaited since the room was changed.
   */
  readyFor(view: StageRoomView, to: StagePerson, guests: OpenGuest[]): Record<string, unknown> {
    const fields: Record<string, unknown> = { guests: this.guestsFor(view, to, guests) };
    if (to.isHost) {
      fields.guestAsks = this.asksFor(view);
    } else {
      fields.guestYou = {
        state: this.stage(view.streamId).memory.stateOf(
          to.userId,
          guests.some((guest) => guest.userId === to.userId),
        ),
      };
    }
    return fields;
  }

  /** The people on camera changed while a page was joining: it gets the new list after its `ready`. */
  async refreshIfStale(view: StageRoomView, to: StagePerson, seen: OpenGuest[]): Promise<void> {
    const now = await this.guests.current(view.streamId);
    // Nothing changed while the page was joining: nothing to read again, nothing to send.
    if (now === seen) return;
    await view.learn(now.map((guest) => guest.userId));
    view.send(to.userId, { type: 'guests', ...this.guestsFor(view, to, now) });
  }

  /** Someone's last socket left the room: what they asked for goes. */
  personLeft(view: StageRoomView, userId: string): void {
    const room = this.rooms.get(view.streamId);
    if (!room) return;
    this.background(this.tellHostIfGuest(view, userId));
    const before = room.memory.asks();
    room.memory.leave(userId);
    const after = room.memory.asks();
    if (
      before.asks.length !== after.asks.length ||
      before.invited.length !== after.invited.length
    ) {
      this.sendAsks(view);
    }
  }

  /** The person is a guest or may become one: their own state, as they have it. */
  async handle(view: StageRoomView, from: StagePerson, message: GuestMessage): Promise<void> {
    if (!from.v3) return;
    switch (message.type) {
      case 'guest-ask':
        if (!from.isHost) await this.ask(view, from);
        break;
      case 'guest-unask':
        if (!from.isHost) await this.unask(view, from);
        break;
      case 'guest-go':
        if (!from.isHost) await this.go(view, from);
        break;
      case 'guest-back':
        if (!from.isHost) await this.back(view, from);
        break;
      case 'guest-invite':
        if (from.isHost) await this.invite(view, message);
        break;
      case 'guest-accept':
        if (from.isHost) await this.accept(view, message.viewerId);
        break;
      case 'guest-decline':
        if (from.isHost) await this.decline(view, message.viewerId);
        break;
      case 'guest-off':
        if (from.isHost) await this.off(view, message.id);
        break;
    }
  }

  // ---- A viewer's messages ---------------------------------------------------------------------------

  private async ask(view: StageRoomView, from: StagePerson): Promise<void> {
    const guests = await this.guests.current(view.streamId);
    const room = this.stage(view.streamId);
    if (guests.some((guest) => guest.userId === from.userId)) {
      await this.sendYou(view, from.userId);
      return;
    }
    if (!stageOpen({ hostV3: room.hostV3, onSfu: view.onSfu, onCamera: guests.length })) {
      throw new StageError(guests.length >= LIVE_GUESTS_MAX ? 'GUEST_FULL' : 'GUEST_REFUSED');
    }
    room.memory.ask(from.userId, Date.now());
    await this.sendYou(view, from.userId);
    this.sendAsks(view);
  }

  private async unask(view: StageRoomView, from: StagePerson): Promise<void> {
    this.stage(view.streamId).memory.unask(from.userId);
    await this.sendYou(view, from.userId);
    this.sendAsks(view);
  }

  private async go(view: StageRoomView, from: StagePerson): Promise<void> {
    // Already on camera (a second tap): they are told they are, and nothing is asked of the offer.
    if (await this.guests.isOnCamera(view.streamId, from.userId)) {
      await this.sendYou(view, from.userId);
      return;
    }
    const room = this.stage(view.streamId);
    const offer = room.memory.offerOf(from.userId, Date.now());
    // The offer is used whatever comes of it: a second "Go live" is a new offer's.
    room.memory.takeOffer(from.userId);
    const result = await this.guests.go({
      streamId: view.streamId,
      userId: from.userId,
      offer,
      roomUserIds: view.people().map((person) => person.userId),
    });
    if ('ok' in result) return;
    // "Not now": the same answer for every cause, and a different one only for an offer that ran out.
    const why: GuestWhy =
      'refused' in result && result.refused === 'expired' ? 'expired' : 'refused';
    view.send(from.userId, { type: 'guest-you', state: 'viewer', why });
    this.sendAsks(view);
    throw new StageError('full' in result ? 'GUEST_FULL' : 'GUEST_REFUSED');
  }

  private async back(view: StageRoomView, from: StagePerson): Promise<void> {
    // The turn is read where it is closed (one transaction), not from a list kept a moment ago.
    // The room hears of it from the turn's end (`turn-ended`), whoever ends it.
    if (await this.guests.endTurn(view.streamId, from.userId, 'left')) return;
    if (this.stage(view.streamId).memory.takeOffer(from.userId)) {
      await this.sendYou(view, from.userId);
      this.sendAsks(view);
    }
  }

  // ---- The host's messages ---------------------------------------------------------------------------

  private async invite(
    view: StageRoomView,
    message: Extract<GuestMessage, { type: 'guest-invite' }>,
  ): Promise<void> {
    const room = this.stage(view.streamId);
    const userId =
      message.viewerId !== undefined
        ? room.memory.userOf(message.viewerId)
        : view.commentAuthor(message.commentId!);
    if (message.viewerId === undefined && userId === null) throw new StageError('COMMENT_GONE');
    const target = userId === null ? undefined : view.people().find((p) => p.userId === userId);
    // An older page cannot show the preview: it is not invited. Nor the host, nor a person who left.
    if (!target || target.isHost || !target.v3) throw new StageError('GUEST_REFUSED');
    const guests = await this.guests.current(view.streamId);
    if (guests.some((guest) => guest.userId === target.userId))
      throw new StageError('GUEST_REFUSED');
    if (!stageOpen({ hostV3: room.hostV3, onSfu: view.onSfu, onCamera: guests.length })) {
      throw new StageError(guests.length >= LIVE_GUESTS_MAX ? 'GUEST_FULL' : 'GUEST_REFUSED');
    }
    // A block with anyone in the room (the host, a guest, a viewer) is refused, naming nothing.
    const others = new Set([
      ...view.people().map((person) => person.userId),
      ...guests.map((guest) => guest.userId),
    ]);
    for (const other of target.blockedWith ?? []) {
      if (others.has(other)) throw new StageError('GUEST_REFUSED');
    }
    room.memory.invite(target.userId, Date.now());
    await this.sendYou(view, target.userId);
    this.sendAsks(view);
  }

  private async accept(view: StageRoomView, viewerId: string): Promise<void> {
    const room = this.stage(view.streamId);
    const userId = room.memory.userOf(viewerId);
    if (!userId || !room.memory.hasRequest(userId)) throw new StageError('GUEST_REFUSED');
    const guests = await this.guests.current(view.streamId);
    if (!stageOpen({ hostV3: room.hostV3, onSfu: view.onSfu, onCamera: guests.length })) {
      throw new StageError(guests.length >= LIVE_GUESTS_MAX ? 'GUEST_FULL' : 'GUEST_REFUSED');
    }
    room.memory.accept(userId, Date.now());
    await this.sendYou(view, userId);
    this.sendAsks(view);
  }

  private async decline(view: StageRoomView, viewerId: string): Promise<void> {
    const room = this.stage(view.streamId);
    const userId = room.memory.userOf(viewerId);
    if (!userId || !room.memory.decline(userId, Date.now())) throw new StageError('GUEST_REFUSED');
    await this.sendYou(view, userId, 'declined');
    this.sendAsks(view);
  }

  private async off(view: StageRoomView, turnId: string): Promise<void> {
    if (!(await this.guests.endTurnById(view.streamId, turnId, 'off'))) {
      throw new StageError('GUEST_REFUSED');
    }
  }

  // ---- What the guest service tells -------------------------------------------------------------------

  private onGuestEvent(event: GuestEvent): void {
    const view = this.sink?.room(event.streamId) ?? null;
    switch (event.kind) {
      case 'remove':
        this.sink?.remove(event.streamId, event.userId, event.reason);
        this.stage(event.streamId).memory.leave(event.userId);
        return;
      case 'changed':
        if (view) this.background(this.broadcastGuests(view));
        return;
      case 'went-on':
        if (!view) return;
        view.send(event.userId, { type: 'guest-you', state: 'guest' });
        this.background(this.line(view, 'on', event.userId, event.nickname));
        return;
      case 'turn-ended':
        if (!view) return;
        if (event.why) {
          view.send(event.userId, { type: 'guest-you', state: 'viewer', why: event.why });
        }
        if (event.line) this.background(this.line(view, 'off', event.userId, event.nickname));
        return;
    }
  }

  /** An invitation or an offer ran out: the person reads "Not now". */
  private expired(streamId: string, userId: string): void {
    const view = this.sink?.room(streamId) ?? null;
    if (!view) return;
    view.send(userId, { type: 'guest-you', state: 'viewer', why: 'expired' });
    this.sendAsks(view);
  }

  // ---- What goes out ----------------------------------------------------------------------------------

  /** The person's own state; `why` only when something just ended. */
  private async sendYou(view: StageRoomView, userId: string, why?: GuestWhy): Promise<void> {
    const guests = await this.guests.current(view.streamId);
    const state: StageState = this.stage(view.streamId).memory.stateOf(
      userId,
      guests.some((guest) => guest.userId === userId),
    );
    view.send(userId, { type: 'guest-you', state, ...(why && state === 'viewer' ? { why } : {}) });
  }

  private asksFor(view: StageRoomView): Record<string, unknown> {
    const room = this.stage(view.streamId);
    const { asks, more, invited } = room.memory.asks();
    const people = new Map(view.people().map((person) => [person.userId, person]));
    return {
      asks: asks.flatMap((userId) => {
        const person = people.get(userId);
        return person
          ? [
              {
                viewerId: room.memory.viewerIdOf(userId),
                nickname: person.nickname,
                verified: person.verified,
              },
            ]
          : [];
      }),
      more,
      invited: invited.map((userId) => room.memory.viewerIdOf(userId)),
    };
  }

  private sendAsks(view: StageRoomView): void {
    const host = view.people().find((person) => person.isHost && person.v3);
    if (host) view.send(host.userId, { type: 'guest-asks', ...this.asksFor(view) });
  }

  /** The people on camera and whether the stage is open, as this person may read them. */
  private guestsFor(
    view: StageRoomView,
    to: StagePerson,
    guests: OpenGuest[],
  ): Record<string, unknown> {
    const room = this.stage(view.streamId);
    return {
      open: stageOpen({ hostV3: room.hostV3, onSfu: view.onSfu, onCamera: guests.length }),
      on: guests
        .filter((guest) => !to.blockedWith?.has(guest.userId))
        .map((guest) => ({
          nickname: guest.nickname,
          verified: guest.verified,
          slot: guest.slot,
          // Only the host: the row to take off camera, and the socket's id (null with no chat socket).
          ...(to.isHost
            ? {
                id: guest.id,
                viewerId: view.people().some((p) => p.userId === guest.userId)
                  ? room.memory.viewerIdOf(guest.userId)
                  : null,
              }
            : {}),
        })),
    };
  }

  private async broadcastGuests(view: StageRoomView): Promise<void> {
    const guests = await this.guests.current(view.streamId);
    await view.learn(guests.map((guest) => guest.userId));
    for (const to of view.people()) {
      if (!to.v3) continue;
      view.send(to.userId, { type: 'guests', ...this.guestsFor(view, to, guests) });
    }
  }

  /** "<name> is on camera" or "<name> is off camera": a quiet line, filtered by blocks like a join. */
  private async line(
    view: StageRoomView,
    stage: 'on' | 'off',
    userId: string,
    nickname: string,
  ): Promise<void> {
    await view.learn([userId]);
    for (const to of view.people()) {
      if (!to.v3) continue;
      const line = joinedLineFor([{ userId, nickname }], to.userId, to.blockedWith);
      if (line) view.send(to.userId, { type: 'joined', stage, ...line });
    }
  }

  private background(work: Promise<void>): void {
    work.catch((error: unknown) => {
      this.logger.error(`The stage could not tell the room: ${String(error)}`);
    });
  }
}
