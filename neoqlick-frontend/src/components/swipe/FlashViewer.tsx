'use client';

import { useTranslations } from 'next-intl';
import {
  useEffect,
  useReducer,
  useRef,
  useState,
  useTransition,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  blockFlashAction,
  openFlashAction,
  reactFlashAction,
  replyFlashAction,
  reportFlashAction,
} from '@/app/[locale]/swipe/flash/[id]/actions';
import { VerifiedBadge } from '@/components/ui/VerifiedBadge';
import type { SiteLocale } from '@/i18n/routing';
import {
  canReport,
  classify,
  currentFlash,
  currentPerson,
  fill,
  GUARD_MS,
  HOLD_MS,
  initialState,
  keyboardShift,
  liveFlashes,
  reduce,
  request,
  running,
  TAP_SLOP_PX,
  type SeqPerson,
  type ViewerState,
} from '@/lib/flash-viewer-machine';
import { REACTION_KINDS, type ReactionKind } from '@/lib/swipe-flash';
import { ReportForm } from './ReportForm';
import styles from './FlashViewer.module.css';

const REACTION_EMOJI: Record<ReactionKind, string> = {
  HEART: '❤️',
  FIRE: '🔥',
  EYES: '👀',
  WOW: '😮',
  LAUGH: '😂',
  CLAP: '👏',
};

const REPORT_REASONS = [
  'MINOR',
  'NON_CONSENSUAL',
  'STOLEN',
  'ILLEGAL',
  'HARASSMENT',
  'SPAM',
  'OTHER',
] as const;

/** The clock's resolution, and the longest step it counts (a throttled tab must not jump). */
const TICK_MS = 100;
const MAX_STEP_MS = 250;
/** Taken off a token's life: the server started its 60 s before the answer reached us. */
const TOKEN_MARGIN_MS = 5000;

export type FlashViewerStart = { person: number; flash: number };

type FlashViewerProps = {
  locale: SiteLocale;
  /** The sequence: the people and their live Flashes, oldest first (empty: "not available"). */
  people: SeqPerson[];
  start: FlashViewerStart;
  /** The viewer's photo-blur switch: the person's photo is blurred as the deck's. */
  blur: boolean;
  /** `/<locale>` on the Swipe host, `/<locale>/swipe` elsewhere. */
  base: string;
  /** Plain full-page back URL to the deck. */
  backHref: string;
  /** Base path of the single-use Flash image route. */
  fileBaseHref: string;
  /** Base path of the author's own Flash image route. */
  ownFileBaseHref: string;
};

type Panel = 'none' | 'menu' | 'report' | 'block';

type Note = { id: string; feedback: string | null; error: string | null; sent: boolean };

function noteOf(id: string, patch: Partial<Omit<Note, 'id'>>): Note {
  return { id, feedback: null, error: null, sent: false, ...patch };
}

/**
 * The full-screen Flash viewer (6.2.1.18): one person at a time, their Flashes oldest first, in a
 * fixed layer over everything. All decisions are the pure machine's (`flash-viewer-machine.ts`);
 * this component feeds it the clock, the pointer, the keys and the server's answers, and fetches
 * only what the machine asks for (`request`): the Flash that is on screen, never the next.
 */
export function FlashViewer(props: FlashViewerProps) {
  if (props.people.length === 0) return <Gone backHref={props.backHref} />;
  return <Stage {...props} />;
}

function Gone({ backHref }: { backHref: string }) {
  const t = useTranslations('Swipe.flash.viewer');
  return (
    <section className={styles.goneShell} aria-labelledby="flash-viewer-heading">
      <h1 id="flash-viewer-heading" className={styles.goneTitle}>
        {t('goneTitle')}
      </h1>
      <p className={styles.goneText}>{t('gone')}</p>
      <a href={backHref} className={styles.primary}>
        {t('backHome')}
      </a>
    </section>
  );
}

function ageText(t: ReturnType<typeof useTranslations>, ageHours: number | null): string | null {
  if (ageHours === null) return null;
  return ageHours <= 0 ? t('ageNow') : t('ageHours', { hours: ageHours });
}

