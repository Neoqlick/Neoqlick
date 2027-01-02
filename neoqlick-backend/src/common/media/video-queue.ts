import { Injectable, Logger } from '@nestjs/common';

/**
 * Videos waiting for the transcoder before it turns away whoever already has one waiting: past it
 * the service is busy for a second video of the same person, never for someone with none waiting.
 */
export const VIDEO_QUEUE_MAX = 100;
/** The most videos waiting, whoever they are: a ceiling for the disk, far above the turns. */
export const VIDEO_QUEUE_CEILING = 1000;

/** A video waiting for the transcoder, and whose it is. */
export interface QueuedVideo {
  id: string;
  ownerId: string;
}

/**
 * Whether a video of a member who has `own` of the `waiting` ones in the queue is turned away
 * (the service is busy): never because of one person's use alone, only when the queue is long and
 * this member is already in it, or when it reaches the ceiling.
 */
export function videoQueueBusy(waiting: number, own: number): boolean {
  return waiting >= VIDEO_QUEUE_CEILING || (waiting >= VIDEO_QUEUE_MAX && own > 0);
}

/**
 * The next video to transcode: the first one of whoever was served longest ago, those never served
 * before anyone, so that all the people waiting take turns and nobody waits behind the many videos
 * of others. `turns`: the turn each owner was last served in. -1 for an empty queue.
 */
export function nextInTurn(
  queue: readonly QueuedVideo[],
  turns: ReadonlyMap<string, number>,
): number {
  let next = -1;
  let oldest = Infinity;
  for (const [index, video] of queue.entries()) {
    const turn = turns.get(video.ownerId) ?? -1;
    if (turn < oldest) {
      oldest = turn;
      next = index;
    }
  }
  return next;
}

/** Works on one waiting video. It should not throw: a job that does is logged and the queue goes on. */
export type VideoHandler = (id: string, signal: AbortSignal) => Promise<void>;

/** What `cancel` found: a waiting video taken out, a running one aborted, or nothing. */
export type Cancelled = 'waiting' | 'running' | null;

/** The job running now. */
export interface RunningVideo {
  lane: string;
  id: string;
  ownerId: string;
  startedAt: Date;
}

/**
 * One app's place in the queue: its own list of waiting videos and the handler that works on them.
 * The queue serves the next video in turn among everyone waiting in every lane.
 */
export class VideoLane {
  /** The videos of this lane waiting for their turn. */
  readonly waiting: QueuedVideo[] = [];

  constructor(
    readonly name: string,
    readonly handler: VideoHandler,
    private readonly queue: VideoQueue,
  ) {}

  /** Puts a video at the end of the line and starts the queue if it was idle. */
  enqueue(video: QueuedVideo): void {
    this.queue.arrive(video);
    this.waiting.push(video);
    this.queue.start();
  }

  /** Whether the video waits in this lane or runs from it. */
  has(id: string): boolean {
    const running = this.queue.running();
    return (
      this.waiting.some((video) => video.id === id) ||
      (running?.lane === this.name && running.id === id)
    );
  }

  /**
   * Takes a video out: a waiting one never runs; a running one is aborted (its handler's `signal`),
   * and the queue goes on with the next when the handler returns.
   */
  cancel(id: string): Cancelled {
    const index = this.waiting.findIndex((video) => video.id === id);
    if (index >= 0) {
      this.waiting.splice(index, 1);
      return 'waiting';
    }
    return this.queue.abortRunning(this.name, id) ? 'running' : null;
  }

  /**
   * After a restart: the videos whose received file still exists go back in the line, the others
   * are given to `fail`. One already here is not queued twice.
   */
  async resume(
    pending: readonly QueuedVideo[],
    hasInput: (id: string) => Promise<boolean>,
    fail: (id: string) => Promise<void>,
  ): Promise<void> {
    for (const video of pending) {
      if (this.has(video.id)) continue;
      if (await hasInput(video.id)) this.enqueue(video);
      else await fail(video.id);
    }
  }

