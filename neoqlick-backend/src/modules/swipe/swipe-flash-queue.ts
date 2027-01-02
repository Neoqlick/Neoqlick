import { WorkQueue as SharedWorkQueue } from '../../common/media/work-queue.js';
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
 * The work queue of the image work: two at once, a short line, a short wait, and the Flash's own
 * answer when it is full.
 */
export class WorkQueue extends SharedWorkQueue {
  constructor(
    concurrency = FLASH_WORK_CONCURRENCY,
    capacity = FLASH_WORK_QUEUE,
    waitMs = FLASH_WORK_WAIT_MS,
    busy: () => Error = () => new FlashBusyException(),
  ) {
    super(concurrency, capacity, waitMs, busy);
  }
}