function Avatar({
  locale,
  person,
  blur,
  className,
}: {
  locale: string;
  person: SeqPerson;
  blur: boolean;
  className: string;
}) {
  const [failed, setFailed] = useState(false);
  const name = person.nickname ?? '?';
  return (
    <span className={className} aria-hidden="true">
      {person.photoId && !failed ? (
        // oxlint-disable-next-line nextjs/no-img-element -- private Swipe photo through the BFF route
        <img
          src={`/${locale}/swipe/img/${person.photoId}`}
          alt=""
          draggable={false}
          className={`${styles.avatarImg} ${blur ? styles.blur : ''}`}
          onError={() => setFailed(true)}
        />
      ) : (
        name.slice(0, 1).toUpperCase()
      )}
    </span>
  );
}

const Icon = {
  pause: (
    <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false">
      <path fill="currentColor" d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" />
    </svg>
  ),
  play: (
    <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false">
      <path fill="currentColor" d="M8 5v14l11-7z" />
    </svg>
  ),
  more: (
    <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false">
      <circle cx="5" cy="12" r="2" fill="currentColor" />
      <circle cx="12" cy="12" r="2" fill="currentColor" />
      <circle cx="19" cy="12" r="2" fill="currentColor" />
    </svg>
  ),
  close: (
    <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false">
      <path
        d="M6 6l12 12M18 6L6 18"
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinecap="round"
        fill="none"
      />
    </svg>
  ),
};

/** A key held down must not activate Open again and again (it would spend an ONCE Flash). */
function ignoreRepeat(event: React.KeyboardEvent) {
  if (event.repeat) event.preventDefault();
}

/** Whether a key press or a pointer lands on something that handles it itself. */
function isTextField(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    Boolean(
      target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])'),
    )
  );
}

