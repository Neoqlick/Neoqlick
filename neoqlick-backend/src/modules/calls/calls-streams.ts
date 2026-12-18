import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import type { CallApp } from './calls.rules.js';

/** At most this many streams per account (a sixth is a 429). */
export const MAX_STREAMS_PER_ACCOUNT = 5;
/** A comment line goes down every stream this often, so a proxy never closes an idle one. */
export const KEEPALIVE_MS = 25_000;

/**
 * The events of a call stream. The coarse reasons of `call.ended` never say `blocked`, `suspended`
 * or `not-rung` and never who did it. No event holds a token, a message or any name but the
 * caller's in `call.ringing`.
 */
export type CallEndedReason = 'cancelled' | 'missed' | 'ended' | 'failed';

export interface CallStreamView {
  id: string;
  app: CallApp;
  tieId: string;
  role: 'CALLER' | 'CALLEE';
  state: 'RINGING' | 'ACTIVE';
  name: string | null;
  ringExpiresAt: string;
  answeredAt: string | null;
}

export type CallStreamEvent =
  | { event: 'call.snapshot'; data: { call: CallStreamView | null } }
  | {
      event: 'call.ringing';
      data: { id: string; app: CallApp; tieId: string; name: string; ringExpiresAt: string };
    }
  | { event: 'call.state'; data: { id: string; state: 'ringing' } }
  | { event: 'call.accepted'; data: { id: string } }
  | { event: 'call.ended'; data: { id: string; reason: CallEndedReason } };

/** Where a stream writes: the HTTP response (tests give their own). */
export interface StreamSink {
  write(chunk: string): unknown;
  end(): unknown;
}

export interface StreamHandle {
  readonly userId: string;
  readonly app: CallApp;
  /** The session (refresh-token family) the stream was opened with, when the token names one. */
  readonly sessionId: string | undefined;
  readonly closed: boolean;
}

interface Entry extends StreamHandle {
  closed: boolean;
  sink: StreamSink;
}

/** One frame of the stream, as the browser's `EventSource` reads it. */
export function frame(event: CallStreamEvent): string {
  return `event: ${event.event}\ndata: ${JSON.stringify(event.data)}\n\n`;
}

/**
 * The open call streams, in memory (one API instance, as the Videochat matchmaker). The database is
 * the truth and an event is a hint: a stream lost in a deploy costs one reconnect and a
 * `GET /calls/current`.
 */
@Injectable()
export class CallsStreams {
  private readonly byUser = new Map<string, Set<Entry>>();

  /** Opens a stream; 429 when the account already has five. */
  open(
    userId: string,
    app: CallApp,
    sessionId: string | undefined,
    sink: StreamSink,
  ): StreamHandle {
    const mine = this.byUser.get(userId) ?? new Set<Entry>();
    if (mine.size >= MAX_STREAMS_PER_ACCOUNT) {
      throw new HttpException('Too many open streams', HttpStatus.TOO_MANY_REQUESTS);
    }
    const entry: Entry = { userId, app, sessionId, closed: false, sink };
    mine.add(entry);
    this.byUser.set(userId, mine);
    return entry;
  }

  /** The stream went away (the browser closed it, or the API did). Idempotent. */
  release(handle: StreamHandle): void {
    const entry = handle as Entry;
    if (!entry.closed) entry.closed = true;
    const mine = this.byUser.get(entry.userId);
    mine?.delete(entry);
    if (mine?.size === 0) this.byUser.delete(entry.userId);
  }

  count(userId: string): number {
    return this.byUser.get(userId)?.size ?? 0;
  }

  /** Writes to one stream. A sink that throws closes the stream. */
  sendTo(handle: StreamHandle, event: CallStreamEvent): void {
    this.write(handle as Entry, frame(event));
  }

  /** Sends an event to every open stream of the account in that app. */
  send(userId: string, app: CallApp, event: CallStreamEvent): void {
    const text = frame(event);
    for (const entry of this.byUser.get(userId) ?? []) {
      if (entry.app === app) this.write(entry, text);
    }
  }

  /**
   * Closes every stream of the account in the apps (`'ALL'`: every app). The person's standing ended
   * there, so nothing more is sent to them.
   */
  closeFor(userId: string, apps: readonly CallApp[] | 'ALL'): void {
    for (const entry of this.byUser.get(userId) ?? []) {
      if (apps === 'ALL' || apps.includes(entry.app)) this.close(entry);
    }
  }

  /** The streams of one session (a revoked session ends them all). */
  closeSession(userId: string, sessionId: string): void {
    for (const entry of this.byUser.get(userId) ?? []) {
      if (entry.sessionId === sessionId) this.close(entry);
    }
  }

  /** Every open stream, for the keepalive and the check of their sessions. */
  all(): StreamHandle[] {
    return [...this.byUser.values()].flatMap((set) => [...set]);
  }

  /** A comment line down every stream. */
  keepAlive(): void {
    for (const entry of this.all() as Entry[]) this.write(entry, ': keepalive\n\n');
  }

  /** Closes every stream (shutdown). */
  closeAll(): void {
    for (const entry of this.all() as Entry[]) this.close(entry);
  }

  private write(entry: Entry, chunk: string): void {
    if (entry.closed) return;
    try {
      entry.sink.write(chunk);
    } catch {
      this.close(entry);
    }
  }

  private close(entry: Entry): void {
    try {
      entry.sink.end();
    } catch {
      // Already gone.
    }
    this.release(entry);
  }
}
