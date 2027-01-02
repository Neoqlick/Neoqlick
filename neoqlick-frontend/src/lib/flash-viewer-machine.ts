/**
 * The Flash viewer as a state machine: which person and which Flash are on screen,
 * whether a card, a gate, a loading frame or the picture shows, and how far the 5 seconds have
 * run. It is pure: the component feeds it events (a tap, a tick of the clock, "the picture is
 * ready", "the server said 404") and does what `request(state)` asks, and nothing more. The one
 * rule it enforces for privacy is that a Flash is requested only when it becomes the current one
 * in the `loading` phase, never before.
 */

import type { FlashPlace } from './swipe-places';

/** A photo shows for 5 seconds. */
export const PHOTO_MS = 5000;
/** A tap on Open (or a key) sooner than this after the card or gate appeared is ignored. */
export const GUARD_MS = 500;
/** A press held from this long pauses and hides the controls. */
export const HOLD_MS = 200;
/** A swipe that starts closer than this to a screen edge is the browser's (back), not ours. */
export const EDGE_PX = 24;
/** A horizontal swipe is at least this far, a swipe down at least `CLOSE_PX`. */
export const SWIPE_PX = 60;
export const CLOSE_PX = 80;
/** A press that moved more than this is a swipe or a drag, never a tap. */
export const TAP_SLOP_PX = 10;
/** The left part of the frame that means "previous"; the rest means "next". */
export const PREVIOUS_ZONE = 0.3;

/**
 * One Flash of a person in the sequence. `ageHours` is whole hours; null when not known. A
 * Destacado's or an archived Flash has `ageDays` instead (whole days since publishing).
 */
export type SeqFlash = {
  id: string;
  once: boolean;
  seen: boolean;
  ageHours: number | null;
  ageDays?: number | null;
  /** The Flash's reference, when the sequence knows it up front (a Destacado's items). */
  ref?: string;
  /**
   * The Location sticker, when the sequence knows it up front (the author's own look, a Destacado's
   * items and the archive); a tray Flash's comes with its view.
   */
  place?: FlashPlace | null;
};

/**
 * Where a sequence that is not the tray comes from: the Flashes of a **Destacado**
 * (watched by anybody who may see them: no card, no view, no list, no reaction) or the author's own
 * **archive** (the author's mode: the Highlight button, no activity sheet).
 */
export type SeqSource =
  | {
      kind: 'highlight';
      highlightId: string;
      /** The viewer is the Destacado's author: nothing to report or block. */ own?: boolean;
    }
  | { kind: 'archive' };

/** One person of the tray (or the author's own Flashes), their Flashes oldest first. */
export type SeqPerson = {
  key: string;
  nickname: string | null;
  verified: boolean;
  fromMatch: boolean;
  photoId: string | null;
  /** The conversation of a match: the only person a reply goes to. */
  matchId: string | null;
  /** The viewer's own Flashes: no card, no gate, the author route, no view. */
  mine: boolean;
  /** Set for a Destacado's or the archive's sequence; the tray's people have none. */
  source?: SeqSource;
  flashes: SeqFlash[];
};

/** A Destacado is watched with no card: nothing is listed, so there is no warning to give. */
export function hasNoCard(person: SeqPerson): boolean {
  return person.mine || person.source?.kind === 'highlight';
}

export type Phase =
  /** The person's warning card: only Open (or Skip) moves on. */
  | 'card'
  /** An ONCE Flash's own gate: nothing is requested until Open. */
  | 'gate'
  /** The Flash is current and its file is being asked for; no timer. */
  | 'loading'
  /** The picture is ready and on screen; the timer runs when nothing holds it. */
  | 'playing'
  /** The file or the view failed (not a 404, not a 429): a retry. */
  | 'error'
  /** The throttle of a minute (a 429): the sequence stops until a retry. */
  | 'limit'
  /** Nothing left: the viewer goes back to the deck. */
  | 'end';

/** What the live region says; `n` makes the same sentence announce again. */
export type SayKind = 'step' | 'gone' | 'skipped' | 'card' | 'gate';
/** Several kinds join in one announcement (a 404 and the next person's card are both said). */
export type Say = { n: number; kinds: SayKind[] };

