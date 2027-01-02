/**
 * A small in-process queue for the memory-heavy image work: a few at a time, a short line, a short
 * wait. A request that cannot get in is refused before it has written anything.
 */
export class WorkQueue {
  private running = 0;
  private readonly waiting: { start: () => void; timer: ReturnType<typeof setTimeout> }[] = [];

  constructor(
    private readonly concurrency: number,
    private readonly capacity: number,
    private readonly waitMs: number,
    private readonly busy: () => Error,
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
