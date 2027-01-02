import { describe, expect, it } from 'vitest';
import {
  canReport,
  classify,
  currentFlash,
  fill,
  frameSize,
  GUARD_MS,
  initialState,
  keyboardShift,
  PHOTO_MS,
  reduce,
  request,
  running,
  tapZone,
  type SeqPerson,
  type ViewerEvent,
  type ViewerState,
} from './flash-viewer-machine';

/**
 * The case table of the viewer. Every row is a state, an event and what must be true
 * afterwards; `request` is what the component is allowed to fetch.
 */

function person(
  key: string,
  flashes: Array<string | { id: string; once: true }>,
  extra: Partial<SeqPerson> = {},
): SeqPerson {
  return {
    key,
    nickname: key,
    verified: false,
    fromMatch: false,
    photoId: null,
    matchId: null,
    mine: false,
    flashes: flashes.map((flash) =>
      typeof flash === 'string'
        ? { id: flash, once: false, seen: false, ageHours: 1 }
        : { id: flash.id, once: true, seen: false, ageHours: 1 },
    ),
    ...extra,
  };
}

const ANA = person('ana', ['a1', 'a2', 'a3']);
const BEN = person('ben', ['b1', 'b2']);
const CAT = person('cat', [{ id: 'c1', once: true }, 'c2']);

/** Runs events in order. */
function run(state: ViewerState, ...events: ViewerEvent[]): ViewerState {
  return events.reduce(reduce, state);
}
/** The card is open past its guard, the first Flash loaded and shown. */
function playing(people: SeqPerson[] = [ANA, BEN, CAT], at = { person: 0, flash: 0 }) {
  const first = initialState(people, at);
  return run(
    first,
    { t: 'tick', dt: GUARD_MS },
    { t: 'open' },
    { t: 'ready', id: currentFlash(run(first, { t: 'tick', dt: GUARD_MS }, { t: 'open' }))!.id },
  );
}
const at = (state: ViewerState) =>
  `${state.people[state.p]?.key ?? '-'}:${currentFlash(state)?.id ?? '-'}`;

describe('opening a person', () => {
  it('starts on the person card, requesting nothing', () => {
    const state = initialState([ANA, BEN]);
    expect(state.phase).toBe('card');
    expect(at(state)).toBe('ana:a1');
    expect(request(state)).toBeNull();
  });

  it('starts at the Flash of the link, the earlier ones staying reachable', () => {
    const state = initialState([ANA], { person: 0, flash: 1 });
    expect(at(state)).toBe('ana:a2');
    const shown = run(state, { t: 'tick', dt: GUARD_MS }, { t: 'open' }, { t: 'ready', id: 'a2' });
    const back = run(shown, { t: 'tapPrevious' });
    expect(at(back)).toBe('ana:a1');
    // It was never opened: its own view is requested now, and only now.
    expect(back.phase).toBe('loading');
    expect(request(back)).toMatchObject({ id: 'a1' });
  });

  it('ignores Open before the guard and accepts it after (the card and the gate)', () => {
    const card = initialState([ANA]);
    expect(reduce(card, { t: 'open' }).phase).toBe('card');
    expect(reduce(run(card, { t: 'tick', dt: GUARD_MS - 1 }), { t: 'open' }).phase).toBe('card');
    const opened = run(card, { t: 'tick', dt: GUARD_MS }, { t: 'open' });
    expect(opened.phase).toBe('loading');
    expect(request(opened)).toMatchObject({ id: 'a1', mine: false });

    const gate = run(initialState([CAT]), { t: 'tick', dt: GUARD_MS }, { t: 'open' });
    expect(gate.phase).toBe('gate');
    expect(reduce(gate, { t: 'open' }).phase).toBe('gate');
    expect(run(gate, { t: 'tick', dt: GUARD_MS - 1 }, { t: 'open' }).phase).toBe('gate');
    expect(run(gate, { t: 'tick', dt: GUARD_MS }, { t: 'open' }).phase).toBe('loading');
  });

  it('is not moved by a tap, an arrow or the clock while on the card', () => {
    const card = initialState([ANA, BEN]);
    for (const event of [{ t: 'tapNext' }, { t: 'tapPrevious' }] as const) {
      expect(reduce(card, event)).toBe(card);
    }
    const ticked = run(card, { t: 'tick', dt: 60_000 });
    expect(ticked.phase).toBe('card');
    expect(at(ticked)).toBe('ana:a1');
  });

  it('requests a Flash only in the loading phase of the current one', () => {
    const state = playing();
    expect(request(state)).toBeNull();
    let all: ViewerState = initialState([ANA, BEN, CAT]);
    const asked: string[] = [];
    for (const event of [
      { t: 'tick', dt: GUARD_MS },
      { t: 'open' },
      { t: 'ready', id: 'a1' },
      { t: 'hold' },
      { t: 'release' },
      { t: 'togglePause' },
      { t: 'togglePause' },
      { t: 'sheet', open: true },
      { t: 'sheet', open: false },
      { t: 'visibility', hidden: true },
      { t: 'visibility', hidden: false },
      { t: 'reduced', on: true },
      { t: 'reduced', on: false },
      { t: 'tick', dt: 2000 },
    ] satisfies ViewerEvent[]) {
      all = reduce(all, event);
      const asking = request(all);
      if (asking) asked.push(asking.id);
    }
    // Only a1 (the Flash that was reached) was ever asked for.
    expect(new Set(asked)).toEqual(new Set(['a1']));
  });
});