function Stage({
  locale,
  people,
  start,
  blur,
  base,
  backHref,
  fileBaseHref,
  ownFileBaseHref,
}: FlashViewerProps) {
  const t = useTranslations('Swipe.flash.viewer');
  const tv = useTranslations('Swipe');
  const tr = useTranslations('Swipe.flash.viewers.reactions');

  const [state, dispatch] = useReducer(reduce, undefined, () => initialState(people, start));
  const stateRef = useRef<ViewerState>(state);

  // Pictures in memory (object URLs of Blobs), by Flash id; what the machine calls `ready`.
  const [urls, setUrls] = useState<Record<string, string>>({});
  const urlsRef = useRef(urls);
  const [reactions, setReactions] = useState<Record<string, ReactionKind | null>>({});
  const [message, setMessage] = useState<string | null>(null);
  // What the person is told about one Flash (a reaction sent, a reply sent, a failure): it belongs
  // to that Flash and is not shown on another.
  const [note, setNote] = useState<Note | null>(null);
  const [panel, setPanel] = useState<Panel>('none');
  const [alsoBlock, setAlsoBlock] = useState(false);
  const [replyText, setReplyText] = useState('');
  const [replyFocused, setReplyFocused] = useState(false);
  const [pending, startTransition] = useTransition();

  const rootRef = useRef<HTMLElement>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const openRef = useRef<HTMLButtonElement>(null);
  const leaving = useRef(false);
  const moreRef = useRef<HTMLButtonElement>(null);
  const chromeRef = useRef<HTMLDivElement>(null);
  // The token each opened Flash was given and when it ends: an ONCE Flash's retry reuses it.
  const tokens = useRef<Record<string, { token: string; until: number }>>({});
  // The Flash a sheet (the menu, a report, a block) was opened for: it acts on that one only.
  const [target, setTarget] = useState<string | null>(null);
  /** The token of a Flash while it still lasts, or null. */
  function heldToken(id: string): string | null {
    const held = tokens.current[id];
    return held && Date.now() < held.until ? held.token : null;
  }

  const person = currentPerson(state);
  const flash = currentFlash(state);
  const authorName = person?.mine ? t('ownTitle') : (person?.nickname ?? t('member'));
  const panelRef = useRef(panel);
  // The handlers of the window and the timers read the latest of these, never a stale render's.
  useEffect(() => {
    stateRef.current = state;
    urlsRef.current = urls;
    panelRef.current = panel;
  });

  // ---- The clock: only while there is something to count (the guard, the picture's 5 s). ----
  const counting = state.phase === 'card' || state.phase === 'gate' || running(state);
  useEffect(() => {
    if (!counting) return undefined;
    const clock = { last: Date.now() };
    const id = setInterval(() => {
      const now = Date.now();
      const dt = Math.min(now - clock.last, MAX_STEP_MS);
      clock.last = now;
      if (dt > 0) dispatch({ t: 'tick', dt });
    }, TICK_MS);
    return () => clearInterval(id);
  }, [counting]);

  // ---- The one door to the network: the current Flash, while it is loading (rule 13). ----
  const asked = request(state);
  const askedKey = asked ? `${asked.id}:${asked.attempt}` : null;
  useEffect(() => {
    const ask = askedKey ? request(stateRef.current) : null;
    if (!ask) return undefined;
    const controller = new AbortController();
    (async () => {
      try {
        let path: string;
        if (ask.mine) {
          path = `${ownFileBaseHref}/${encodeURIComponent(ask.id)}`;
        } else if (ask.reuse && heldToken(ask.id)) {
          // An ONCE Flash was already viewed: while its token lasts only its file is fetched again
          // (a second view of a live token answers 404). After that the view is asked once more
          // and the server decides: a token that was never served is re-issued, else 404 (gone).
          path = `${fileBaseHref}/${encodeURIComponent(heldToken(ask.id)!)}`;
        } else {
          const opened = await openFlashAction(locale, ask.id);
          if (controller.signal.aborted) return;
          if (opened.status === 'gone') return dispatch({ t: 'gone', id: ask.id });
          if (opened.status === 'limit') {
            setMessage(opened.message);
            return dispatch({ t: 'limited', id: ask.id });
          }
          if (opened.status === 'error') {
            setMessage(opened.message);
            return dispatch({ t: 'failed', id: ask.id });
          }
          tokens.current[ask.id] = {
            token: opened.opened.token,
            // A margin for the time between the server issuing the token and this answer arriving.
            until: Date.now() + opened.opened.expiresIn * 1000 - TOKEN_MARGIN_MS,
          };
          dispatch({ t: 'viewed', id: ask.id });
          setReactions((previous) => ({ ...previous, [ask.id]: opened.opened.myReaction }));
          path = `${fileBaseHref}/${encodeURIComponent(opened.opened.token)}`;
        }
        const response = await fetch(path, { cache: 'no-store', signal: controller.signal });
        // 404: an own Flash that ended, or a reused token that was already served.
        if (response.status === 404 && (ask.mine || ask.reuse)) {
          return dispatch({ t: 'gone', id: ask.id });
        }
        if (!response.ok) {
          setMessage(null);
          return dispatch({ t: 'failed', id: ask.id });
        }
        const url = URL.createObjectURL(await response.blob());
        if (controller.signal.aborted) {
          URL.revokeObjectURL(url);
          return;
        }
        setUrls((previous) => ({ ...previous, [ask.id]: url }));
        dispatch({ t: 'ready', id: ask.id });
      } catch {
        if (controller.signal.aborted) return;
        setMessage(null);
        dispatch({ t: 'failed', id: ask.id });
      }
    })();
    return () => controller.abort();
  }, [askedKey, locale, fileBaseHref, ownFileBaseHref]);

  // The pictures of Flashes that are no longer in memory are released (the person changed, an
  // ONCE one was left, a Flash was removed): a Blob never outlives its use (rule 27).
  useEffect(() => {
    const keep = new Set(state.ready);
    const stale = Object.entries(urlsRef.current).filter(([id]) => !keep.has(id));
    if (stale.length === 0) return;
    for (const [, url] of stale) URL.revokeObjectURL(url);
    setUrls((previous) =>
      Object.fromEntries(Object.entries(previous).filter(([id]) => keep.has(id))),
    );
  }, [state.ready]);

  // ---- The page: scroll locked, the page behind inert, leaving, the cache of the browser. ----
  useEffect(() => {
    const root = rootRef.current;
    const html = document.documentElement;
    const previousOverflow = html.style.overflow;
    html.style.overflow = 'hidden';
    const inerted: [HTMLElement, string | null][] = [];
    // The site header, the tab bar and the footer are still in the page: out of reach and out of
    // the reading order while the viewer is open.
    for (let node: HTMLElement | null = root; node && node !== document.body;) {
      const parent: HTMLElement | null = node.parentElement;
      for (const sibling of parent?.children ?? []) {
        if (sibling !== node && sibling instanceof HTMLElement && !sibling.inert) {
          if (['SCRIPT', 'STYLE', 'LINK'].includes(sibling.tagName)) continue;
          sibling.inert = true;
          inerted.push([sibling, sibling.getAttribute('aria-hidden')]);
          sibling.setAttribute('aria-hidden', 'true');
        }
      }
      node = parent;
    }
    return () => {
      html.style.overflow = previousOverflow;
      for (const [element, hidden] of inerted) {
        element.inert = false;
        if (hidden === null) element.removeAttribute('aria-hidden');
        else element.setAttribute('aria-hidden', hidden);
      }
    };
  }, []);

  useEffect(() => {
    if (state.phase !== 'end' || leaving.current) return;
    leaving.current = true;
    window.location.assign(backHref);
  }, [state.phase, backHref]);

  useEffect(() => {
    const release = () => {
      for (const url of Object.values(urlsRef.current)) URL.revokeObjectURL(url);
      setUrls({});
    };
    function onPageShow(event: PageTransitionEvent) {
      if (event.persisted) {
        release();
        window.location.reload();
      }
    }
    function onVisibility() {
      dispatch({ t: 'visibility', hidden: document.visibilityState === 'hidden' });
    }
    const motion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    function onMotion() {
      dispatch({ t: 'reduced', on: Boolean(motion?.matches) });
    }
    onMotion();
    window.addEventListener('pagehide', release);
    window.addEventListener('pageshow', onPageShow);
    document.addEventListener('visibilitychange', onVisibility);
    motion?.addEventListener('change', onMotion);
    return () => {
      window.removeEventListener('pagehide', release);
      window.removeEventListener('pageshow', onPageShow);
      document.removeEventListener('visibilitychange', onVisibility);
      motion?.removeEventListener('change', onMotion);
      for (const url of Object.values(urlsRef.current)) URL.revokeObjectURL(url);
    };
  }, []);

  // The bar at the bottom follows the visible viewport when the keyboard opens (rule 8): it is
  // lifted by what the keyboard covers, and the frame is never resized.
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return undefined;
    function follow() {
      const root = rootRef.current;
      const chrome = chromeRef.current;
      if (!viewport || !root || !chrome) return;
      const shift = keyboardShift(
        chrome.getBoundingClientRect().bottom,
        viewport.offsetTop + viewport.height,
      );
      root.style.setProperty('--kb-shift', `${shift}px`);
    }
    follow();
    viewport.addEventListener('resize', follow);
    viewport.addEventListener('scroll', follow);
    return () => {
      viewport.removeEventListener('resize', follow);
      viewport.removeEventListener('scroll', follow);
    };
  }, []);

  // A sheet, the menu or the reply box in use stops the timer.
  const sheetOpen = panel !== 'none' || replyFocused;
  useEffect(() => {
    dispatch({ t: 'sheet', open: sheetOpen });
  }, [sheetOpen]);

  // The address follows the Flash on screen (a reload resumes there); it never pushes (rule 26).
  const flashId = flash?.id ?? null;
  useEffect(() => {
    if (!flashId) return;
    const parts = window.location.pathname.split('/');
    parts[parts.length - 1] = encodeURIComponent(flashId);
    try {
      window.history.replaceState(
        window.history.state,
        '',
        `${parts.join('/')}${window.location.search}`,
      );
    } catch {
      // A browser that refuses it keeps the address it has.
    }
  }, [flashId]);

  // Focus: Open on a card or a gate; otherwise the viewer's surface, unless a control has it.
  useEffect(() => {
    if (state.phase === 'card' || state.phase === 'gate') {
      openRef.current?.focus();
    } else {
      const active = document.activeElement;
      if (!active || active === document.body || !rootRef.current?.contains(active)) {
        surfaceRef.current?.focus();
      }
    }
  }, [state.phase, state.p, state.f]);

  // ---- The keyboard: every gesture has a key. ----
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key === 'Escape') {
        if (isTextField(event.target) && panelRef.current === 'none') return;
        if (panelRef.current !== 'none') {
          setPanel('none');
          moreRef.current?.focus();
        } else dispatch({ t: 'close' });
        event.preventDefault();
        return;
      }
      if (isTextField(event.target)) return;
      const onControl =
        event.target instanceof HTMLElement && Boolean(event.target.closest('button, a, summary'));
      if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
        const forward = event.key === 'ArrowRight';
        if (event.shiftKey) dispatch({ t: 'swipePerson', dir: forward ? 'next' : 'previous' });
        else dispatch({ t: forward ? 'tapNext' : 'tapPrevious' });
        event.preventDefault();
      } else if ((event.key === ' ' || event.code === 'Space') && !onControl) {
        dispatch({ t: 'togglePause' });
        event.preventDefault();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // ---- The pointer: tap zones, hold, swipes (6.2.1.18 rule 11). ----
  const press = useRef<{
    id: number;
    x: number;
    y: number;
    ratio: number;
    holdTimer: ReturnType<typeof setTimeout> | null;
    held: boolean;
    moved: boolean;
  } | null>(null);

  function clearHold() {
    const current = press.current;
    if (current?.holdTimer) clearTimeout(current.holdTimer);
  }

  function onPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    // A press on a control belongs to the control.
    if (
      event.target instanceof HTMLElement &&
      event.target.closest('button, a, input, textarea, label, select')
    ) {
      return;
    }
    if (press.current) return;
    const rect = frameRef.current?.getBoundingClientRect();
    const ratio = rect && rect.width > 0 ? (event.clientX - rect.left) / rect.width : 0.5;
    const next = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      ratio: Math.min(1, Math.max(0, ratio)),
      holdTimer: null as ReturnType<typeof setTimeout> | null,
      held: false,
      moved: false,
    };
    next.holdTimer = setTimeout(() => {
      if (press.current !== next || next.moved) return;
      next.held = true;
      dispatch({ t: 'hold' });
    }, HOLD_MS);
    press.current = next;
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch {
      // Capture is a convenience: the press still ends on the layer.
    }
  }

  function onPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const current = press.current;
    if (!current || current.id !== event.pointerId || current.held || current.moved) return;
    if (Math.hypot(event.clientX - current.x, event.clientY - current.y) > TAP_SLOP_PX) {
      // It is a swipe: no hold.
      current.moved = true;
      clearHold();
    }
  }

  function onPointerEnd(event: ReactPointerEvent<HTMLDivElement>, cancelled: boolean) {
    const current = press.current;
    if (!current || current.id !== event.pointerId) return;
    clearHold();
    press.current = null;
    if (current.held) {
      dispatch({ t: 'release' });
      return;
    }
    if (cancelled) return;
    const gesture = classify({
      dx: event.clientX - current.x,
      dy: event.clientY - current.y,
      startX: current.x,
      width: window.innerWidth,
      ratio: current.ratio,
    });
    if (gesture === 'tapNext') dispatch({ t: 'tapNext' });
    else if (gesture === 'tapPrevious') dispatch({ t: 'tapPrevious' });
    else if (gesture === 'nextPerson') dispatch({ t: 'swipePerson', dir: 'next' });
    else if (gesture === 'previousPerson') dispatch({ t: 'swipePerson', dir: 'previous' });
    else if (gesture === 'close') dispatch({ t: 'close' });
  }

  // ---- What the buttons do. ----
  // Closing the sheet gives the focus back to the button that opened it.
  function closePanel() {
    setPanel('none');
    moreRef.current?.focus();
  }

  function react(kind: ReactionKind) {
    if (!flash || pending || !canReport(state)) return;
    const current = reactions[flash.id] ?? null;
    const next = current === kind ? null : kind;
    const id = flash.id;
    setNote(null);
    startTransition(async () => {
      const result = await reactFlashAction(locale, id, next);
      if (result.ok) {
        setReactions((previous) => ({ ...previous, [id]: next }));
        setNote(
          noteOf(id, { feedback: next ? t('reacted', { kind: tr(next) }) : t('reactionRemoved') }),
        );
      } else {
        setNote(noteOf(id, { error: result.message }));
      }
    });
  }

  function reply(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!flash || !person?.matchId || !replyText.trim() || pending) return;
    const id = flash.id;
    const matchId = person.matchId;
    setNote(null);
    startTransition(async () => {
      const result = await replyFlashAction(locale, matchId, id, replyText);
      if (result.ok) {
        setReplyText('');
        setNote(noteOf(id, { feedback: t('replySent'), sent: true }));
        // Sent: the box lets go of the focus and the sequence resumes.
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        setReplyFocused(false);
      } else {
        setNote(noteOf(id, { error: result.message }));
      }
    });
  }

  async function report(reason: string, details: string): Promise<void> {
    if (!target || !canReport(state)) return;
    const id = target;
    setNote(null);
    const result = await reportFlashAction(locale, id, { reason, details, block: alsoBlock });
    if (result.ok) {
      setPanel('none');
      setAlsoBlock(false);
      dispatch({ t: 'afterReport', id });
      return;
    }
    setNote(noteOf(id, { error: result.message }));
  }

  function block() {
    if (!target || pending || !canReport(state)) return;
    const id = target;
    setNote(null);
    startTransition(async () => {
      const result = await blockFlashAction(locale, id);
      if (result.ok) {
        setPanel('none');
        dispatch({ t: 'afterReport', id });
      } else {
        setNote(noteOf(id, { error: result.message }));
      }
    });
  }

  const shownNote = note && note.id === flashId ? note : null;
  const feedback = shownNote?.feedback ?? null;
  const error = shownNote?.error ?? null;
  const replySent = shownNote?.sent ?? false;

  // ---- What is said to a screen reader, at each step. ----
  const liveList = person ? liveFlashes(state, person) : [];
  const position = flash ? liveList.findIndex((entry) => entry.id === flash.id) + 1 : 0;
  const announced = (state.say?.kinds ?? [])
    .map((kind) => {
      if (!person) return '';
      const values = { index: position, total: liveList.length, nickname: authorName };
      switch (kind) {
        case 'step':
          if (!flash) return '';
          return flash.ageHours === null
            ? t('stepNoAge', values)
            : flash.ageHours <= 0
              ? t('stepNow', values)
              : t('stepAgo', { ...values, hours: flash.ageHours });
        case 'gone':
          return t('announceGone');
        case 'skipped':
          return t('announceSkipped');
        case 'card':
          return t('announceCard', { nickname: authorName });
        case 'gate':
          return t('announceGate');
      }
    })
    .filter(Boolean)
    .join(' ');

  const reportable = canReport(state);
  const age = flash ? ageText(t, flash.ageHours) : null;
  const guarded = state.shownFor < GUARD_MS;
  const matchId = person?.matchId ?? null;
  const currentUrl = flash ? urls[flash.id] : undefined;
  const myReaction = flash ? (reactions[flash.id] ?? null) : null;
  const chatHref = matchId ? `${base}/matches/${matchId}` : null;

  // The Open of a card or a gate: ignored (and shown as not ready) until the warning could be read.
  function pressOpen() {
    if (stateRef.current.shownFor < GUARD_MS) return;
    dispatch({ t: 'open' });
  }

  return (
    <section
      ref={rootRef}
      className={`${styles.root} ${state.held ? styles.held : ''}`}
      aria-label={t('label')}
      data-tabbar-hidden
      data-phase={state.phase}
      data-held={state.held}
      data-paused={state.paused}
    >
      {/* The gesture layer is a named, focusable group: the keys and the buttons do everything its
          pointer does (rule 21), so it is the one place these three rules do not fit. */}
      {/* oxlint-disable jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/no-noninteractive-tabindex, jsx-a11y/prefer-tag-over-role */}
      <div
        ref={surfaceRef}
        className={styles.surface}
        role="group"
        aria-label={t('label')}
        // The surface takes the focus so the keys work; it has no action of its own.
        tabIndex={0}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={(event) => onPointerEnd(event, false)}
        onPointerCancel={(event) => onPointerEnd(event, true)}
        onContextMenu={(event) => event.preventDefault()}
      >
        <div ref={frameRef} className={styles.frame} aria-busy={state.phase === 'loading'}>
          {state.phase === 'playing' && currentUrl && flash ? (
            // A Blob of the file we fetched ourselves through the strict no-store BFF route.
            // oxlint-disable-next-line nextjs/no-img-element
            <img
              src={currentUrl}
              alt={person?.mine ? t('ownImageAlt') : t('imageAlt', { nickname: authorName })}
              className={styles.image}
              draggable={false}
            />
          ) : null}

          {state.phase === 'loading' ? <p className={styles.status}>{t('loading')}</p> : null}

          {state.phase === 'card' && person ? (
            <div className={styles.card}>
              <Avatar locale={locale} person={person} blur={blur} className={styles.cardAvatar} />
              <h1 className={styles.cardName}>
                {authorName}
                {person.verified ? <VerifiedBadge label={tv('verified')} /> : null}
              </h1>
              <p className={styles.cardCount}>
                {t('cardCount', { count: liveFlashes(state, person).length })}
              </p>
              <p id="flash-card-notice" className={styles.cardText}>
                {t('cardNotice', { nickname: authorName })}
              </p>
              <button
                ref={openRef}
                type="button"
                className={styles.primary}
                aria-disabled={guarded}
                aria-describedby="flash-card-notice"
                onClick={pressOpen}
                onKeyDown={ignoreRepeat}
              >
                {t('open')}
              </button>
              <button
                type="button"
                className={styles.secondary}
                onClick={() => dispatch({ t: 'skip' })}
              >
                {t('skip')}
              </button>
            </div>
          ) : null}

          {state.phase === 'gate' && person ? (
            <div className={styles.card}>
              <Avatar locale={locale} person={person} blur={blur} className={styles.cardAvatar} />
              <h1 className={styles.cardName}>{authorName}</h1>
              <p id="flash-gate-notice" className={styles.warning} role="note">
                {t('onceWarning')}
              </p>
              <button
                ref={openRef}
                type="button"
                className={styles.primary}
                aria-disabled={guarded}
                aria-describedby="flash-gate-notice"
                onClick={pressOpen}
                onKeyDown={ignoreRepeat}
              >
                {t('open')}
              </button>
              <button
                type="button"
                className={styles.secondary}
                onClick={() => dispatch({ t: 'skip' })}
              >
                {t('skip')}
              </button>
            </div>
          ) : null}

          {state.phase === 'error' ? (
            <div className={styles.card}>
              <p className={styles.errorText} role="alert">
                {message ?? (person?.mine ? t('ownImageError') : t('imageError'))}
              </p>
              <button
                type="button"
                className={styles.primary}
                onClick={() => dispatch({ t: 'retry' })}
              >
                {t('retry')}
              </button>
            </div>
          ) : null}

          {state.phase === 'limit' ? (
            <div className={styles.card}>
              <p className={styles.errorText} role="alert">
                {message ?? t('tooManyOpens')}
              </p>
              <a href={backHref} className={styles.primary}>
                {t('backHome')}
              </a>
            </div>
          ) : null}
        </div>
      </div>

      {/* oxlint-enable jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/no-noninteractive-tabindex, jsx-a11y/prefer-tag-over-role */}
      <div ref={chromeRef} className={styles.chrome}>
        <div className={styles.top}>
          {person && state.phase !== 'limit' ? (
            <div className={styles.bars} aria-hidden="true">
              {person.flashes.map((entry, index) =>
                state.removed.includes(entry.id) ? null : (
                  <span key={entry.id} className={styles.bar}>
                    <span
                      className={styles.barFill}
                      data-fill={fill(state, index)}
                      style={{ transform: `scaleX(${fill(state, index)})` }}
                    />
                  </span>
                ),
              )}
            </div>
          ) : null}
          <div className={styles.header}>
            {person ? (
              <div className={styles.who}>
                <Avatar locale={locale} person={person} blur={blur} className={styles.avatar} />
                <div className={styles.whoText}>
                  <span className={styles.name}>
                    {authorName}
                    {person.verified ? <VerifiedBadge label={tv('verified')} /> : null}
                    {person.fromMatch ? (
                      <span className={styles.pill}>{t('matchBadge')}</span>
                    ) : null}
                  </span>
                  {person.mine ? (
                    <span className={styles.age}>{t('ownCaption')}</span>
                  ) : age ? (
                    <span className={styles.age}>{age}</span>
                  ) : null}
                </div>
              </div>
            ) : null}
            <div className={styles.actions}>
              <button
                type="button"
                className={styles.iconButton}
                aria-label={state.paused ? t('play') : t('pause')}
                onClick={() => dispatch({ t: 'togglePause' })}
              >
                {state.paused ? Icon.play : Icon.pause}
              </button>
              {!person?.mine ? (
                <button
                  type="button"
                  className={styles.iconButton}
                  aria-label={t('more')}
                  ref={moreRef}
                  aria-haspopup="dialog"
                  aria-expanded={panel !== 'none'}
                  onClick={() => {
                    if (panel === 'none') {
                      setTarget(flash?.id ?? null);
                      setPanel('menu');
                    } else {
                      setPanel('none');
                    }
                  }}
                >
                  {Icon.more}
                </button>
              ) : null}
              <a href={backHref} className={styles.iconButton} aria-label={t('close')}>
                {Icon.close}
              </a>
            </div>
          </div>
        </div>

        <div className={styles.bottom}>
          {reportable && !person?.mine ? (
            <div className={styles.reactions}>
              <p className={styles.reactionNote}>{t('reactionNotice')}</p>
              <fieldset className={styles.reactionRow}>
                <legend className="visually-hidden">{t('reactionsLabel')}</legend>
                {REACTION_KINDS.map((kind) => (
                  <button
                    key={kind}
                    type="button"
                    className={`${styles.reaction} ${myReaction === kind ? styles.reactionOn : ''}`}
                    aria-pressed={myReaction === kind}
                    aria-label={tr(kind)}
                    disabled={pending}
                    onClick={() => react(kind)}
                  >
                    <span aria-hidden="true">{REACTION_EMOJI[kind]}</span>
                  </button>
                ))}
              </fieldset>
            </div>
          ) : null}

          {reportable && matchId ? (
            <form className={styles.reply} onSubmit={reply}>
              <label htmlFor="flash-reply-input" className="visually-hidden">
                {t('replyLabel', { nickname: authorName })}
              </label>
              <input
                id="flash-reply-input"
                type="text"
                value={replyText}
                onChange={(event) => setReplyText(event.target.value)}
                onFocus={() => setReplyFocused(true)}
                onBlur={() => setReplyFocused(false)}
                maxLength={1000}
                placeholder={t('replyPlaceholder')}
                autoComplete="off"
                className={styles.replyInput}
                disabled={pending}
              />
              <button
                type="submit"
                className={styles.replySend}
                disabled={pending || !replyText.trim()}
              >
                {t('replySend')}
              </button>
            </form>
          ) : null}

          {feedback ? (
            <p className={styles.feedback}>
              {feedback}
              {replySent && chatHref ? (
                <>
                  {' '}
                  <a href={chatHref} className={styles.chatLink}>
                    {t('openChat')}
                  </a>
                </>
              ) : null}
            </p>
          ) : null}
          {error ? (
            <p className={styles.errorBar} role="alert">
              {error}
            </p>
          ) : null}
        </div>

        {panel !== 'none' && person ? (
          <dialog open className={styles.sheet} aria-label={t('more')} data-panel={panel}>
            {panel === 'menu' ? (
              <>
                <p className={styles.sheetText}>{t('cardNotice', { nickname: authorName })}</p>
                <div className={styles.sheetActions}>
                  {reportable ? (
                    <>
                      <button
                        type="button"
                        className={styles.ghost}
                        onClick={() => setPanel('report')}
                      >
                        {t('report')}
                      </button>
                      <button
                        type="button"
                        className={styles.ghost}
                        onClick={() => setPanel('block')}
                      >
                        {t('block')}
                      </button>
                    </>
                  ) : null}
                  <button type="button" className={styles.ghost} onClick={closePanel}>
                    {t('cancel')}
                  </button>
                </div>
              </>
            ) : null}
            {panel === 'report' ? (
              <>
                <label className={styles.checkRow}>
                  <input
                    type="checkbox"
                    checked={alsoBlock}
                    onChange={(event) => setAlsoBlock(event.target.checked)}
                  />
                  <span>{t('alsoBlock', { nickname: authorName })}</span>
                </label>
                <ReportForm reasons={[...REPORT_REASONS]} onSend={report} onCancel={closePanel} />
              </>
            ) : null}
            {panel === 'block' ? (
              <>
                <p className={styles.sheetText}>{t('blockConfirm', { nickname: authorName })}</p>
                <div className={styles.sheetActions}>
                  <button
                    type="button"
                    className={styles.danger}
                    disabled={pending}
                    onClick={block}
                  >
                    {t('blockYes')}
                  </button>
                  <button
                    type="button"
                    className={styles.ghost}
                    disabled={pending}
                    onClick={closePanel}
                  >
                    {t('cancel')}
                  </button>
                </div>
              </>
            ) : null}
          </dialog>
        ) : null}
      </div>

      <output className="visually-hidden" aria-live="polite">
        {feedback ?? announced}
      </output>
    </section>
  );
}