  /** Resolves once the whole queue is empty (tests and shutdown). */
  idle(): Promise<void> {
    return this.queue.idle();
  }
}

/**
 * One transcode at a time on the whole server, shared by every app that takes videos (Cruising
 * today, Swipe next), so two transcodes never compete for the CPU. Each app registers a lane.
 * People take turns across all the lanes: a person's videos wait behind nobody else's many.
 */
@Injectable()
export class VideoQueue {
  private readonly logger = new Logger(VideoQueue.name);
  private readonly lanes: VideoLane[] = [];
  /** Whether a loop is working through the line: cleared in the same tick the loop ends. */
  private busy = false;
  private loop: Promise<void> = Promise.resolve();
  /** The order the videos arrived in, across every lane. */
  private readonly arrivals = new WeakMap<QueuedVideo, number>();
  private arrived = 0;
  private current: (RunningVideo & { controller: AbortController }) | null = null;

  lane(name: string, handler: VideoHandler): VideoLane {
    const lane = new VideoLane(name, handler, this);
    this.lanes.push(lane);
    return lane;
  }

  /** Every video waiting, in every lane. */
  waitingCount(): number {
    return this.lanes.reduce((sum, lane) => sum + lane.waiting.length, 0);
  }

  /** The videos of one person waiting, in every lane. */
  waitingOf(ownerId: string): number {
    return this.lanes.reduce(
      (sum, lane) => sum + lane.waiting.filter((video) => video.ownerId === ownerId).length,
      0,
    );
  }

  /** The job running now, or null. */
  running(): RunningVideo | null {
    if (!this.current) return null;
    const { lane, id, ownerId, startedAt } = this.current;
    return { lane, id, ownerId, startedAt };
  }

  /** Aborts the running job when it is this one (a lane's video). */
  abortRunning(lane: string, id: string): boolean {
    if (this.current?.lane !== lane || this.current.id !== id) return false;
    this.current.controller.abort();
    return true;
  }

  /** Notes that a video arrived, so the lanes are served in the order their videos came. */
  arrive(video: QueuedVideo): void {
    this.arrivals.set(video, this.arrived++);
  }

  /** Starts working through the line when nothing is. */
  start(): void {
    if (this.busy) return;
    this.busy = true;
    this.loop = this.drain();
  }

  /** Resolves once the queue is empty. */
  async idle(): Promise<void> {
    let loop: Promise<void>;
    do {
      loop = this.loop;
      await loop;
    } while (this.busy || loop !== this.loop);
  }

  private async drain(): Promise<void> {
    // Lasts as long as the queue has something: an empty one forgets whose turn it was.
    const turns = new Map<string, number>();
    for (let turn = 0; ; turn += 1) {
      const all = this.lanes
        .flatMap((lane) => lane.waiting.map((video) => ({ lane, video })))
        // A video put in a waiting list by hand has no number: it is older than any that has one, and
        // the sort is stable, so those keep the order of their lane.
        .map((entry) => ({ ...entry, arrival: this.arrivals.get(entry.video) ?? -1 }))
        .toSorted((a, b) => a.arrival - b.arrival);
      const next =
        all[
          nextInTurn(
            all.map((entry) => entry.video),
            turns,
          )
        ];
      if (!next) {
        // Cleared here, in the same tick as the last look, so a video that arrives now starts a new loop.
        this.busy = false;
        return;
      }
      next.lane.waiting.splice(next.lane.waiting.indexOf(next.video), 1);
      turns.set(next.video.ownerId, turn);
      const controller = new AbortController();
      this.current = {
        lane: next.lane.name,
        id: next.video.id,
        ownerId: next.video.ownerId,
        startedAt: new Date(),
        controller,
      };
      try {
        await next.lane.handler(next.video.id, controller.signal);
      } catch (error) {
        this.logger.error(
          `Video ${next.video.id} (${next.lane.name}) not processed: ${String(error)}`,
        );
      } finally {
        this.current = null;
      }
    }
  }
}