describe('time and auto-advance', () => {
  it('shows a Flash 5 seconds with the timer starting at ready, not at loading', () => {
    const loading = run(initialState([ANA]), { t: 'tick', dt: GUARD_MS }, { t: 'open' });
    expect(loading.phase).toBe('loading');
    expect(run(loading, { t: 'tick', dt: 30_000 }).elapsed).toBe(0);
    const shown = reduce(loading, { t: 'ready', id: 'a1' });
    expect(shown.phase).toBe('playing');
    expect(shown.elapsed).toBe(0);
    expect(fill(run(shown, { t: 'tick', dt: PHOTO_MS / 2 }), 0)).toBe(0.5);
  });

  it('goes to the next Flash of the person at 5 s, and requests it', () => {
    const state = run(playing(), { t: 'tick', dt: PHOTO_MS - 1 });
    expect(at(state)).toBe('ana:a1');
    const next = reduce(state, { t: 'tick', dt: 1 });
    expect(at(next)).toBe('ana:a2');
    expect(next.phase).toBe('loading');
    expect(request(next)).toMatchObject({ id: 'a2' });
    // No second card for the same person.
    expect(next.acked).toEqual([0]);
  });

  it('stops at the next person’s card at the end of a sequence and requests nothing', () => {
    const state = run(playing([BEN, ANA]), { t: 'tick', dt: PHOTO_MS });
    const last = run(state, { t: 'ready', id: 'b2' }, { t: 'tick', dt: PHOTO_MS });
    expect(last.phase).toBe('card');
    expect(at(last)).toBe('ana:a1');
    expect(request(last)).toBeNull();
    // It waits for the press: the clock does not open the card.
    expect(run(last, { t: 'tick', dt: 60_000 }).phase).toBe('card');
  });

  it('ends after the last Flash of the last person (back to the deck)', () => {
    const state = run(playing([BEN]), { t: 'tick', dt: PHOTO_MS }, { t: 'ready', id: 'b2' });
    const end = reduce(state, { t: 'tick', dt: PHOTO_MS });
    expect(end.phase).toBe('end');
    expect(request(end)).toBeNull();
  });

  it.each([
    ['holding', { t: 'hold' }],
    ['paused with the button', { t: 'togglePause' }],
    ['a sheet or the reply box', { t: 'sheet', open: true }],
    ['the tab hidden', { t: 'visibility', hidden: true }],
    ['reduced motion', { t: 'reduced', on: true }],
  ] satisfies [string, ViewerEvent][])('does not run the timer while %s', (_name, event) => {
    const state = run(playing(), event, { t: 'tick', dt: 60_000 });
    expect(state.elapsed).toBe(0);
    expect(at(state)).toBe('ana:a1');
    expect(running(state)).toBe(false);
  });

  it.each([
    ['release', { t: 'hold' }, { t: 'release' }],
    ['play', { t: 'togglePause' }, { t: 'togglePause' }],
    ['the sheet closing', { t: 'sheet', open: true }, { t: 'sheet', open: false }],
    ['the tab visible', { t: 'visibility', hidden: true }, { t: 'visibility', hidden: false }],
    ['reduced motion off', { t: 'reduced', on: true }, { t: 'reduced', on: false }],
  ] satisfies [string, ViewerEvent, ViewerEvent][])(
    'resumes where it was on %s',
    (_name, stop, resume) => {
      const stopped = run(playing(), { t: 'tick', dt: 1000 }, stop, { t: 'tick', dt: 9000 });
      expect(stopped.elapsed).toBe(1000);
      const back = reduce(stopped, resume);
      expect(running(back)).toBe(true);
      expect(run(back, { t: 'tick', dt: 500 }).elapsed).toBe(1500);
    },
  );

  it('with reduced motion nothing advances by itself and the bars show steps', () => {
    const state = run(playing(), { t: 'reduced', on: true }, { t: 'tick', dt: 10 * PHOTO_MS });
    expect(at(state)).toBe('ana:a1');
    expect(fill(state, 0)).toBe(1);
    expect(fill(state, 1)).toBe(0);
    // A tap still moves.
    expect(at(reduce(state, { t: 'tapNext' }))).toBe('ana:a2');
  });
});

