import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import type { Subscription } from 'rxjs';
import type { SfuEvent } from '../../common/sfu/sfu-event.js';
import { SfuRoomGoneTracker } from '../../common/sfu/sfu-room-tracker.js';
import { SfuRoomsService } from '../../common/sfu/sfu-rooms.service.js';
import { SfuWebhookService } from '../../common/sfu/sfu-webhook.service.js';
import { AppConfigService } from '../../config/app-config.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { lockAccounts, lockPair } from '../adult/pair-lock.js';
import {
  AdultEvents,
  type AdultBlockedEvent,
  type AdultStandingEvent,
  type AdultTieEndedEvent,
} from '../adult/adult-events.js';
import { AdultSafetyService } from '../adult/adult-safety.service.js';
import { NotificationPushService } from '../notifications/notification-push.service.js';
import { termsVersionOf } from '../notifications/notification-terms.js';
import { NotificationsRepository } from '../notifications/notifications.repository.js';
import { CruisingService } from '../cruising/cruising.service.js';
import type { ReportReason as CruisingReason } from '../cruising/cruising.schemas.js';
import type { ReportReason as SwipeReason } from '../swipe/swipe.schemas.js';
import { SwipeService } from '../swipe/swipe.service.js';
import { CallsMedia, CallsMediaError, callIdOfRoom, roomOf } from './calls-media.service.js';
import { planEvents } from './calls-plan.js';
import {
  CallsStreams,
  KEEPALIVE_MS,
  type CallStreamView,
  type StreamHandle,
  type StreamSink,
} from './calls-streams.js';
import { CallsRepository } from './calls.repository.js';
import {
  CALL_APPS,
  CONNECT_SECONDS,
  REJOIN_SECONDS,
  MAX_CALL_HOURS,
  buildCallInfo,
  callerGate,
  callerView,
  calleeView,
  countsAsOpen,
  decideRing,
  decideStart,
  decideTransition,
  logExpiresAtOf,
  ringExpiresAtOf,
  roleOf,
  type CallApp,
  type CallDecision,
  type CallEvent,
  type CallerGate,
  type StartFacts,
  type TransitionFacts,
} from './calls.rules.js';
import { CALL_REPORT_REASONS, type CallReportInput, type StartCallInput } from './calls.schemas.js';

/** The same message the apps' own gates give. */
const GATE_MESSAGE = 'Confirm your age and accept the rules first';

const SECOND = 1000;
const HOUR = 60 * 60 * SECOND;
/** Added to a timer so it never fires before the instant it waits for. */
const TIMER_MARGIN_MS = 20;
/** How many rows one sweep handles of each kind. */
const SWEEP_BATCH = 200;
/** A room the API did not make a row for is left alone this long (an accept may still be committing). */
const ORPHAN_ROOM_GRACE_MS = 2 * 60 * SECOND;

export type CallRecord = NonNullable<Awaited<ReturnType<CallsRepository['find']>>>;

export interface StartedCall {
  id: string;
  state: 'RINGING';
  ringExpiresAt: string;
}

/** What one transition did, after the transaction. */
export interface TransitionOutcome {
  /** The row as it was read under the lock; null when the call does not exist. */
  call: CallRecord | null;
  decision: CallDecision;
  /** An accept won but the media could not start: why. */
  startFailed?: 'full' | 'unavailable';
}

const notFound = () => new NotFoundException('Call not found');
const callEnded = () =>
  new ConflictException({ detail: 'This call has ended', code: 'CALL_ENDED' });

/** The app gate's own answers, so the page can send the person to the terms, the entry or the name. */
export function gateError(app: CallApp, verdict: Exclude<CallerGate, 'OK'>): HttpException {
  switch (verdict) {
    case 'SUSPENDED':
      return new ForbiddenException('Your account is suspended');
    case 'NO_NAME':
      return new ConflictException({
        detail: 'Choose your name first',
        code: 'ACCOUNT_INCOMPLETE',
      });
    default:
      // Swipe answers 409 and Cruising 403, as each app's own gate does.
      return app === 'SWIPE'
        ? new ConflictException(GATE_MESSAGE)
        : new ForbiddenException(GATE_MESSAGE);
  }
}

/**
 * The 1:1 video calls of Swipe and Cruising: the routes' logic, the state machine's transactions,
 * the ring timer and the sweep, the streams, the media, the handlers of blocks and standing, and
 * the SFU's webhook for `ac_` rooms. **The database is the truth and every event is a hint.**
 *
 * Every transition is one transaction that takes the locks in one order (the pair lock, the two
 * accounts, the two person locks), re-reads the block and the standings, locks the call row last
 * and decides on the row as it is read there (`decideTransition`); what follows (events, entries,
 * the room) runs after the commit and never changes what the caller was answered, and it runs
 * off the request, so the answer of a call that rang and of one that did not take the same time.
 */