export type ViewerState = {
  people: SeqPerson[];
  /** The current person and Flash (indices into `people` and its `flashes`). */
  p: number;
  f: number;
  phase: Phase;
  /** Milliseconds the picture has been shown. */
  elapsed: number;
  /** Milliseconds the card or gate has been shown (the tap guard). */
  shownFor: number;
  /** Counts each request of a Flash, so a retry is a new one. */
  attempt: number;
  held: boolean;
  paused: boolean;
  /** A sheet, a menu or the reply box is in use. */
  sheet: boolean;
  hidden: boolean;
  reduced: boolean;
  /** People whose card was opened in this visit (the Flashes after the first need no card). */
  acked: number[];
  /** Flashes that answered 404 or were reported: out of the sequence for good. */
  removed: string[];
  /** ONCE Flashes that were opened: spent, never replayed. */
  spent: string[];
  /** Flashes whose view was granted (a token was issued): an ONCE one is never viewed again. */
  viewed: string[];
  /** Flashes whose picture is in memory (the current person's only). */
  ready: string[];
  say: Say | null;
};

export type ViewerEvent =
  | { t: 'open' }
  | { t: 'skip' }
  | { t: 'viewed'; id: string }
  | { t: 'ready'; id: string }
  | { t: 'gone'; id: string }
  | { t: 'failed'; id: string }
  | { t: 'limited'; id: string }
  | { t: 'retry' }
  | { t: 'tick'; dt: number }
  | { t: 'tapNext' }
  | { t: 'tapPrevious' }
  | { t: 'hold' }
  | { t: 'release' }
  | { t: 'swipePerson'; dir: 'next' | 'previous' }
  | { t: 'close' }
  | { t: 'togglePause' }
  | { t: 'sheet'; open: boolean }
  | { t: 'visibility'; hidden: boolean }
  | { t: 'reduced'; on: boolean }
  /** A report or a block of Flash `id` went through: on to the next person's card. */
  | { t: 'afterReport'; id: string }
  /** One of my own Flashes was deleted: on to my next one, or out of the viewer. */
  | { t: 'afterDelete'; id: string };

/** The Flash that is current, or null when the sequence is over. */
export function currentFlash(state: ViewerState): SeqFlash | null {
  return state.people[state.p]?.flashes[state.f] ?? null;
}

export function currentPerson(state: ViewerState): SeqPerson | null {
  return state.people[state.p] ?? null;
}

/** The Flashes of a person that are still in the sequence (a 404 or a report removes one). */
export function liveFlashes(state: ViewerState, person: SeqPerson): SeqFlash[] {
  return person.flashes.filter((flash) => !state.removed.includes(flash.id));
}

/**
 * What must be fetched now: the current Flash while it is in the `loading` phase, else nothing.
 * This is the only door to the network, and it is shut for every other Flash.
 */
export function request(
  state: ViewerState,
): { id: string; attempt: number; mine: boolean; reuse: boolean; source: SeqSource | null } | null {
  if (state.phase !== 'loading') return null;
  const flash = currentFlash(state);
  const person = currentPerson(state);
  if (!flash || !person) return null;
  // An ONCE Flash whose view was granted is never viewed again: a retry asks only for its file,
  // with the token it has (the API answers 404 to a second view).
  const reuse = flash.once && state.viewed.includes(flash.id);
  return {
    id: flash.id,
    attempt: state.attempt,
    mine: person.mine,
    reuse,
    source: person.source ?? null,
  };
}

/** Whether the clock is allowed to run the picture's timer. */
export function running(state: ViewerState): boolean {
  return (
    state.phase === 'playing' &&
    !state.held &&
    !state.paused &&
    !state.sheet &&
    !state.hidden &&
    !state.reduced
  );
}

/** Whether a Report or Block may be offered: only while an opened Flash is on screen. */
export function canReport(state: ViewerState): boolean {
  const person = currentPerson(state);
  const own = person?.source?.kind === 'highlight' && person.source.own === true;
  return state.phase === 'playing' && Boolean(person) && !person?.mine && !own;
}

/**
 * How tight the segments at the top sit for this many Flashes of one person: a person has no
 * highest number of them, and on a 320 px screen 100 segments with 3 px gaps would not fit.
 */
export function barDensity(count: number): 'normal' | 'tight' | 'dense' | 'packed' {
  if (count > 100) return 'packed';
  if (count > 40) return 'dense';
  if (count > 20) return 'tight';
  return 'normal';
}