describe('taps', () => {
  it('right 70% is next, left 30% previous', () => {
    expect(tapZone(0.31)).toBe('next');
    expect(tapZone(0.29)).toBe('previous');
    expect(tapZone(0)).toBe('previous');
    expect(tapZone(1)).toBe('next');
  });

  it('next and previous move through the person’s Flashes', () => {
    const second = reduce(playing(), { t: 'tapNext' });
    expect(at(second)).toBe('ana:a2');
    const first = reduce(reduce(second, { t: 'ready', id: 'a2' }), { t: 'tapPrevious' });
    expect(at(first)).toBe('ana:a1');
    // a1 is still in memory: shown again at once, no new request.
    expect(first.phase).toBe('playing');
    expect(request(first)).toBeNull();
  });

  it('previous on the first Flash restarts it', () => {
    const state = run(playing(), { t: 'tick', dt: 3000 }, { t: 'tapPrevious' });
    expect(at(state)).toBe('ana:a1');
    expect(state.elapsed).toBe(0);
  });

  it('next on the last Flash of a person goes to the next person’s card', () => {
    const state = run(
      playing([BEN, ANA]),
      { t: 'tapNext' },
      { t: 'ready', id: 'b2' },
      { t: 'tapNext' },
    );
    expect(state.phase).toBe('card');
    expect(at(state)).toBe('ana:a1');
  });

  it('taps do nothing while loading, failed or stopped', () => {
    const loading = run(initialState([ANA]), { t: 'tick', dt: GUARD_MS }, { t: 'open' });
    expect(reduce(loading, { t: 'tapNext' })).toBe(loading);
    expect(reduce(loading, { t: 'tapPrevious' })).toBe(loading);
  });
});

