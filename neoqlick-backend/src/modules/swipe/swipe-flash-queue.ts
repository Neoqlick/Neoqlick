import { HttpException, HttpStatus } from '@nestjs/common';

/** The image work of a publish is queued: this many at once... */
export const FLASH_WORK_CONCURRENCY = 2;
/** ...this many waiting... */
export const FLASH_WORK_QUEUE = 8;
/** ...for at most this long. */
export const FLASH_WORK_WAIT_MS = 10_000;

/** The queue is full or the wait ran out: 503, and the answer says to come back in a few seconds. */
export class FlashBusyException extends HttpException {
  constructor() {
    super(
      { message: 'Flash is busy right now: try again in a moment', code: 'FLASH_BUSY' },
      HttpStatus.SERVICE_UNAVAILABLE,
    );
  }
}

/** A profile photo is queued on its own, so a run of uploads never holds a Flash back. */
export class PhotoBusyException extends HttpException {
  constructor() {
    super(
      { message: 'Photos are busy right now: try again in a moment', code: 'PHOTO_BUSY' },
      HttpStatus.SERVICE_UNAVAILABLE,
    );
  }
}

/**
 * A small in-process queue for the memory-heavy image work: a few at a time, a short line, a short
 * wait. A request that cannot get in is refused before it has written anything.
 */
export class WorkQueue {
  private running = 0;
  private readonly waiting: { start: () => void; timer: ReturnType<typeof setTimeout> }[] = [];

  constructor(
    private readonly concurrency = FLASH_WORK_CONCURRENCY,
    private readonly capacity = FLASH_WORK_QUEUE,
    private readonly waitMs = FLASH_WORK_WAIT_MS,
    private readonly busy: () => HttpException = () => new FlashBusyException(),
  ) {}

  /** Work running now and waiting, for the tests. */
  get load(): { running: number; waiting: number } {
    return { running: this.running, waiting: this.waiting.length };
  }

  async run<T>(work: () => Promise<T>): Promise<T> {
    await this.enter();
    try {
      return await work();
    } finally {
      this.leave();
    }
  }

  private enter(): Promise<void> {
    if (this.running < this.concurrency) {
      this.running += 1;
      return Promise.resolve();
    }
    if (this.waiting.length >= this.capacity) return Promise.reject(this.busy());
    return new Promise<void>((resolve, reject) => {
      const entry = {
        start: () => {
          clearTimeout(entry.timer);
          this.running += 1;
          resolve();
        },
        timer: setTimeout(() => {
          const at = this.waiting.indexOf(entry);
          if (at !== -1) this.waiting.splice(at, 1);
          reject(this.busy());
        }, this.waitMs),
      };
      entry.timer.unref();
      this.waiting.push(entry);
    });
  }

  private leave(): void {
    this.running -= 1;
    this.waiting.shift()?.start();
  }
}