/** A progress bar's fill, 0 to 1, for the Flash at `index` of the current person. */
export function fill(state: ViewerState, index: number): number {
  const person = currentPerson(state);
  const flash = person?.flashes[index];
  if (!person || !flash || state.removed.includes(flash.id)) return 0;
  // A Flash that was never opened (an ONCE one skipped, one before the link's) stays empty.
  if (index < state.f)
    return state.spent.includes(flash.id) || state.ready.includes(flash.id) ? 1 : 0;
  if (index > state.f) return 0;
  if (state.phase !== 'playing') return 0;
  // With reduced motion the bars show the position in steps, not the time.
  return state.reduced ? 1 : Math.min(1, state.elapsed / PHOTO_MS);
}

function say(state: ViewerState, ...kinds: SayKind[]): Say {
  return { n: (state.say?.n ?? 0) + 1, kinds };
}

/** `moved` is where an event led; `kind` is said first, then whatever the move itself says. */
function saying(state: ViewerState, moved: ViewerState, kind: SayKind): ViewerState {
  const own = moved.say && moved.say !== state.say ? moved.say.kinds : [];
  return { ...moved, say: say(state, kind, ...own) };
}

/** Starts a person's sequence at Flash `f` (the first one in the sequence when omitted). */
function enterPerson(state: ViewerState, p: number, f?: number): ViewerState {
  for (let at = p; at < state.people.length; at += 1) {
    const person = state.people[at]!;
    // Removed Flashes and spent ONCE ones are not played again; a person with none left is skipped.
    const flashes = liveFlashes(state, person).filter((flash) => !state.spent.includes(flash.id));
    if (flashes.length === 0) continue;
    const wanted = at === p && f !== undefined ? person.flashes[f] : undefined;
    const first =
      wanted && flashes.includes(wanted)
        ? person.flashes.indexOf(wanted)
        : person.flashes.indexOf(flashes[0]!);
    const base: ViewerState = {
      ...state,
      p: at,
      f: first,
      elapsed: 0,
      shownFor: 0,
      held: false,
      paused: false,
      // The previous person's pictures are dropped.
      ready: [],
    };
    if (hasNoCard(person)) return enterFlash({ ...base, acked: [...state.acked, at] }, first);
    // A person already acknowledged in this viewer session gets no second card (an ONCE Flash still has its gate).
    if (state.acked.includes(at)) return enterFlash(base, first);
    return { ...base, phase: 'card', say: say(state, 'card') };
  }
  return { ...state, p: state.people.length, phase: 'end', held: false };
}

/** Shows Flash `f` of the current person, whose card (if any) is already opened. */
function enterFlash(state: ViewerState, f: number): ViewerState {
  const person = currentPerson(state)!;
  const flash = person.flashes[f]!;
  const base: ViewerState = { ...state, f, elapsed: 0, shownFor: 0, held: false };
  if (state.ready.includes(flash.id)) {
    return { ...base, phase: 'playing', say: say(state, 'step') };
  }
  if (flash.once && !person.mine) return { ...base, phase: 'gate', say: say(state, 'gate') };
  return { ...base, phase: 'loading', attempt: state.attempt + 1 };
}

/** Index of the nearest Flash of the current person before or after `f` that can be shown. */
function neighbour(state: ViewerState, direction: 1 | -1): number | null {
  const person = currentPerson(state);
  if (!person) return null;
  for (let at = state.f + direction; at >= 0 && at < person.flashes.length; at += direction) {
    const flash = person.flashes[at]!;
    if (state.removed.includes(flash.id) || state.spent.includes(flash.id)) continue;
    return at;
  }
  return null;
}

/** Leaves the current Flash: an ONCE one that was opened is dropped from memory for good. */
function leave(state: ViewerState): ViewerState {
  const flash = currentFlash(state);
  if (!flash || !flash.once || !state.spent.includes(flash.id)) return state;
  return { ...state, ready: state.ready.filter((id) => id !== flash.id) };
}

function next(state: ViewerState): ViewerState {
  const left = leave(state);
  const at = neighbour(left, 1);
  if (at !== null) return enterFlash(left, at);
  return enterPerson(left, left.p + 1);
}