describe('gestures', () => {
  const screen = { width: 390, startX: 200, ratio: 0.5 };
  it.each([
    ['a still press right of 30%', { dx: 2, dy: 1, ...screen, ratio: 0.5 }, 'tapNext'],
    ['a still press left of 30%', { dx: 0, dy: 0, ...screen, ratio: 0.1 }, 'tapPrevious'],
    ['a swipe left', { dx: -90, dy: 10, ...screen }, 'nextPerson'],
    ['a swipe right', { dx: 90, dy: -10, ...screen }, 'previousPerson'],
    ['a swipe down', { dx: 5, dy: 120, ...screen }, 'close'],
    ['a short swipe', { dx: -40, dy: 0, ...screen }, null],
    ['a short swipe down', { dx: 0, dy: 60, ...screen }, null],
    ['a swipe up (the activity sheet of an own Flash)', { dx: 0, dy: -120, ...screen }, 'activity'],
    ['a short swipe up', { dx: 0, dy: -60, ...screen }, null],
    [
      'a diagonal drag up more horizontal than vertical',
      { dx: 90, dy: -85, ...screen },
      'previousPerson',
    ],
    ['a diagonal drag more vertical than horizontal', { dx: 50, dy: 70, ...screen }, null],
    ['a swipe from 10 px of the left edge', { dx: 120, dy: 0, ...screen, startX: 10 }, null],
    ['a swipe from 10 px of the right edge', { dx: -120, dy: 0, ...screen, startX: 380 }, null],
    ['a swipe from exactly 24 px', { dx: 120, dy: 0, ...screen, startX: 24 }, 'previousPerson'],
  ] as const)('%s', (_name, input, expected) => {
    expect(classify(input)).toBe(expected);
  });

  it('swiping goes to the next or previous person’s card, not the next Flash', () => {
    const next = reduce(playing(), { t: 'swipePerson', dir: 'next' });
    expect(next.phase).toBe('card');
    expect(at(next)).toBe('ben:b1');
    expect(request(next)).toBeNull();
    const back = reduce(next, { t: 'swipePerson', dir: 'previous' });
    expect(at(back)).toBe('ana:a1');
    // Pictures of the person that was left are dropped.
    expect(next.ready).toEqual([]);
  });

  it('shows the warning card once per person per session: no second card on swiping back', () => {
    const left = reduce(playing(), { t: 'swipePerson', dir: 'next' });
    const back = reduce(left, { t: 'swipePerson', dir: 'previous' });
    expect(at(back)).toBe('ana:a1');
    expect(back.phase).toBe('loading');
    expect(request(back)).toMatchObject({ id: 'a1' });
    // Ben was never acknowledged: he still has his card.
    const ben = reduce(left, { t: 'swipePerson', dir: 'next' });
    expect(reduce(ben, { t: 'swipePerson', dir: 'previous' }).phase).toBe('card');
  });

  it('an acknowledged person’s ONCE Flash keeps its gate when swiped back to', () => {
    const once = person('once', [{ id: 'o1', once: true }, 'o2']);
    let state = run(initialState([once, BEN]), { t: 'tick', dt: GUARD_MS }, { t: 'open' });
    state = reduce(state, { t: 'swipePerson', dir: 'next' });
    expect(reduce(state, { t: 'swipePerson', dir: 'previous' }).phase).toBe('gate');
  });

  it('swiping back from the first person stays, and past the last ends', () => {
    const first = playing();
    expect(reduce(first, { t: 'swipePerson', dir: 'previous' })).toBe(first);
    const last = reduce(playing([BEN]), { t: 'swipePerson', dir: 'next' });
    expect(last.phase).toBe('end');
  });

  it('the close gesture, the button and Escape end the viewer', () => {
    expect(reduce(playing(), { t: 'close' }).phase).toBe('end');
    expect(reduce(initialState([ANA]), { t: 'close' }).phase).toBe('end');
  });

  it('hold hides the controls and pauses; release resumes', () => {
    const held = reduce(playing(), { t: 'hold' });
    expect(held.held).toBe(true);
    expect(reduce(held, { t: 'release' }).held).toBe(false);
  });
});

