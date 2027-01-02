import { describe, expect, it } from 'vitest';
import { nextInTurn, VideoQueue, videoQueueBusy, type VideoHandler } from './video-queue.js';

/** A promise the test settles by hand. */
function gate() {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

/** A handler that records what it worked on and can be held open per video. */
function recorder(holds: Record<string, Promise<void>> = {}) {
  const started: string[] = [];
  const finished: string[] = [];
  let active = 0;
  let mostAtOnce = 0;
  const handler: VideoHandler = async (id) => {
    started.push(id);
    active += 1;
    mostAtOnce = Math.max(mostAtOnce, active);
    await holds[id];
    active -= 1;
    finished.push(id);
  };
  return { handler, started, finished, mostAtOnce: () => mostAtOnce };
}

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

describe('VideoQueue', () => {
  it('serves people in turns, not in the order of whoever sent most', async () => {
    const first = gate();
    const work = recorder({ a1: first.promise });
    const queue = new VideoQueue();
    const lane = queue.lane('cruising', work.handler);
    lane.enqueue({ id: 'a1', ownerId: 'a' });
    lane.enqueue({ id: 'a2', ownerId: 'a' });
    lane.enqueue({ id: 'a3', ownerId: 'a' });
    lane.enqueue({ id: 'b1', ownerId: 'b' });
    first.open();
    await queue.idle();
    expect(work.started).toEqual(['a1', 'b1', 'a2', 'a3']);
  });

  it('takes turns across lanes, and one person\u0027s own videos keep their order', async () => {
    const first = gate();
    const seen: string[] = [];
    const handler: VideoHandler = async (id) => {
      seen.push(id);
      if (id === 'c0') await first.promise;
    };
    const queue = new VideoQueue();
    const cruising = queue.lane('cruising', handler);
    const swipe = queue.lane('swipe', handler);
    cruising.enqueue({ id: 'c0', ownerId: 'x' });
    cruising.enqueue({ id: 'c1', ownerId: 'x' });
    swipe.enqueue({ id: 's1', ownerId: 'x' });
    swipe.enqueue({ id: 's2', ownerId: 'y' });
    first.open();
    await queue.idle();
    // x was served first, so y goes next; then x's own two in the order they were queued.
    expect(seen).toEqual(['c0', 's2', 'c1', 's1']);
  });

  it('serves the lanes in the order their videos arrived, not the order the lanes were made', async () => {
    const first = gate();
    const seen: string[] = [];
    const handler: VideoHandler = async (id) => {
      seen.push(id);
      if (id === 'start') await first.promise;
    };
    const queue = new VideoQueue();
    const cruising = queue.lane('cruising', handler);
    const swipe = queue.lane('swipe', handler);
    cruising.enqueue({ id: 'start', ownerId: 'z' });
    // Swipe's people arrive first, Cruising's after them: none of them was served before.
    swipe.enqueue({ id: 's-a', ownerId: 'a' });
    swipe.enqueue({ id: 's-b', ownerId: 'b' });
    cruising.enqueue({ id: 'c-c', ownerId: 'c' });
    cruising.enqueue({ id: 'c-a', ownerId: 'a' });
    first.open();
    await queue.idle();
    // a, b, c are served in arrival order, then a's second video (a was served before c).
    expect(seen).toEqual(['start', 's-a', 's-b', 'c-c', 'c-a']);
  });

  it('keeps the videos of one person in arrival order across lanes', async () => {
    const first = gate();
    const seen: string[] = [];
    const handler: VideoHandler = async (id) => {
      seen.push(id);
      if (id === 'start') await first.promise;
    };
    const queue = new VideoQueue();
    const cruising = queue.lane('cruising', handler);
    const swipe = queue.lane('swipe', handler);
    cruising.enqueue({ id: 'start', ownerId: 'z' });
    swipe.enqueue({ id: 'one', ownerId: 'p' });
    cruising.enqueue({ id: 'two', ownerId: 'p' });
    swipe.enqueue({ id: 'three', ownerId: 'p' });
    first.open();
    await queue.idle();
    expect(seen).toEqual(['start', 'one', 'two', 'three']);
  });

  it.each([0, 1, 2, 3, 4, 5, 6, 8])(
    'runs a video that arrives %i microtasks after the last one finished',
    async (hops) => {
      const seen: string[] = [];
      let arrived: Promise<void> = Promise.resolve();
      const queue = new VideoQueue();
      const lane = queue.lane('cruising', async (id) => {
        seen.push(id);
        if (id !== 'a') return;
        // Whatever the loop does next, this arrives a few steps after this job is over.
        let chain: Promise<void> = Promise.resolve();
        for (let hop = 0; hop < hops; hop += 1) chain = chain.then(() => undefined);
        arrived = chain.then(() => lane.enqueue({ id: 'b', ownerId: 'q' }));
      });
      lane.enqueue({ id: 'a', ownerId: 'p' });
      await queue.idle();
      await arrived;
      await queue.idle();
      expect(seen).toEqual(['a', 'b']);
    },
  );

  it('never runs two at once, in one lane or in two', async () => {
    const work = recorder();
    const queue = new VideoQueue();
    const one = queue.lane('one', work.handler);
    const two = queue.lane('two', work.handler);
    for (let index = 0; index < 5; index += 1) {
      one.enqueue({ id: `one-${index}`, ownerId: `o${index}` });
      two.enqueue({ id: `two-${index}`, ownerId: `t${index}` });
    }
    await queue.idle();
    expect(work.finished).toHaveLength(10);
    expect(work.mostAtOnce()).toBe(1);
  });

  it('goes on with the next video when a job fails', async () => {
    const seen: string[] = [];
    const queue = new VideoQueue();
    const lane = queue.lane('cruising', async (id) => {
      seen.push(id);
      if (id === 'bad') throw new Error('ffmpeg blew up');
    });
    lane.enqueue({ id: 'bad', ownerId: 'a' });
    lane.enqueue({ id: 'good', ownerId: 'b' });
    await queue.idle();
    expect(seen).toEqual(['bad', 'good']);
    expect(queue.running()).toBeNull();
    // And it still takes work afterwards.
    lane.enqueue({ id: 'later', ownerId: 'a' });
    await queue.idle();
    expect(seen).toEqual(['bad', 'good', 'later']);
  });

  it('reports what runs and what waits, for every lane', async () => {
    const hold = gate();
    const queue = new VideoQueue();
    const one = queue.lane('one', async (id) => {
      if (id === 'a') await hold.promise;
    });
    const two = queue.lane('two', async () => undefined);
    one.enqueue({ id: 'a', ownerId: 'p' });
    two.enqueue({ id: 'b', ownerId: 'p' });
    two.enqueue({ id: 'c', ownerId: 'q' });
    expect(queue.running()).toMatchObject({ lane: 'one', id: 'a', ownerId: 'p' });
    expect(queue.waitingCount()).toBe(2);
    expect(queue.waitingOf('p')).toBe(1);
    expect(queue.waitingOf('nobody')).toBe(0);
    expect(one.has('a')).toBe(true);
    expect(two.has('b')).toBe(true);
    expect(two.has('a')).toBe(false);
    hold.open();
    await queue.idle();
    expect(queue.waitingCount()).toBe(0);
  });

  describe('a video deleted while it waits or runs', () => {
    it('never runs when it is taken out while waiting', async () => {
      const hold = gate();
      const work = recorder({ first: hold.promise });
      const queue = new VideoQueue();
      const lane = queue.lane('cruising', work.handler);
      lane.enqueue({ id: 'first', ownerId: 'a' });
      lane.enqueue({ id: 'gone', ownerId: 'b' });
      lane.enqueue({ id: 'kept', ownerId: 'c' });
      expect(lane.cancel('gone')).toBe('waiting');
      hold.open();
      await queue.idle();
      expect(work.started).toEqual(['first', 'kept']);
    });

    it('is aborted while it runs, and the queue goes on with the next', async () => {
      const aborted: string[] = [];
      const started: string[] = [];
      const queue = new VideoQueue();
      const lane = queue.lane('swipe', (id, signal) => {
        started.push(id);
        if (id !== 'long') return Promise.resolve();
        return new Promise<void>((resolve) => {
          signal.addEventListener('abort', () => {
            aborted.push(id);
            resolve();
          });
        });
      });
      lane.enqueue({ id: 'long', ownerId: 'a' });
      lane.enqueue({ id: 'next', ownerId: 'b' });
      await tick();
      expect(queue.running()?.id).toBe('long');
      expect(lane.cancel('long')).toBe('running');
      await queue.idle();
      expect(aborted).toEqual(['long']);
      expect(started).toEqual(['long', 'next']);
    });

    it('says nothing was found for a video that is not there, or runs in another lane', async () => {
      const hold = gate();
      const queue = new VideoQueue();
      const one = queue.lane('one', () => hold.promise);
      const two = queue.lane('two', async () => undefined);
      one.enqueue({ id: 'a', ownerId: 'p' });
      expect(one.cancel('unknown')).toBeNull();
      expect(two.cancel('a')).toBeNull();
      expect(queue.running()?.id).toBe('a');
      hold.open();
      await queue.idle();
    });
  });

  describe('resume after a restart', () => {
    it('queues the videos whose file exists and fails the others', async () => {
      const work = recorder();
      const failed: string[] = [];
      const queue = new VideoQueue();
      const lane = queue.lane('cruising', work.handler);
      await lane.resume(
        [
          { id: 'here', ownerId: 'a' },
          { id: 'lost', ownerId: 'b' },
          { id: 'also-here', ownerId: 'c' },
        ],
        (id) => Promise.resolve(id !== 'lost'),
        (id) => {
          failed.push(id);
          return Promise.resolve();
        },
      );
      await queue.idle();
      expect(work.started.toSorted()).toEqual(['also-here', 'here']);
      expect(failed).toEqual(['lost']);
    });

    it('does not queue a video that is already waiting or running', async () => {
      const hold = gate();
      const work = recorder({ a: hold.promise });
      const queue = new VideoQueue();
      const lane = queue.lane('cruising', work.handler);
      lane.enqueue({ id: 'a', ownerId: 'p' });
      lane.enqueue({ id: 'b', ownerId: 'q' });
      await lane.resume(
        [
          { id: 'a', ownerId: 'p' },
          { id: 'b', ownerId: 'q' },
        ],
        () => Promise.resolve(true),
        () => Promise.resolve(),
      );
      hold.open();
      await queue.idle();
      expect(work.started).toEqual(['a', 'b']);
    });
  });
});

const video = (ownerId: string) => ({ id: ownerId, ownerId });

describe('the turns and the busy rule', () => {
  it('picks whoever was served longest ago, and the ones never served first', () => {
    const turns = new Map([
      ['a', 3],
      ['b', 1],
    ]);
    expect(nextInTurn([video('a'), video('b'), video('c')], turns)).toBe(2);
    expect(nextInTurn([video('a'), video('b')], turns)).toBe(1);
    expect(nextInTurn([], turns)).toBe(-1);
  });

  it('turns away only a person already waiting when the queue is long, or anyone at the ceiling', () => {
    expect(videoQueueBusy(99, 5)).toBe(false);
    expect(videoQueueBusy(100, 0)).toBe(false);
    expect(videoQueueBusy(100, 1)).toBe(true);
    expect(videoQueueBusy(1000, 0)).toBe(true);
  });
});