@Injectable()
export class CallsService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(CallsService.name);
  private readonly ringTimers = new Map<string, NodeJS.Timeout>();
  private readonly connectTimers = new Map<string, NodeJS.Timeout>();
  private readonly dropTimers = new Map<string, NodeJS.Timeout>();
  private readonly limitTimers = new Map<string, NodeJS.Timeout>();
  private readonly ringCallers = new Map<string, { callerId: string; app: CallApp }>();
  private readonly gone = new SfuRoomGoneTracker();
  /** Sweep: since when a running call's room had fewer than two people (in memory only). */
  private readonly lowSince = new Map<string, number>();
  private readonly pending = new Set<Promise<void>>();
  private readonly subscriptions: Subscription[] = [];
  private sweepTimer: NodeJS.Timeout | undefined;
  private streamTimer: NodeJS.Timeout | undefined;

  constructor(
    private readonly repo: CallsRepository,
    private readonly notificationsRepo: NotificationsRepository,
    private readonly push: NotificationPushService,
    private readonly events: AdultEvents,
    private readonly safety: AdultSafetyService,
    private readonly streams: CallsStreams,
    private readonly media: CallsMedia,
    private readonly rooms: SfuRoomsService,
    private readonly config: AppConfigService,
    private readonly swipe: SwipeService,
    private readonly cruising: CruisingService,
    webhook: SfuWebhookService,
  ) {
    // Rooms named `ac_<call id>` are this feature's; the shared webhook verifies and dispatches.
    webhook.register('CALL', (event, now) => this.onSfuEvent(event, now));
    // A deleted account takes its call rows with it: its calls end first, while the rows exist.
    this.events.onBeforeDeletion((userId) => this.onDeleting(userId));
  }

  // ---- Boot, timers and shutdown ----------------------------------------------------------------

  onApplicationBootstrap(): void {
    this.subscriptions.push(
      this.events.blocked.subscribe((event) => void this.onBlocked(event)),
      this.events.standing.subscribe((event) => void this.onStanding(event)),
      this.events.tieEnded.subscribe((event) => void this.onTieEnded(event)),
    );
    if (this.config.isTest) return;
    void this.boot();
    this.sweepTimer = setInterval(() => void this.sweep(), 60 * SECOND);
    this.sweepTimer.unref();
    this.streamTimer = setInterval(() => void this.tickStreams(), KEEPALIVE_MS);
    this.streamTimer.unref();
  }

  async onApplicationShutdown(): Promise<void> {
    clearInterval(this.sweepTimer);
    clearInterval(this.streamTimer);
    for (const subscription of this.subscriptions) subscription.unsubscribe();
    for (const timers of [this.ringTimers, this.connectTimers, this.dropTimers, this.limitTimers]) {
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    }
    this.streams.closeAll();
    await this.flush();
  }

  /** At boot: the rings still running get their timer again, then the sweep catches what a restart missed. */
  async boot(now = new Date()): Promise<void> {
    try {
      for (const row of await this.repo.ringsRunning(now)) this.armRing(row);
      for (const row of await this.repo.activeCalls(SWEEP_BATCH * 2)) this.armLimit(row);
    } catch (error) {
      this.logger.error(`Ring timers not armed again: ${String(error)}`);
    }
    await this.sweep(now);
  }

  /** Waits for what follows the commits (tests, and the shutdown). */
  async flush(): Promise<void> {
    while (this.pending.size > 0) await Promise.all(this.pending);
  }

  /** Runs work after a commit, off the request. It never throws. */
  private later(work: () => Promise<void>): void {
    const promise: Promise<void> = work()
      .catch((error: unknown) => this.logger.error(`After a call's change: ${String(error)}`))
      .finally(() => this.pending.delete(promise));
    this.pending.add(promise);
  }

  /** Whether the ring timer of a call is armed (tests). */
  ringTimerArmed(callId: string): boolean {
    return this.ringTimers.has(callId);
  }

  private armRing(call: { id: string; ringExpiresAt: Date; callerId: string; app: string }): void {
    clearTimeout(this.ringTimers.get(call.id));
    // Kept for a call whose row an account's deletion takes before the ring is over: the caller
    // is then told at the end of the ring, as for a decline, and not at the deletion.
    this.ringCallers.set(call.id, { callerId: call.callerId, app: call.app as CallApp });
    const delay = Math.max(0, call.ringExpiresAt.getTime() - Date.now()) + TIMER_MARGIN_MS;
    const timer = setTimeout(() => {
      this.ringTimers.delete(call.id);
      void this.onRingTimer(call.id);
    }, delay);
    timer.unref();
    this.ringTimers.set(call.id, timer);
  }

  /**
   * The ring timer: ends a RINGING call MISSED and closes the caller's view of a hidden one, from
   * the same timer for both, so the time of "Calling..." tells nothing.
   */
  async onRingTimer(callId: string, now = new Date()): Promise<TransitionOutcome | null> {
    try {
      const outcome = await this.transition(callId, { type: 'TIMEOUT' }, null, now);
      const call = outcome.call;
      const caller = this.ringCallers.get(callId);
      if (!call && caller) {
        // The row is gone (the callee's account was deleted during the ring): the caller's ring
        // runs out like any other.
        this.ringCallers.delete(callId);
        this.streams.send(caller.callerId, caller.app, {
          event: 'call.ended',
          data: { id: callId, reason: 'missed' },
        });
      }
      if (call && (call.state !== 'RINGING' || call.ringExpiresAt.getTime() <= now.getTime())) {
        this.ringCallers.delete(callId);
      }
      if (
        outcome.decision.outcome === 'noop' &&
        call &&
        call.ringExpiresAt.getTime() > now.getTime() &&
        (call.state === 'RINGING' || call.callerClosedAt === null)
      ) {
        this.armRing(call);
      }
      return outcome;
    } catch (error) {
      this.logger.error(`Ring timer of ${callId} failed: ${String(error)}`);
      this.ringCallers.delete(callId);
      return null;
    }
  }

  /** The longest a call lasts: its own timer, with the sweep as the backstop after a restart. */
  limitTimerArmed(callId: string): boolean {
    return this.limitTimers.has(callId);
  }

  private armLimit(call: { id: string; answeredAt: Date | null }): void {
    if (!call.answeredAt) return;
    clearTimeout(this.limitTimers.get(call.id));
    const delay = Math.max(
      0,
      call.answeredAt.getTime() + MAX_CALL_HOURS * HOUR - Date.now() + TIMER_MARGIN_MS,
    );
    const timer = setTimeout(() => {
      this.limitTimers.delete(call.id);
      void this.onLimitTimer(call.id);
    }, delay);
    timer.unref();
    this.limitTimers.set(call.id, timer);
  }

  async onLimitTimer(callId: string, now = new Date()): Promise<void> {
    try {
      await this.transition(callId, { type: 'LIMIT' }, null, now);
    } catch (error) {
      this.logger.error(`Limit timer of ${callId} failed: ${String(error)}`);
    }
  }

  private armConnect(call: { id: string }): void {
    clearTimeout(this.connectTimers.get(call.id));
    const timer = setTimeout(
      () => {
        this.connectTimers.delete(call.id);
        void this.onConnectTimer(call.id);
      },
      CONNECT_SECONDS * SECOND + TIMER_MARGIN_MS,
    );
    timer.unref();
    this.connectTimers.set(call.id, timer);
  }

  /** 30 seconds after the accept: fewer than two in the room ends the call FAILED. */
  async onConnectTimer(callId: string, now = new Date()): Promise<void> {
    try {
      const call = await this.repo.find(callId);
      if (!call || call.state !== 'ACTIVE') return;
      const joined = (await this.media.participants(call)).length;
      await this.transition(callId, { type: 'NOT_CONNECTED', joined }, null, now);
    } catch (error) {
      // The SFU cannot be asked: the sweep is the backstop.
      this.logger.warn(`Connect check of ${callId} skipped: ${String(error)}`);
    }
  }

  private armDrop(call: { id: string }, identity: string): void {
    const key = `${call.id}:${identity}`;
    clearTimeout(this.dropTimers.get(key));
    const timer = setTimeout(
      () => {
        this.dropTimers.delete(key);
        void this.onDropTimer(call.id, identity);
      },
      REJOIN_SECONDS * SECOND + TIMER_MARGIN_MS,
    );
    timer.unref();
    this.dropTimers.set(key, timer);
  }

  private cancelDrops(callId: string, identity?: string): void {
    for (const [key, timer] of this.dropTimers) {
      if (key.startsWith(`${callId}:`) && (!identity || key === `${callId}:${identity}`)) {
        clearTimeout(timer);
        this.dropTimers.delete(key);
      }
    }
  }

  /** 20 seconds after a person's media dropped: still not back, the call ends DROPPED. */
  async onDropTimer(callId: string, identity: string, now = new Date()): Promise<void> {
    try {
      const call = await this.repo.find(callId);
      if (!call || call.state !== 'ACTIVE') return;
      if ((await this.media.participants(call)).includes(identity)) return;
      await this.transition(callId, { type: 'DROPPED' }, null, now);
    } catch (error) {
      this.logger.warn(`Drop check of ${callId} skipped: ${String(error)}`);
    }
  }

  // ---- The gate ----------------------------------------------------------------------------------

  /** The app's own gate for the caller of a route (entered, current rules, a name, not suspended). */
  private async gate(userId: string, app: CallApp, now: Date): Promise<void> {
    const person = await this.repo.personNow(app, userId, now);
    const verdict = person ? callerGate(person, termsVersionOf(this.config, app)) : 'NOT_ENTERED';
    if (verdict !== 'OK') throw gateError(app, verdict);
  }

  // ---- Starting a call ---------------------------------------------------------------------------

  /**
   * `POST /calls`. The checks run under the locks, in the spec's order; a call that will not ring
   * answers exactly as one that will, and everything that follows the commit runs off the request.
   */
  async start(userId: string, input: StartCallInput, now = new Date()): Promise<StartedCall> {
    const app = input.app;
    const tieId = input.app === 'SWIPE' ? input.matchId : input.conversationId;
    await this.gate(userId, app, now);
    const tie = await this.repo.tieNow(app, tieId);
    if (!tie || (tie.a !== userId && tie.b !== userId)) throw new NotFoundException('Not found');
    const calleeId = tie.a === userId ? tie.b : tie.a;
    const id = randomUUID();

    const result = await this.repo.transaction(async (db) => {
      await lockPair(db, userId, calleeId);
      if (!(await lockAccounts(db, userId, calleeId))) return { verdict: 'NOT_FOUND' as const };
      await this.repo.lockPersons(db, userId, calleeId);
      // The block and both standings are read again under the locks.
      const tieNow = await this.repo.tieOf(db, app, tieId);
      const blocked = await this.notificationsRepo.blockedBetween(db, userId, calleeId);
      const caller = await this.repo.personOf(db, app, userId, now);
      const callee = await this.repo.personOf(db, app, calleeId, now);
      const writers = await this.repo.writersOf(db, app, tieId);
      const mine = await this.repo.openCallsOf(db, userId, now);
      const theirs = await this.repo.openCallsOf(db, calleeId, now);
      const counts = await this.repo.countsFor(db, userId, calleeId, now);
      const terms = termsVersionOf(this.config, app);
      const gate = caller ? callerGate(caller, terms) : 'NOT_ENTERED';
      const facts: StartFacts = {
        callerStanding: gate === 'OK',
        tieLiving:
          !!tieNow &&
          [tieNow.a, tieNow.b].toSorted().join() === [userId, calleeId].toSorted().join() &&
          !!callee,
        blocked,
        bothHaveWritten: writers.has(userId) && writers.has(calleeId),
        callerHasOpenCall: mine.some((call) => countsAsOpen(call, userId, now)),
        ...counts,
      };
      const verdict = decideStart(facts);
      if (verdict !== 'OK') return { verdict, gate };
      const ring = decideRing({
        calleeCallsOn: callee?.callsOn ?? false,
        calleeTermsCurrent: callee?.profile?.termsVersion === terms,
        calleeSuspended: !callee || !callee.active || !callee.profile || callee.profile.suspended,
        calleeBusy: theirs.some((call) => countsAsOpen(call, calleeId, now)),
      });
      const call = await this.repo.create(db, {
        id,
        app,
        callerId: userId,
        calleeId,
        tieId,
        createdAt: now,
        ringExpiresAt: ringExpiresAtOf(now),
        expiresAt: logExpiresAtOf(now),
        notRung: ring === 'NOT_RUNG',
      });
      return {
        verdict: 'OK' as const,
        call,
        rung: ring === 'RING',
        callerName: caller?.profile?.name ?? '',
      };
    });

    switch (result.verdict) {
      case 'OK':
        break;
      case 'CALLER_NOT_ALLOWED':
        throw gateError(
          app,
          'gate' in result && result.gate !== 'OK' ? result.gate : 'NOT_ENTERED',
        );
      case 'NOT_AVAILABLE':
        throw new ConflictException({
          detail: 'You can only call someone who has written to you',
          code: 'CALL_NOT_AVAILABLE',
        });
      case 'IN_PROGRESS':
        throw new ConflictException({
          detail: 'You already have a call in progress',
          code: 'CALL_IN_PROGRESS',
        });
      case 'RATE_LIMITED':
        throw new HttpException('Too many calls', HttpStatus.TOO_MANY_REQUESTS);
      default:
        throw new NotFoundException('Not found');
    }

    const { call, rung, callerName } = result;
    this.armRing(call);
    this.later(() => this.afterStart(call, rung, callerName, now));
    return { id: call.id, state: 'RINGING', ringExpiresAt: call.ringExpiresAt.toISOString() };
  }

  /** The caller's page is told the same for every call; the callee is rung only when the rules say so. */
  private async afterStart(
    call: CallRecord,
    rung: boolean,
    callerName: string,
    now: Date,
  ): Promise<void> {
    this.streams.send(call.callerId, call.app as CallApp, {
      event: 'call.state',
      data: { id: call.id, state: 'ringing' },
    });
    if (!rung) return;
    // A block or an end may have come between the commit and here: read the row and the block again.
    if (!(await this.stillRinging(call))) return;
    this.streams.send(call.calleeId, call.app as CallApp, {
      event: 'call.ringing',
      data: {
        id: call.id,
        app: call.app as CallApp,
        tieId: call.tieId,
        name: callerName,
        ringExpiresAt: call.ringExpiresAt.toISOString(),
      },
    });
    await this.push.notify({
      userId: call.calleeId,
      app: call.app,
      kind: 'INCOMING_CALL',
      actorId: call.callerId,
      data: { callId: call.id, tieId: call.tieId },
      now,
    });
    // The entry may have been written after the end that deleted it.
    if (!(await this.stillRinging(call))) {
      await this.notificationsRepo.deleteCallEntries(call.id, call.calleeId, 'INCOMING_CALL');
    }
  }

  private async stillRinging(call: CallRecord): Promise<boolean> {
    const fresh = await this.repo.find(call.id);
    if (!fresh || fresh.state !== 'RINGING') return false;
    return !(await this.notificationsRepo.blockedNow(call.callerId, call.calleeId));
  }

  // ---- Reading a call ----------------------------------------------------------------------------

  /** `GET /calls/current`: the person's one open call in the app, as their own side sees it. */
  async current(
    userId: string,
    app: CallApp,
    now = new Date(),
  ): Promise<{ call: CallStreamView | null }> {
    await this.gate(userId, app, now);
    return { call: await this.viewOf(userId, app, now) };
  }

  /**
   * The open call of a person in an app, through the one caller-side view (`callerView`) or the
   * callee's (`calleeView`). The name is the other person's in that app now. It is not filtered by
   * their standing: a caller must not learn from a missing name that the callee is suspended.
   */
  private async viewOf(userId: string, app: CallApp, now: Date): Promise<CallStreamView | null> {
    for (const row of await this.repo.openCalls(userId, now, app)) {
      const role = roleOf(row, userId);
      if (!role) continue;
      const state = role === 'CALLER' ? callerView(row, now) : calleeView(row, now);
      if (!state) continue;
      const otherId = role === 'CALLER' ? row.calleeId : row.callerId;
      const name = (await this.repo.namesIn(app, [otherId])).get(otherId) ?? null;
      return {
        id: row.id,
        app,
        tieId: row.tieId,
        role,
        state,
        name,
        ringExpiresAt: row.ringExpiresAt.toISOString(),
        answeredAt: row.answeredAt?.toISOString() ?? null,
      };
    }
    return null;
  }

  // ---- The stream --------------------------------------------------------------------------------

  /**
   * `GET /calls/events`: opens the stream of one app for the person and sends the snapshot first.
   * 429 when they already have five.
   */
  async openStream(
    userId: string,
    app: CallApp,
    sessionId: string | undefined,
    sink: StreamSink,
    now = new Date(),
  ): Promise<StreamHandle> {
    await this.gate(userId, app, now);
    const handle = this.streams.open(userId, app, sessionId, sink);
    try {
      this.streams.sendTo(handle, {
        event: 'call.snapshot',
        data: { call: await this.viewOf(userId, app, now) },
      });
    } catch (error) {
      this.streams.release(handle);
      throw error;
    }
    return handle;
  }

  closeStream(handle: StreamHandle): void {
    this.streams.release(handle);
  }

  /** Every 25 seconds: a comment line down every stream, and the streams of a revoked session close. */
  async tickStreams(now = new Date()): Promise<void> {
    this.streams.keepAlive();
    await this.closeRevokedStreams(now);
  }

  /** A stream ends with its session (signing out everywhere, a password change, a revoked device). */
  async closeRevokedStreams(now = new Date()): Promise<void> {
    try {
      const checked = new Map<string, boolean>();
      for (const handle of this.streams.all()) {
        if (!handle.sessionId) continue;
        const key = `${handle.userId}:${handle.sessionId}`;
        if (!checked.has(key)) {
          checked.set(key, await this.repo.sessionLive(handle.sessionId, handle.userId, now));
        }
        if (!checked.get(key)) this.streams.closeSession(handle.userId, handle.sessionId);
      }
    } catch (error) {
      this.logger.warn(`Sessions of the streams not checked: ${String(error)}`);
    }
  }

  // ---- The person's actions ---------------------------------------------------------------------

  /** Accepts: only the callee, only in time. Both seats and the room exist before this answers. */
  async accept(userId: string, callId: string, now = new Date()): Promise<void> {
    const probe = await this.partyOf(userId, callId);
    await this.gate(userId, probe.app as CallApp, now);
    // The room is made before the transaction, so no call to the SFU runs under its locks.
    const mayStart =
      probe.calleeId === userId &&
      probe.state === 'RINGING' &&
      now.getTime() < probe.ringExpiresAt.getTime();
    const roomReady = mayStart ? await this.media.prepare(probe) : true;
    const outcome = await this.transition(callId, { type: 'ACCEPT' }, userId, now, { roomReady });
    await this.dropUnusedRoom(callId, outcome, now);
    if (outcome.startFailed) {
      throw new ServiceUnavailableException(
        outcome.startFailed === 'full'
          ? { detail: 'The call could not start', code: 'CALL_CAPACITY' }
          : { detail: 'Calls are not available right now', code: 'CALL_UNAVAILABLE' },
      );
    }
    this.answer(outcome);
  }

  /** An accept that did not start the call leaves no room behind (a room of a running call stays). */
  private async dropUnusedRoom(callId: string, outcome: TransitionOutcome, now: Date) {
    if (outcome.decision.outcome === 'apply' && outcome.decision.effects.openRoom) return;
    const fresh = await this.repo.find(callId);
    if (fresh?.state === 'ACTIVE') return;
    await this.media.dropRoom(roomOf(callId), now);
  }

  async decline(userId: string, callId: string, now = new Date()): Promise<void> {
    await this.partyOf(userId, callId);
    this.answer(await this.transition(callId, { type: 'DECLINE' }, userId, now));
  }

  /** The caller's cancel; for a call that was never rung it closes the caller's ring screen at once. */
  async cancel(userId: string, callId: string, now = new Date()): Promise<void> {
    await this.partyOf(userId, callId);
    this.answer(await this.transition(callId, { type: 'CANCEL' }, userId, now));
  }

  async end(userId: string, callId: string, now = new Date()): Promise<void> {
    await this.partyOf(userId, callId);
    this.answer(await this.transition(callId, { type: 'END' }, userId, now));
  }

  /**
   * The only route that returns a token. Every issue re-checks, in order: a party of the call, the
   * call is ACTIVE, the account in standing, no block (read under the pair lock), the identity not
   * revoked, capacity. A failed check is the same 404, or 409 `CALL_ENDED` for a call that ended.
   */
  async token(
    userId: string,
    callId: string,
    now = new Date(),
  ): Promise<{ media: { url: string; token: string }; expiresIn: number }> {
    const probe = await this.partyOf(userId, callId);
    await this.gate(userId, probe.app as CallApp, now);
    const outcome = await this.transition(callId, { type: 'TOKEN' }, userId, now);
    if (outcome.decision.outcome !== 'allow' || !outcome.call) this.answer(outcome, true);
    const call = outcome.call!;
    try {
      const access = await this.media.issue(call, userId, now);
      if (!access) throw notFound();
      // A rejoin with a new token cancels the timer that would end the call DROPPED.
      this.cancelDrops(callId, this.media.identityOf(callId, userId));
      return access;
    } catch (error) {
      if (error instanceof CallsMediaError) {
        throw new ServiceUnavailableException(
          error.kind === 'full'
            ? { detail: 'The call could not start', code: 'CALL_CAPACITY' }
            : { detail: 'Calls are not available right now', code: 'CALL_UNAVAILABLE' },
        );
      }
      throw error;
    }
  }

  /** A party of the call, or the same 404 as for a call that is not theirs or does not exist. */
  private async partyOf(userId: string, callId: string): Promise<CallRecord> {
    const call = await this.repo.find(callId);
    if (!call || !roleOf(call, userId)) throw notFound();
    // A call that was never rung does not exist for the callee.
    if (call.calleeId === userId && call.endReason === 'NOT_RUNG') throw notFound();
    return call;
  }

  /** What a person's action is answered with: nothing, the same 404, or `CALL_ENDED`. */
  private answer(outcome: TransitionOutcome, mustAllow = false): void {
    switch (outcome.decision.outcome) {
      case 'denied':
        throw notFound();
      case 'conflict':
        throw callEnded();
      case 'apply':
        if (outcome.decision.refused || mustAllow) throw callEnded();
        return;
      case 'allow':
        return;
      default:
        // A cancel that only closes the view, or nothing to do: a 204 that changes nothing else.
        if (mustAllow) throw callEnded();
    }
  }

  // ---- Reports and blocks ------------------------------------------------------------------------

  /**
   * `POST /calls/:id/report`: the app's own report against the other person, with the call's id
   * and facts, while the call is open and for 30 days after it, whether or not the tie still
   * exists. With `block`, the shared block follows once the report is stored.
   */
  async report(
    userId: string,
    callId: string,
    input: CallReportInput,
    now = new Date(),
  ): Promise<void> {
    const call = await this.partyOf(userId, callId);
    const app = call.app as CallApp;
    if (now.getTime() >= call.expiresAt.getTime()) throw notFound();
    if (!CALL_REPORT_REASONS[app].includes(input.reason)) {
      throw new BadRequestException({
        errors: [{ path: 'reason', message: 'This reason does not apply to a call' }],
      });
    }
    const info = buildCallInfo(call, userId);
    if (!info) throw notFound();
    const reportedId = call.callerId === userId ? call.calleeId : call.callerId;
    const callInfo = info as unknown as Prisma.InputJsonObject;
    if (app === 'SWIPE') {
      await this.swipe.reportFromCall(
        {
          reporterId: userId,
          reportedId,
          matchId: call.tieId,
          reason: input.reason as SwipeReason,
          details: input.details,
          callId: call.id,
          callInfo,
        },
        now,
      );
    } else {
      await this.cruising.reportFromCall(
        {
          reporterId: userId,
          reportedId,
          conversationId: call.tieId,
          reason: input.reason as CruisingReason,
          details: input.details,
          callId: call.id,
          callInfo,
        },
        now,
      );
    }
    // After the report is stored, so the tie and the transcript exist when it is made.
    if (input.block) await this.blockOther(userId, reportedId, app);
  }

  /** `POST /calls/:id/block`: the shared block of the other person; the call ends by its own event. */
  async block(userId: string, callId: string): Promise<void> {
    const call = await this.partyOf(userId, callId);
    await this.blockOther(
      userId,
      call.callerId === userId ? call.calleeId : call.callerId,
      call.app as CallApp,
    );
  }

  private async blockOther(userId: string, otherId: string, app: CallApp): Promise<void> {
    try {
      await this.safety.block(userId, otherId, app);
    } catch (error) {
      // The other account is gone: nothing left to block, and the call is gone with it.
      if (!(error instanceof NotFoundException)) throw error;
    }
  }

  // ---- The transition: one transaction --------------------------------------------------------------

  /** What accept and a token read again under the locks: the block and both standings. */
  private async factsOf(
    db: Prisma.TransactionClient,
    call: Pick<CallRecord, 'app' | 'callerId' | 'calleeId' | 'tieId'>,
    now: Date,
  ): Promise<TransitionFacts> {
    const app = call.app as CallApp;
    const blocker = await this.repo.blockerOf(db, call.callerId, call.calleeId);
    const caller = await this.repo.personOf(db, app, call.callerId, now);
    const callee = await this.repo.personOf(db, app, call.calleeId, now);
    const inStanding = (person: typeof caller) =>
      !!person && person.active && !!person.profile && !person.profile.suspended;
    const tie = await this.repo.tieOf(db, app, call.tieId);
    return {
      blocker,
      outOfStanding: !inStanding(caller) ? 'CALLER' : !inStanding(callee) ? 'CALLEE' : null,
      tieGone:
        !tie ||
        [tie.a, tie.b].toSorted().join() !== [call.callerId, call.calleeId].toSorted().join(),
    };
  }

  /**
   * One event on one call, in one transaction: the pair lock, the two accounts, the person locks, the
   * block and the standings read again (for what hands something out), the call row `FOR UPDATE` and
   * `decideTransition` on the row as it is read there. A person's action (`userId`) is answered by the
   * caller from the outcome; the system's (the timer, the sweep, the handlers) is not. What follows the
   * commit runs off the request.
   */
  async transition(
    callId: string,
    event: CallEvent,
    userId: string | null,
    now: Date,
    context: { roomReady?: boolean } = {},
  ): Promise<TransitionOutcome> {
    const probe = await this.repo.find(callId);
    if (!probe) return { call: null, decision: { outcome: 'denied' } };
    const role = userId === null ? null : roleOf(probe, userId);
    if (
      userId !== null &&
      (role === null || (role === 'CALLEE' && probe.endReason === 'NOT_RUNG'))
    ) {
      return { call: probe, decision: { outcome: 'denied' } };
    }
    const outcome = await this.repo.transaction(async (db): Promise<TransitionOutcome> => {
      await lockPair(db, probe.callerId, probe.calleeId);
      // An account that is gone took the call with it (cascade): nothing to decide.
      if (!(await lockAccounts(db, probe.callerId, probe.calleeId))) {
        return { call: null, decision: { outcome: 'noop' } };
      }
      await this.repo.lockPersons(db, probe.callerId, probe.calleeId);
      const facts =
        event.type === 'ACCEPT' || event.type === 'TOKEN'
          ? await this.factsOf(db, probe, now)
          : undefined;
      const call = await this.repo.lockRow(db, callId);
      if (!call) return { call: null, decision: { outcome: 'noop' } };
      let decision = decideTransition(call, event, role, now, facts);
      let startFailed: TransitionOutcome['startFailed'];
      if (decision.outcome === 'apply' && decision.effects.openRoom) {
        // Both seats in one admission, on this connection and last of the locks; if they cannot
        // be had (or the room could not be made), the call never starts and both are told.
        if (!this.media.available || context.roomReady === false) {
          startFailed = 'unavailable';
        } else if (!(await this.media.reserve(call, now, db))) {
          startFailed = 'full';
        }
        if (startFailed) decision = decideTransition(call, { type: 'START_FAILED' }, role, now);
      }
      if (decision.outcome === 'apply') {
        if (!(await this.repo.applyPatch(db, call.id, call.state, decision.patch))) {
          // Cannot happen under the row lock; rolls the seats back with the rest.
          throw new Error('The call changed under its own lock');
        }
        if (decision.effects.revokeIdentities && this.media.available) {
          // With the end, in the same transaction, so a token still valid cannot join again.
          await this.media.revoke(call, db, now);
        }
      } else if (decision.outcome === 'close-caller-view') {
        await this.repo.closeCallerView(db, call.id, decision.callerClosedAt);
      }
      return { call, decision, ...(startFailed ? { startFailed } : {}) };
    });
    if (outcome.call) {
      const call = outcome.call;
      this.later(() => this.settle(call, outcome.decision, event, now));
    }
    return outcome;
  }

  /** After the commit: the events, the entries, the room and the timers. */
  private async settle(
    call: CallRecord,
    decision: CallDecision,
    event: CallEvent,
    now: Date,
  ): Promise<void> {
    const app = call.app as CallApp;
    for (const planned of planEvents(decision, event)) {
      const target = planned.to === 'CALLER' ? call.callerId : call.calleeId;
      this.streams.send(
        target,
        app,
        planned.kind === 'accepted'
          ? { event: 'call.accepted', data: { id: call.id } }
          : { event: 'call.ended', data: { id: call.id, reason: planned.reason } },
      );
    }
    if (decision.outcome !== 'apply') return;
    const { effects, patch } = decision;
    const after = { ...call, ...patch };
    if (effects.openRoom) {
      this.armConnect(call);
      this.armLimit(after);
    }
    if (patch.state === 'ENDED') {
      clearTimeout(this.connectTimers.get(call.id));
      this.connectTimers.delete(call.id);
      clearTimeout(this.limitTimers.get(call.id));
      this.limitTimers.delete(call.id);
      this.cancelDrops(call.id);
      this.lowSince.delete(roomOf(call.id));
    }
    if (effects.deleteRoom) await this.media.close(after, now, effects.revokeIdentities);
    if (effects.deleteIncomingEntry) {
      await this.notificationsRepo.deleteCallEntries(call.id, call.calleeId, 'INCOMING_CALL');
    }
    if (effects.writeMissedEntry) {
      await this.push.notify({
        userId: call.calleeId,
        app: call.app,
        kind: 'MISSED_CALL',
        actorId: call.callerId,
        data: { callId: call.id, tieId: call.tieId },
        now,
      });
    }
  }

  // ---- Blocks and standing ---------------------------------------------------------------------------

  /** A block between two people, in any app, ends the calls between them. Never throws. */
  async onBlocked(event: AdultBlockedEvent, now = new Date()): Promise<void> {
    try {
      for (const row of await this.repo.openCalls(event.a, now)) {
        if (row.callerId !== event.b && row.calleeId !== event.b) continue;
        const blocker = row.callerId === event.a ? 'CALLER' : 'CALLEE';
        await this.transition(row.id, { type: 'BLOCK', blocker }, null, now);
      }
    } catch (error) {
      this.logger.error(`A block's calls were not ended: ${String(error)}`);
    }
  }

  /**
   * A match or a conversation ended (unmatched, left): a call exists only on a living tie, so the
   * calls on it end as a block by the person who left ends them. Never throws.
   */
  async onTieEnded(event: AdultTieEndedEvent, now = new Date()): Promise<void> {
    try {
      if (!CALL_APPS.includes(event.app as CallApp)) return;
      for (const row of await this.repo.openCallsOfTie(event.app, event.tieId, now)) {
        const blocker = row.callerId === event.by ? 'CALLER' : 'CALLEE';
        await this.transition(row.id, { type: 'TIE_ENDED', who: blocker }, null, now);
      }
    } catch (error) {
      this.logger.error(`A tie's calls were not ended: ${String(error)}`);
    }
  }

  /**
   * A person who can no longer take part: their streams close first, whatever the decisions below
   * say (a ring that is over is handled as a missed call and carries no `closeStreams`), then
   * their calls in the apps the event covers end. Never throws.
   */
  async onStanding(event: AdultStandingEvent, now = new Date()): Promise<void> {
    const apps: readonly CallApp[] = event.scope === 'ALL' ? CALL_APPS : [event.scope];
    this.streams.closeFor(event.userId, event.scope === 'ALL' ? 'ALL' : apps);
    await this.endCallsOf(event.userId, apps, now);
  }

  /** Before an account is deleted: its calls end now, while their rows exist. Never throws. */
  async onDeleting(userId: string, now = new Date()): Promise<void> {
    this.streams.closeFor(userId, 'ALL');
    await this.endCallsOf(userId, CALL_APPS, now);
    await this.flush();
  }

  private async endCallsOf(userId: string, apps: readonly CallApp[], now: Date): Promise<void> {
    try {
      for (const row of await this.repo.openCalls(userId, now)) {
        if (!apps.includes(row.app as CallApp)) continue;
        const who = row.callerId === userId ? 'CALLER' : 'CALLEE';
        await this.transition(row.id, { type: 'STANDING', who }, null, now);
      }
    } catch (error) {
      this.logger.error(`A person's calls were not ended: ${String(error)}`);
    }
  }

  // ---- The sweep: a backstop after a restart --------------------------------------------------------------

  /**
   * Every minute, and once at boot. Rings that are over end MISSED (and the hidden ones close for
   * their caller), running calls past 2 hours end LIMIT, and those whose room has been gone for more
   * than 60 seconds (from when it was found gone) or that have fewer than two in the room for a
   * while end FAILED. It also deletes rooms of `ac_` that no running call owns. Never throws.
   */
  async sweep(now = new Date()): Promise<void> {
    try {
      for (const row of await this.repo.ringOverBefore(now, SWEEP_BATCH)) {
        await this.transition(row.id, { type: 'TIMEOUT' }, null, now);
      }
      await this.sweepActive(now);
    } catch (error) {
      this.logger.error(`Calls sweep failed: ${String(error)}`);
    }
  }

  private async sweepActive(now: Date): Promise<void> {
    const rows = await this.repo.activeCalls(SWEEP_BATCH * 2);
    const running: CallRecord[] = [];
    for (const row of rows) {
      if (row.answeredAt && now.getTime() - row.answeredAt.getTime() >= MAX_CALL_HOURS * HOUR) {
        await this.transition(row.id, { type: 'LIMIT' }, null, now);
      } else {
        running.push(row);
      }
    }
    if (!this.rooms.available) return;
    let listed: Awaited<ReturnType<SfuRoomsService['listRooms']>>;
    try {
      listed = await this.rooms.listRooms();
    } catch (error) {
      this.logger.warn(`Rooms not listed: ${String(error)}`);
      return;
    }
    const names = new Set(listed.map((room) => room.name));
    this.gone.observe(
      running.map((row) => roomOf(row.id)),
      names,
      now,
    );
    for (const row of running) {
      const room = roomOf(row.id);
      const since = this.gone.since(room);
      if (since) {
        await this.transition(row.id, { type: 'ROOM_LOST', goneSince: since }, null, now);
        continue;
      }
      // Fewer than two people for 20 seconds, 30 seconds after the accept: the call never connected
      // or one of them is gone (a webhook was missed).
      if (!row.answeredAt || now.getTime() - row.answeredAt.getTime() < CONNECT_SECONDS * SECOND) {
        continue;
      }
      try {
        const joined = (await this.media.participants(row)).length;
        if (joined >= 2) {
          this.lowSince.delete(room);
          continue;
        }
        const first = this.lowSince.get(room) ?? now.getTime();
        this.lowSince.set(room, first);
        if (now.getTime() - first >= REJOIN_SECONDS * SECOND) {
          await this.transition(row.id, { type: 'NOT_CONNECTED', joined }, null, now);
        }
      } catch (error) {
        this.logger.warn(`Participants of ${room} not listed: ${String(error)}`);
      }
    }
    // A room no running call owns (an account's deletion took its call): deleted once it is old
    // enough that no accept can still be committing it.
    for (const room of listed) {
      const callId = callIdOfRoom(room.name);
      if (callId === null) continue;
      if (now.getTime() - Number(room.creationTime) * SECOND < ORPHAN_ROOM_GRACE_MS) continue;
      // Read per room: the running list above is a batch and not every call that is running.
      if ((await this.repo.find(callId))?.state === 'ACTIVE') continue;
      await this.media.dropRoom(room.name, now);
    }
  }

  // ---- The SFU's webhook for `ac_` rooms --------------------------------------------------------------

  /**
   * Joins and leaves of a call's room. A join of an identity the API did not issue for this call, of
   * a revoked one, or into a call that is not running is removed again at once; a recording event of
   * an `ac_` room is ignored (nothing records).
   */
  async onSfuEvent(event: SfuEvent, now: Date): Promise<void> {
    const callId = callIdOfRoom(event.room);
    if (!callId) return;
    if (event.kind === 'participant_joined') return this.onJoined(callId, event, now);
    if (event.kind === 'participant_left') return this.onLeft(callId, event, now);
    if (event.kind === 'room_finished') {
      const call = await this.repo.find(callId);
      if (call?.state !== 'ACTIVE') return;
      const joined = await this.media.joinedCount(call);
      await this.transition(callId, { type: 'ROOM_FINISHED', joined }, null, now);
    }
  }

  private async onJoined(callId: string, event: SfuEvent, now: Date): Promise<void> {
    const identity = event.identity;
    if (!identity) return;
    const call = await this.repo.find(callId);
    const issued: string[] =
      call?.state === 'ACTIVE' && this.media.available ? this.media.identitiesOf(call) : [];
    if (
      !call ||
      !issued.includes(identity) ||
      (await this.media.isRevoked(event.room, identity, now))
    ) {
      await this.media.removeParticipant(event.room, identity, now);
      return;
    }
    await this.media.confirmJoined(call, identity, now);
    this.cancelDrops(callId, identity);
  }

  private async onLeft(callId: string, event: SfuEvent, _now: Date): Promise<void> {
    const identity = event.identity;
    if (!identity) return;
    const call = await this.repo.find(callId);
    if (call?.state !== 'ACTIVE' || !this.media.available) return;
    if (!this.media.identitiesOf(call).includes(identity)) return;
    // The seat stays (a rejoin is never refused) and goes with the call; the timer ends the call.
    this.armDrop(call, identity);
  }
}