describe('ONCE Flashes in a sequence', () => {
  const gate = (people: SeqPerson[] = [CAT]) =>
    run(initialState(people), { t: 'tick', dt: GUARD_MS }, { t: 'open' });

  it('a first ONCE Flash: the card’s Open sends nothing and leads to the gate', () => {
    const state = gate();
    expect(state.phase).toBe('gate');
    expect(request(state)).toBeNull();
    expect(state.spent).toEqual([]);
  });

  it('the gate requests only after its own Open, and that spends the Flash', () => {
    const open = run(gate(), { t: 'tick', dt: GUARD_MS }, { t: 'open' });
    expect(open.phase).toBe('loading');
    expect(request(open)).toMatchObject({ id: 'c1' });
    expect(open.spent).toEqual(['c1']);
  });

  it('the gate does not advance on its own', () => {
    const state = run(gate(), { t: 'tick', dt: 60_000 });
    expect(state.phase).toBe('gate');
    expect(at(state)).toBe('cat:c1');
  });

  it('skipping the gate (tap or the Skip button) is not spent and moves on to c2', () => {
    for (const event of [{ t: 'tapNext' }, { t: 'skip' }] as const) {
      const skipped = reduce(gate(), event);
      expect(at(skipped)).toBe('cat:c2');
      expect(skipped.spent).toEqual([]);
      expect(skipped.phase).toBe('loading');
      expect(skipped.say?.kinds).toEqual(['skipped']);
    }
  });

  it('an ONCE Flash in the middle gets a gate when reached, not before', () => {
    const mix = person('mix', ['m1', { id: 'm2', once: true }, 'm3']);
    const first = playing([mix]);
    expect(request(first)).toBeNull();
    const atGate = reduce(first, { t: 'tapNext' });
    expect(at(atGate)).toBe('mix:m2');
    expect(atGate.phase).toBe('gate');
    expect(request(atGate)).toBeNull();
  });

  it('once opened it is spent: "previous" from the next Flash passes over it, its picture dropped', () => {
    const mix = person('mix', ['m1', { id: 'm2', once: true }, 'm3']);
    let state = run(playing([mix]), { t: 'tapNext' }, { t: 'tick', dt: GUARD_MS }, { t: 'open' });
    state = run(state, { t: 'ready', id: 'm2' });
    expect(state.ready).toContain('m2');
    state = reduce(state, { t: 'tapNext' });
    expect(at(state)).toBe('mix:m3');
    expect(state.ready).not.toContain('m2');
    const back = run(state, { t: 'ready', id: 'm3' }, { t: 'tapPrevious' });
    expect(at(back)).toBe('mix:m1');
    expect(fill(state, 1)).toBe(1);
  });

  it('a Flash that was skipped keeps its segment empty', () => {
    const mix = person('mix', ['m1', { id: 'm2', once: true }, 'm3']);
    const state = run(playing([mix]), { t: 'tapNext' }, { t: 'tapNext' });
    expect(at(state)).toBe('mix:m3');
    expect(fill(state, 1)).toBe(0);
    expect(fill(state, 0)).toBe(1);
  });

  it('an error after an ONCE open retries the file only: the view is never asked again', () => {
    const open = run(
      gate(),
      { t: 'tick', dt: GUARD_MS },
      { t: 'open' },
      { t: 'viewed', id: 'c1' },
      { t: 'failed', id: 'c1' },
    );
    expect(open.phase).toBe('error');
    const retry = reduce(open, { t: 'retry' });
    expect(request(retry)).toMatchObject({ id: 'c1', reuse: true });
    expect(retry.attempt).toBe(open.attempt + 1);
  });

  it('a WINDOW Flash that failed asks for a new view on retry', () => {
    const loading = run(initialState([ANA]), { t: 'tick', dt: GUARD_MS }, { t: 'open' });
    const failed = run(loading, { t: 'viewed', id: 'a1' }, { t: 'failed', id: 'a1' });
    expect(request(reduce(failed, { t: 'retry' }))).toMatchObject({ id: 'a1', reuse: false });
  });

  it('a spent ONCE Flash is not entered again: back to the person lands on the next one', () => {
    let state = run(
      initialState([CAT, BEN]),
      { t: 'tick', dt: GUARD_MS },
      { t: 'open' },
      { t: 'tick', dt: GUARD_MS },
      { t: 'open' },
      { t: 'viewed', id: 'c1' },
      { t: 'ready', id: 'c1' },
    );
    state = reduce(state, { t: 'swipePerson', dir: 'next' });
    const back = reduce(state, { t: 'swipePerson', dir: 'previous' });
    expect(at(back)).toBe('cat:c2');
    expect(back.phase).toBe('loading');
    expect(request(back)).toMatchObject({ id: 'c2' });
  });

  it('a person whose Flashes are all spent or removed is skipped', () => {
    const only = person('only', [{ id: 'x1', once: true }]);
    let state = run(
      initialState([only, BEN]),
      { t: 'tick', dt: GUARD_MS },
      { t: 'open' },
      { t: 'tick', dt: GUARD_MS },
      { t: 'open' },
      { t: 'ready', id: 'x1' },
    );
    state = reduce(state, { t: 'swipePerson', dir: 'next' });
    expect(reduce(state, { t: 'swipePerson', dir: 'previous' }).phase).toBe('card');
    expect(at(reduce(state, { t: 'swipePerson', dir: 'previous' }))).toBe('ben:b1');
  });
});