function previous(state: ViewerState): ViewerState {
  const left = leave(state);
  const at = neighbour(left, -1);
  if (at !== null) return enterFlash(left, at);
  // On the first Flash, "previous" starts it again.
  if (state.phase === 'playing') return { ...state, elapsed: 0, say: say(state, 'step') };
  return state;
}

/** Marks the current Flash removed (404, report) and drops what was loaded for it. */
function remove(state: ViewerState, id: string): ViewerState {
  return {
    ...state,
    removed: state.removed.includes(id) ? state.removed : [...state.removed, id],
    ready: state.ready.filter((ready) => ready !== id),
  };
}

export function initialState(
  people: SeqPerson[],
  start: { person: number; flash: number } = { person: 0, flash: 0 },
  options: { reduced?: boolean } = {},
): ViewerState {
  const empty: ViewerState = {
    people,
    p: 0,
    f: 0,
    phase: 'end',
    elapsed: 0,
    shownFor: 0,
    attempt: 0,
    held: false,
    paused: false,
    sheet: false,
    hidden: false,
    reduced: options.reduced ?? false,
    acked: [],
    viewed: [],
    removed: [],
    spent: [],
    ready: [],
    say: null,
  };
  return enterPerson(empty, start.person, start.flash);
}

export function reduce(state: ViewerState, event: ViewerEvent): ViewerState {
  const flash = currentFlash(state);
  switch (event.t) {
    case 'open': {
      if (state.sheet) return state;
      if (state.phase === 'card') {
        // A tap that arrives before the warning could be read is ignored.
        if (state.shownFor < GUARD_MS || !flash) return state;
        const opened: ViewerState = { ...state, acked: [...state.acked, state.p] };
        // An ONCE first Flash: Open only leads to its own gate, and nothing is requested.
        return enterFlash(opened, state.f);
      }
      if (state.phase === 'gate') {
        if (state.shownFor < GUARD_MS || !flash) return state;
        return {
          ...state,
          phase: 'loading',
          attempt: state.attempt + 1,
          spent: [...state.spent, flash.id],
          shownFor: 0,
        };
      }
      return state;
    }
    case 'skip': {
      // Nothing moves while a sheet (the menu, a report, the reply box) is in use.
      if (state.sheet) return state;
      if (state.phase === 'card') return enterPerson(state, state.p + 1);
      // An ONCE Flash that was skipped is not spent, not listed.
      if (state.phase === 'gate') return saying(state, next(state), 'skipped');
      return state;
    }
    case 'viewed':
      if (flash?.id !== event.id || state.viewed.includes(event.id)) return state;
      return { ...state, viewed: [...state.viewed, event.id] };
    case 'ready': {
      if (state.phase !== 'loading' || flash?.id !== event.id) return state;
      return {
        ...state,
        phase: 'playing',
        elapsed: 0,
        ready: state.ready.includes(event.id) ? state.ready : [...state.ready, event.id],
        // A 404 or a skip said just before is still said, then the step of the Flash that came.
        say: say(
          state,
          ...(state.say && !state.say.kinds.includes('step')
            ? state.say.kinds.filter((kind) => kind === 'gone' || kind === 'skipped')
            : []),
          'step',
        ),
      };
    }
    case 'gone': {
      if (flash?.id !== event.id) return state;
      const without = remove(state, event.id);
      // Without a pause: on to the next Flash of the person, else the next person's card.
      const at = neighbour(without, 1);
      const moved = at !== null ? enterFlash(without, at) : enterPerson(without, without.p + 1);
      return saying(state, moved, 'gone');
    }
    case 'failed':
      if (state.phase !== 'loading' || flash?.id !== event.id) return state;
      return { ...state, phase: 'error' };
    case 'limited':
      if (state.phase !== 'loading' || flash?.id !== event.id) return state;
      return { ...state, phase: 'limit' };
    case 'retry':
      // After a failure, or after the throttle (a plain 429): the same Flash is asked again.
      if (state.phase !== 'error' && state.phase !== 'limit') return state;
      return { ...state, phase: 'loading', attempt: state.attempt + 1 };
    case 'tick': {
      if (state.phase === 'card' || state.phase === 'gate') {
        // The guard counts only while the card or gate is on a visible tab.
        return state.hidden ? state : { ...state, shownFor: state.shownFor + event.dt };
      }
      if (!running(state)) return state;
      const elapsed = state.elapsed + event.dt;
      if (elapsed >= PHOTO_MS) return next({ ...state, elapsed: PHOTO_MS });
      return { ...state, elapsed };
    }
    case 'tapNext':
      if (state.sheet) return state;
      // The card is not a tap target; a loading, error or limit frame has nothing to move.
      if (state.phase === 'gate') return reduce(state, { t: 'skip' });
      if (state.phase === 'playing') return next(state);
      return state;
    case 'tapPrevious':
      if (state.sheet) return state;
      if (state.phase === 'playing' || state.phase === 'gate') return previous(state);
      return state;
    case 'hold':
      return state.phase === 'end' ? state : { ...state, held: true };
    case 'release':
      return { ...state, held: false };
    case 'swipePerson': {
      if (state.sheet || state.phase === 'end' || state.phase === 'limit') return state;
      const left = { ...leave(state), held: false };
      if (event.dir === 'next') return enterPerson(left, state.p + 1);
      if (state.p === 0) return state;
      return enterPerson(left, state.p - 1);
    }
    case 'close':
      return { ...state, phase: 'end', held: false };
    case 'togglePause':
      return { ...state, paused: !state.paused };
    case 'sheet':
      return state.sheet === event.open ? state : { ...state, sheet: event.open };
    case 'visibility':
      // Coming back to the tab starts the card's or gate's guard again.
      return {
        ...state,
        hidden: event.hidden,
        shownFor: !event.hidden && state.hidden ? 0 : state.shownFor,
      };
    case 'reduced':
      return { ...state, reduced: event.on };
    case 'afterReport': {
      // The Flash that was reported leaves for good, whichever is on screen now.
      const base = { ...state, sheet: false };
      if (flash?.id !== event.id) return remove(base, event.id);
      const without = remove(leave(base), event.id);
      return enterPerson(without, without.p + 1);
    }
    case 'afterDelete': {
      // The Flash is gone for good, whichever is on screen now; if it was the current one the
      // sequence goes on with the next own Flash, and out of the viewer when there is none.
      const base = { ...state, sheet: false };
      if (flash?.id !== event.id) return remove(base, event.id);
      const without = remove(leave(base), event.id);
      const at = neighbour(without, 1);
      return at !== null ? enterFlash(without, at) : enterPerson(without, without.p + 1);
    }
  }
}