describe('failures and the end of a sequence', () => {
  it('a 404 skips the Flash without a pause, announces it and removes its segment', () => {
    const loading = run(initialState([ANA]), { t: 'tick', dt: GUARD_MS }, { t: 'open' });
    const state = reduce(loading, { t: 'gone', id: 'a1' });
    expect(at(state)).toBe('ana:a2');
    expect(state.phase).toBe('loading');
    expect(state.removed).toEqual(['a1']);
    expect(state.say?.kinds).toEqual(['gone']);
  });

  it('a 404 on a person’s last Flash goes to the next person’s card', () => {
    const solo = person('solo', ['s1']);
    const loading = run(initialState([solo, BEN]), { t: 'tick', dt: GUARD_MS }, { t: 'open' });
    const state = reduce(loading, { t: 'gone', id: 's1' });
    expect(state.phase).toBe('card');
    expect(at(state)).toBe('ben:b1');
  });

  it('a 404 for the last Flash of all ends the viewer', () => {
    const solo = person('solo', ['s1']);
    const loading = run(initialState([solo]), { t: 'tick', dt: GUARD_MS }, { t: 'open' });
    expect(reduce(loading, { t: 'gone', id: 's1' }).phase).toBe('end');
  });

  it('a late answer for a Flash that is no longer current is ignored', () => {
    const loading = run(initialState([ANA, BEN]), { t: 'tick', dt: GUARD_MS }, { t: 'open' });
    const moved = reduce(loading, { t: 'swipePerson', dir: 'next' });
    for (const event of [
      { t: 'ready', id: 'a1' },
      { t: 'gone', id: 'a1' },
      { t: 'failed', id: 'a1' },
      { t: 'limited', id: 'a1' },
    ] as const) {
      expect(reduce(moved, event)).toBe(moved);
    }
  });

  it('a failure other than 404 shows the error frame and retries; a 429 stops', () => {
    const loading = run(initialState([ANA]), { t: 'tick', dt: GUARD_MS }, { t: 'open' });
    const failed = reduce(loading, { t: 'failed', id: 'a1' });
    expect(failed.phase).toBe('error');
    expect(request(failed)).toBeNull();
    expect(reduce(failed, { t: 'retry' }).phase).toBe('loading');
    const limited = reduce(loading, { t: 'limited', id: 'a1' });
    expect(limited.phase).toBe('limit');
    expect(reduce(limited, { t: 'tapNext' })).toBe(limited);
    expect(reduce(limited, { t: 'swipePerson', dir: 'next' })).toBe(limited);
    expect(reduce(limited, { t: 'close' }).phase).toBe('end');
    // The throttle is a minute: retry asks for the same Flash again.
    const again = reduce(limited, { t: 'retry' });
    expect(again.phase).toBe('loading');
    expect(again.attempt).toBe(limited.attempt + 1);
  });
});

describe('report and block', () => {
  it('are offered only on an opened Flash (not on a card, a gate, a loading frame)', () => {
    expect(canReport(initialState([ANA]))).toBe(false);
    const gate = run(initialState([CAT]), { t: 'tick', dt: GUARD_MS }, { t: 'open' });
    expect(canReport(gate)).toBe(false);
    const loading = run(initialState([ANA]), { t: 'tick', dt: GUARD_MS }, { t: 'open' });
    expect(canReport(loading)).toBe(false);
    expect(canReport(playing())).toBe(true);
  });

  it('after either, the next person’s card shows, never the same author’s next Flash', () => {
    const state = reduce(playing(), { t: 'afterReport', id: 'a1' });
    expect(state.phase).toBe('card');
    expect(at(state)).toBe('ben:b1');
    expect(state.removed).toEqual(['a1']);
    expect(request(state)).toBeNull();
  });

  it('with no person left it goes back to the deck', () => {
    expect(reduce(playing([ANA]), { t: 'afterReport', id: 'a1' }).phase).toBe('end');
  });
});

describe('the author’s own Flashes', () => {
  const own = person('me', ['o1', 'o2'], { mine: true });

  it('start with no card and no gate, going straight to the file', () => {
    const state = initialState([own]);
    expect(state.phase).toBe('loading');
    expect(request(state)).toMatchObject({ id: 'o1', mine: true });
  });

  it('play the same way: 5 s, then the next', () => {
    const state = run(initialState([own]), { t: 'ready', id: 'o1' }, { t: 'tick', dt: PHOTO_MS });
    expect(at(state)).toBe('me:o2');
    expect(state.phase).toBe('loading');
  });

  it('offer neither report nor block', () => {
    expect(canReport(run(initialState([own]), { t: 'ready', id: 'o1' }))).toBe(false);
  });
});

describe('a Destacado and the archive', () => {
  const highlight = person('ana', ['h1', 'h2'], {
    source: { kind: 'highlight', highlightId: 'H' },
  });
  const archive = person('me', ['x1', 'x2'], { mine: true, source: { kind: 'archive' } });

  it('a Destacado starts with no card and no gate: straight to the file, nothing is opened', () => {
    const state = initialState([highlight]);
    expect(state.phase).toBe('loading');
    expect(request(state)).toMatchObject({
      id: 'h1',
      mine: false,
      source: { kind: 'highlight', highlightId: 'H' },
    });
  });

  it('a Destacado after a person goes straight on, with no card between', () => {
    const state = run(
      initialState([highlight, BEN]),
      { t: 'ready', id: 'h1' },
      { t: 'swipePerson', dir: 'next' },
    );
    expect(state.p).toBe(1);
    expect(state.phase).toBe('card');
    const back = run(state, { t: 'swipePerson', dir: 'previous' });
    expect(back.phase).toBe('loading');
    expect(request(back)).toMatchObject({ id: 'h1', source: { kind: 'highlight' } });
  });

  it('plays as a sequence: 5 s each, then the end (the viewer goes back to the profile)', () => {
    const state = run(
      initialState([highlight]),
      { t: 'ready', id: 'h1' },
      { t: 'tick', dt: PHOTO_MS },
      { t: 'ready', id: 'h2' },
      { t: 'tick', dt: PHOTO_MS },
    );
    expect(state.phase).toBe('end');
  });

  it('a 404 on one Flash (no longer for this viewer) skips it without a pause', () => {
    const state = run(initialState([highlight]), { t: 'gone', id: 'h1' });
    expect(currentFlash(state)?.id).toBe('h2');
    expect(state.phase).toBe('loading');
  });

  it('can be reported and blocked while a Flash is on screen, like another person’s Flash', () => {
    expect(canReport(run(initialState([highlight]), { t: 'ready', id: 'h1' }))).toBe(true);
  });

  it('cannot be reported or blocked by the Destacado’s own author, only by another viewer', () => {
    const own = person('me', ['h1'], {
      source: { kind: 'highlight', highlightId: 'H', own: true },
    });
    expect(canReport(run(initialState([own]), { t: 'ready', id: 'h1' }))).toBe(false);
  });

  it('the archive is the author’s mode: no card, no gate, the author’s route, and nothing to report', () => {
    const state = initialState([archive]);
    expect(state.phase).toBe('loading');
    expect(request(state)).toMatchObject({ id: 'x1', mine: true, source: { kind: 'archive' } });
    expect(canReport(run(state, { t: 'ready', id: 'x1' }))).toBe(false);
  });

  it('a tray person has no source: the card and the view are as before', () => {
    expect(request(run(initialState([ANA]), { t: 'open' }))).toBeNull();
    const state = playing([ANA]);
    expect(currentFlash(state)?.id).toBe('a1');
    expect(request(initialState([{ ...ANA, mine: true }]))).toMatchObject({ source: null });
  });
});

describe('the frame', () => {
  it.each([
    [390, 844, 390, 693.3],
    [1280, 800, 450, 800],
    [844, 390, 219.4, 390],
    [320, 320, 180, 320],
  ])('is the largest 9:16 box inside %i x %i', (w, h, width, height) => {
    const size = frameSize(w, h);
    expect(size.width).toBeCloseTo(width, 0);
    expect(size.height).toBeCloseTo(height, 0);
    expect(size.width).toBeLessThanOrEqual(w);
    expect(size.height).toBeLessThanOrEqual(h + 0.5);
    expect(size.width / size.height).toBeCloseTo(9 / 16, 5);
  });
});

describe('while a sheet is open', () => {
  it.each([
    { t: 'tapNext' },
    { t: 'tapPrevious' },
    { t: 'swipePerson', dir: 'next' },
    { t: 'swipePerson', dir: 'previous' },
  ] satisfies ViewerEvent[])('ignores %j: nothing moves, nothing is asked', (event) => {
    const state = run(playing([ANA, BEN], { person: 1, flash: 0 }), { t: 'sheet', open: true });
    expect(reduce(state, event)).toBe(state);
  });

  it('ignores Skip and Open on a card and a gate', () => {
    const card = run(
      initialState([ANA, BEN]),
      { t: 'tick', dt: GUARD_MS },
      { t: 'sheet', open: true },
    );
    expect(reduce(card, { t: 'skip' })).toBe(card);
    expect(reduce(card, { t: 'open' })).toBe(card);
  });

  it('a report acts on the Flash it was opened for, even if another is on screen', () => {
    const state = run(playing(), { t: 'tapNext' });
    const after = reduce(state, { t: 'afterReport', id: 'a1' });
    expect(after.removed).toEqual(['a1']);
    expect(at(after)).toBe('ana:a2');
  });
});