/** Where a tap landed across the frame (0 at its left edge, 1 at its right): next or previous. */
export function tapZone(ratio: number): 'next' | 'previous' {
  return ratio < PREVIOUS_ZONE ? 'previous' : 'next';
}

export type Gesture =
  | 'tapNext'
  | 'tapPrevious'
  | 'nextPerson'
  | 'previousPerson'
  | 'close'
  /** A swipe up: the activity sheet of one's own Flash (the viewer decides whether it applies). */
  | 'activity'
  | null;

/**
 * What a finished press was. `ratio` is where it started across the frame, `startX` the distance
 * from the left of the screen and `width` the screen's width (the edge dead zone is the screen's).
 */
export function classify(input: {
  dx: number;
  dy: number;
  startX: number;
  width: number;
  ratio: number;
}): Gesture {
  const { dx, dy, startX, width, ratio } = input;
  const moved = Math.hypot(dx, dy);
  if (moved <= TAP_SLOP_PX) return tapZone(ratio) === 'next' ? 'tapNext' : 'tapPrevious';
  if (Math.abs(dy) > Math.abs(dx)) {
    if (dy >= CLOSE_PX) return 'close';
    return dy <= -CLOSE_PX ? 'activity' : null;
  }
  if (Math.abs(dx) < SWIPE_PX) return null;
  // Inside the edge dead zone the browser keeps the swipe (back); nothing of ours happens.
  if (startX < EDGE_PX || startX > width - EDGE_PX) return null;
  return dx < 0 ? 'nextPerson' : 'previousPerson';
}

/** The largest 9:16 box inside the visible viewport. */
export function frameSize(width: number, height: number): { width: number; height: number } {
  const w = Math.min(width, (height * 9) / 16);
  return { width: w, height: (w * 16) / 9 };
}

/** How far up the bottom bar must go so the keyboard does not cover it (pixels, never negative). */
export function keyboardShift(chromeBottom: number, visibleBottom: number): number {
  return Math.max(0, Math.round(chromeBottom - visibleBottom));
}