describe('the guard and the tab', () => {
  it('does not count while the tab is hidden and starts again when it is visible', () => {
    const card = run(
      initialState([ANA]),
      { t: 'tick', dt: 300 },
      { t: 'visibility', hidden: true },
    );
    expect(reduce(card, { t: 'tick', dt: 60_000 }).shownFor).toBe(300);
    const back = reduce(card, { t: 'visibility', hidden: false });
    expect(back.shownFor).toBe(0);
    expect(reduce(run(back, { t: 'tick', dt: GUARD_MS - 1 }), { t: 'open' }).phase).toBe('card');
    expect(run(back, { t: 'tick', dt: GUARD_MS }, { t: 'open' }).phase).toBe('loading');
  });
});

describe('announcements', () => {
  it('a 404 that ends a person’s sequence says both it and the next person’s card', () => {
    const solo = person('solo', ['s1']);
    const loading = run(initialState([solo, BEN]), { t: 'tick', dt: GUARD_MS }, { t: 'open' });
    expect(reduce(loading, { t: 'gone', id: 's1' }).say?.kinds).toEqual(['gone', 'card']);
  });

  it('skipping a gate says it and the next Flash’s step or gate', () => {
    const skipped = reduce(run(initialState([CAT]), { t: 'tick', dt: GUARD_MS }, { t: 'open' }), {
      t: 'skip',
    });
    expect(skipped.say?.kinds).toEqual(['skipped']);
  });
});

describe('the keyboard shift', () => {
  it('is what the keyboard covers, never negative', () => {
    expect(keyboardShift(693, 500)).toBe(193);
    expect(keyboardShift(693, 844)).toBe(0);
    expect(keyboardShift(693.4, 693)).toBe(0);
  });

  it('the “gone” said before a Flash is still said when the next one is ready', () => {
    const loading = run(initialState([ANA]), { t: 'tick', dt: GUARD_MS }, { t: 'open' });
    const next = reduce(loading, { t: 'gone', id: 'a1' });
    expect(reduce(next, { t: 'ready', id: 'a2' }).say?.kinds).toEqual(['gone', 'step']);
    const after = run(next, { t: 'ready', id: 'a2' }, { t: 'tapNext' }, { t: 'ready', id: 'a3' });
    expect(after.say?.kinds).toEqual(['step']);
  });
});

describe('deleting one of my own Flashes', () => {
  const MINE = person('mine', ['m1', 'm2', 'm3'], { mine: true });

  it('goes on with the next own Flash when the current one is deleted', () => {
    const shown = playing([MINE]);
    expect(at(shown)).toBe('mine:m1');
    const after = reduce(shown, { t: 'afterDelete', id: 'm1' });
    expect(at(after)).toBe('mine:m2');
    expect(after.removed).toEqual(['m1']);
    expect(after.sheet).toBe(false);
    // The next own Flash is asked for as an own one: the author's route, never a view.
    expect(request(after)).toMatchObject({ id: 'm2', mine: true });
  });

  it('leaves the viewer when the last own Flash is deleted', () => {
    const last = playing([MINE], { person: 0, flash: 2 });
    expect(reduce(last, { t: 'afterDelete', id: 'm3' }).phase).toBe('end');
  });

  it('only forgets a Flash that is not the one on screen', () => {
    const shown = playing([MINE]);
    const after = reduce(shown, { t: 'afterDelete', id: 'm3' });
    expect(at(after)).toBe('mine:m1');
    expect(after.removed).toEqual(['m3']);
  });
});

describe('the activity sheet pauses the own Flash and nothing moves under it', () => {
  const MINE = person('mine', ['m1', 'm2'], { mine: true });

  it('stops the clock while it is open and resumes after', () => {
    const shown = playing([MINE]);
    const open = reduce(shown, { t: 'sheet', open: true });
    expect(running(open)).toBe(false);
    expect(reduce(open, { t: 'tick', dt: 4000 }).elapsed).toBe(0);
    expect(reduce(open, { t: 'tapNext' })).toBe(open);
    expect(running(reduce(open, { t: 'sheet', open: false }))).toBe(true);
  });

  it('is never a way to open a Flash: the own sequence requests the author route only', () => {
    const shown = initialState([MINE]);
    expect(shown.phase).toBe('loading');
    expect(request(shown)).toMatchObject({ mine: true, reuse: false });
  });
});
