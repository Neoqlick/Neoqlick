'use client';

import { useTranslations } from 'next-intl';
import {
  useEffect,
  useCallback,
  useReducer,
  useRef,
  useState,
  useTransition,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  blockFlashAction,
  blockViewerFromSheetAction,
  deleteOwnFlashAction,
  listViewersAction,
  openFlashAction,
  reactFlashAction,
  replyFlashAction,
  reportFlashAction,
} from '@/app/[locale]/swipe/flash/[id]/actions';
import { Button } from '@/components/ui/Button';
import { deleteArchivedAction } from '@/app/[locale]/swipe/archive/actions';
import {
  blockHighlightAction,
  reportHighlightItemAction,
} from '@/app/[locale]/swipe/highlight/actions';
import { VerifiedBadge } from '@/components/ui/VerifiedBadge';
import type { AppLocale } from '@/i18n/routing';
import type { FlashViewer as FlashViewerRow } from '@/lib/api/swipe-social';
import { mergeViewers, refreshDelay } from '@/lib/flash-viewers';
import { useFullScreenLayer } from '@/lib/full-screen-layer';
import {
  canReport,
  classify,
  currentFlash,
  currentPerson,
  fill,
  barDensity,
  CLOSE_PX,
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
import {
  REACTION_KINDS,
  REFRESH_EVERY_MS,
  SHEET_MAX_PAGES,
  SHEET_PAGE_SIZE,
  type ReactionKind,
} from '@/lib/swipe-flash';
import { canHighlight } from '@/lib/swipe-highlights';
import { parseViewStickers, type StickerState, type ViewSticker } from '@/lib/flash-stickers';
import { AnswersSection } from './AnswersSection';
import { parseFlashPlace, placeHref, type FlashPlace } from '@/lib/swipe-places';
import { FlashStickers } from './FlashStickers';
import { PlaceTarget } from './PlaceTarget';
import { Icon } from '@/components/ui/Icon';
import { HighlightPicker } from './HighlightPicker';
import { PhotoAvatar } from './PhotoAvatar';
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
const NO_OUTCOMES: Readonly<Record<string, StickerState>> = {};
const TICK_MS = 100;
const MAX_STEP_MS = 250;
/** Taken off a token's life: the server started its 60 s before the answer reached us. */
const TOKEN_MARGIN_MS = 5000;
/** The leftover under the frame that is enough for the bottom bar to sit there. */
const BAR_MIN_PX = 56;

export type FlashViewerStart = { person: number; flash: number };

type FlashViewerProps = {
  locale: AppLocale;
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
  /**
   * Whether the address follows the Flash on screen (a reload resumes there). A Destacado's address
   * is the Destacado's id, which a Flash's must never replace.
   */
  followAddress?: boolean;
};

type Panel = 'none' | 'menu' | 'report' | 'block' | 'delete' | 'activity' | 'highlight';

/** The people of one own Flash's activity sheet, as the server last answered. */
type ViewersState = {
  flashId: string;
  items: FlashViewerRow[];
  total: number;
  pages: number;
  /** The first read failed: nothing to show yet. */
  failed: boolean;
  /** The last read failed: the list is kept and a small note says so. */
  refreshFailed: boolean;
};

/** A press, a focus or a tap on the place link holds the Flash this long at most. */
const PLACE_HOLD_MS = 30_000;

type Note = { id: string; feedback: string | null; error: string | null; sent: boolean };

function noteOf(id: string, patch: Partial<Omit<Note, 'id'>>): Note {
  return { id, feedback: null, error: null, sent: false, ...patch };
}

/**
 * The full-screen Flash viewer: one person at a time, their Flashes oldest first, in a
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
      <Button href={backHref} external onDark>
        {t('backHome')}
      </Button>
    </section>
  );
}

function ageText(t: ReturnType<typeof useTranslations>, ageHours: number | null): string | null {
  if (ageHours === null) return null;
  return ageHours <= 0 ? t('ageNow') : t('ageHours', { hours: ageHours });
}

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
  followAddress = true,
}: FlashViewerProps) {
  const t = useTranslations('Swipe.flash.viewer');
  const th = useTranslations('Swipe.highlights');
  const tv = useTranslations('Swipe');
  const tr = useTranslations('Swipe.flash.viewers.reactions');
  const tw = useTranslations('Swipe.flash.viewers');

  const [state, dispatch] = useReducer(reduce, undefined, () => initialState(people, start));
  const stateRef = useRef<ViewerState>(state);

  // Pictures in memory (object URLs of Blobs), by Flash id; what the machine calls `ready`.
  const [urls, setUrls] = useState<Record<string, string>>({});
  const urlsRef = useRef(urls);
  const [reactions, setReactions] = useState<Record<string, ReactionKind | null>>({});
  // The reference of each Flash that was opened, by Flash id (the report sheet shows it).
  const [refs, setRefs] = useState<Record<string, string>>({});
  // The author's description of each opened Flash's picture, by Flash id (the image's `alt`).
  const [alts, setAlts] = useState<Record<string, string>>({});
  // The interactive stickers of each opened Flash, by Flash id, as the API sent them to this viewer.
  const [stickersBy, setStickersBy] = useState<Record<string, ViewSticker[]>>({});
  // A sticker is in use (a question's box is open, a slider moved, a press or a keyboard focus on
  // it): the Flash waits like it does for a sheet.
  const [stickerHold, setStickerHold] = useState(false);
  // The Location sticker of each opened Flash, by Flash id (the tray's; the other sequences carry it).
  const [placesBy, setPlacesBy] = useState<Record<string, FlashPlace | null>>({});
  // The link over the sticker is pressed, focused or was just tapped (the page is loading): the
  // Flash waits, like for a sticker, for 30 s at most.
  const [placeFocus, setPlaceFocus] = useState(false);
  // What was answered on each Flash's stickers, by Flash id and sticker id: going on and coming
  // back (Back, or the next one and back) shows the outcome, with its Withdraw, not a blank sticker.
  const [outcomes, setOutcomes] = useState<Record<string, Record<string, StickerState>>>({});
  const keepOutcome = useCallback((flashId: string, stickerId: string, outcome: StickerState) => {
    setOutcomes((now) =>
      now[flashId]?.[stickerId] === outcome
        ? now
        : { ...now, [flashId]: { ...now[flashId], [stickerId]: outcome } },
    );
  }, []);
  const [message, setMessage] = useState<string | null>(null);
  // What the person is told about one Flash (a reaction sent, a reply sent, a failure): it belongs
  // to that Flash and is not shown on another.
  const [note, setNote] = useState<Note | null>(null);
  const [panel, setPanel] = useState<Panel>('none');
  const [alsoBlock, setAlsoBlock] = useState(false);
  const [replyText, setReplyText] = useState('');
  const [replyFocused, setReplyFocused] = useState(false);
  // The six reactions float above the pill while focus is in the bar, or after the heart was pressed.
  const [barFocus, setBarFocus] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  // The row of the sheet whose small menu or Block confirmation is open.
  const [menuRow, setMenuRow] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  // The activity sheet of one's own Flash: who opened the Flash on screen.
  const [viewers, setViewers] = useState<ViewersState | null>(null);
  // The person whose Block is being confirmed, and the one being blocked.
  const [asking, setAsking] = useState<string | null>(null);
  const [blocking, setBlocking] = useState<string | null>(null);
  const [sheetError, setSheetError] = useState<string | null>(null);
  // What the live region says beyond the steps (a person blocked, a Flash deleted).
  const [status, setStatus] = useState<string | null>(null);
  // The API said the new rules are not accepted yet (409 ARCHIVE_TERMS): no Highlight until then.
  const [termsNeeded, setTermsNeeded] = useState(false);

  const rootRef = useRef<HTMLElement>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const openRef = useRef<HTMLButtonElement>(null);
  const leaving = useRef(false);
  const moreRef = useRef<HTMLButtonElement>(null);
  const activityRef = useRef<HTMLButtonElement>(null);
  const highlightRef = useRef<HTMLButtonElement>(null);
  const sheetTitleRef = useRef<HTMLHeadingElement>(null);
  const grab = useRef<{ id: number; y: number } | null>(null);
  const chromeRef = useRef<HTMLDivElement>(null);
  const composeRef = useRef<HTMLDivElement>(null);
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
  // The reference the report sheet names: the one the open call returned or, in a Destacado, the one
  // its items carry.
  const reportRef =
    (target ? refs[target] : undefined) ??
    (target ? person?.flashes.find((item) => item.id === target)?.ref : undefined);
  const authorName = person?.nickname ?? (person?.mine ? t('ownTitle') : t('member'));
  const panelRef = useRef(panel);
  // Where the sequence comes from: a Destacado (anybody's, no card, no list) or the author's archive.
  const source = person?.source ?? null;
  const highlightSource = source?.kind === 'highlight' ? source : null;
  const inArchive = source?.kind === 'archive';
  // The own LIVE Flash on screen: the one the activity control and sheet are about (the archive has
  // no views and no list: it keeps none).
  const ownFlashId = person?.mine && !source && flash ? flash.id : null;
  // The Highlight button: on the author's own Flash (live or archived), never on an ONCE one.
  const mayHighlight =
    Boolean(person?.mine && flash) &&
    canHighlight({ own: true, once: flash?.once ?? false, termsNeeded });
  const ownViewers = viewers && viewers.flashId === ownFlashId ? viewers : null;
  // The sticker of the Flash on screen: its sequence knew it (own, Destacado, archive) or its view sent it.
  const shownPlace = flash ? (flash.place ?? placesBy[flash.id] ?? null) : null;
  const ownIdRef = useRef<string | null>(ownFlashId);
  const openActivityRef = useRef<() => void>(() => undefined);
  // The control a row's step replaces hands its focus to the one that replaces it (never to the page).
  const wantedFocus = useRef<string | null>(null);
  function moveFocusTo(key: string) {
    wantedFocus.current = key;
  }
  useEffect(() => {
    const key = wantedFocus.current;
    if (!key) return;
    wantedFocus.current = null;
    document.querySelector<HTMLElement>(`[data-focus="${key}"]`)?.focus();
  }, [menuRow, asking]);
  // The handlers of the window and the timers read the latest of these, never a stale render's.
  useEffect(() => {
    stateRef.current = state;
    urlsRef.current = urls;
    panelRef.current = panel;
    ownIdRef.current = ownFlashId;
  });

  // ---- The activity sheet's people: read for the Flash on screen (never a view). ----
  /**
   * Reads one page of the list. Page 1 is the refresh (the number and the newest people, merged into
   * what is held); a later page is "See more" and is appended. Never more than one page a call, so
   * the sheet stays far from the 30 reads a minute the route allows. True when it worked.
   */
  const loadViewers = useCallback(
    async (id: string, page: number): Promise<boolean> => {
      const result = await listViewersAction(locale, id, page);
      // Whatever arrives after the person moved to another Flash is of no use any more.
      if (ownIdRef.current !== id) return true;
      setViewers((previous) => {
        const kept = previous?.flashId === id ? previous : null;
        if (!result.ok) {
          // The list stays as it was; only a small note says the read failed.
          return {
            flashId: id,
            items: kept?.items ?? [],
            total: kept?.total ?? 0,
            pages: kept?.pages ?? 1,
            failed: kept === null,
            refreshFailed: true,
          };
        }
        if (!kept) {
          return {
            flashId: id,
            items: result.items,
            total: result.total,
            pages: 1,
            failed: false,
            refreshFailed: false,
          };
        }
        if (page === 1) {
          const merged = mergeViewers(kept, result);
          return {
            ...kept,
            items: merged.items,
            total: result.total,
            pages: merged.reset ? 1 : kept.pages,
            failed: false,
            refreshFailed: false,
          };
        }
        const seen = new Set(kept.items.map((viewer) => viewer.ref));
        return {
          ...kept,
          items: [...kept.items, ...result.items.filter((viewer) => !seen.has(viewer.ref))],
          total: result.total,
          pages: page,
          failed: false,
          refreshFailed: false,
        };
      });
      return result.ok;
    },
    [locale],
  );
  // The control's avatars and count: the first page, once per own Flash that comes on screen.
  useEffect(() => {
    if (ownFlashId) void loadViewers(ownFlashId, 1);
  }, [ownFlashId, loadViewers]);
  // While the sheet is open and the tab visible the FIRST page is read again every 15 seconds (the
  // number and the newest people), and the wait doubles after each failure. Older pages are only
  // ever read by "See more".
  const activityOpen = panel === 'activity';
  useEffect(() => {
    if (!activityOpen || !ownFlashId || state.hidden) return undefined;
    const run: { failures: number; timer?: ReturnType<typeof setTimeout>; stopped: boolean } = {
      failures: 0,
      stopped: false,
    };
    const tick = async () => {
      if (!ownIdRef.current) return;
      const ok = await loadViewers(ownIdRef.current, 1);
      if (run.stopped) return;
      run.failures = ok ? 0 : run.failures + 1;
      run.timer = setTimeout(tick, refreshDelay(REFRESH_EVERY_MS, run.failures));
    };
    run.timer = setTimeout(tick, REFRESH_EVERY_MS);
    return () => {
      run.stopped = true;
      if (run.timer) clearTimeout(run.timer);
    };
  }, [activityOpen, ownFlashId, state.hidden, loadViewers]);
  // The sheet takes the focus when it opens; closing it gives the focus back to the control.
  useEffect(() => {
    if (activityOpen) sheetTitleRef.current?.focus();
  }, [activityOpen]);
  // What was said fades from the live region once it was read.
  useEffect(() => {
    if (!status) return undefined;
    const id = setTimeout(() => setStatus(null), 5000);
    return () => clearTimeout(id);
  }, [status]);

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

  // ---- The one door to the network: the current Flash, while it is loading. ----
  const asked = request(state);
  const askedKey = asked ? `${asked.id}:${asked.attempt}` : null;
  useEffect(() => {
    const ask = askedKey ? request(stateRef.current) : null;
    if (!ask) return undefined;
    const controller = new AbortController();
    (async () => {
      try {
        let path: string;
        if (ask.source?.kind === 'highlight') {
          // A Destacado: no token, nothing opened, spent or listed; the API checks the access on
          // every call and answers 404 when the Flash is not for this viewer any more.
          path = `${base}/highlight-file/${encodeURIComponent(ask.source.highlightId)}/${encodeURIComponent(ask.id)}`;
        } else if (ask.source?.kind === 'archive') {
          path = `${base}/archive-file/${encodeURIComponent(ask.id)}`;
        } else if (ask.mine) {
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
          setRefs((previous) => ({ ...previous, [ask.id]: opened.opened.ref }));
          const found = parseViewStickers(opened.opened.stickers);
          setStickersBy((previous) => ({ ...previous, [ask.id]: found }));
          const placed = parseFlashPlace(opened.opened.place);
          setPlacesBy((previous) => ({ ...previous, [ask.id]: placed }));
          if (opened.opened.altText) {
            const described = opened.opened.altText;
            setAlts((previous) => ({ ...previous, [ask.id]: described }));
          }
          path = `${fileBaseHref}/${encodeURIComponent(opened.opened.token)}`;
        }
        const response = await fetch(path, { cache: 'no-store', signal: controller.signal });
        // 404: an own Flash that ended, or a reused token that was already served.
        if (response.status === 404 && (ask.mine || ask.reuse || ask.source)) {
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
  }, [askedKey, locale, fileBaseHref, ownFileBaseHref, base]);

  // The pictures of Flashes that are no longer in memory are released (the person changed, an
  // ONCE one was left, a Flash was removed): a Blob never outlives its use.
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
  useFullScreenLayer(rootRef);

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

  // The bar at the bottom follows the visible viewport when the keyboard opens: it is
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

  // Where the bottom bar sits: in the dark leftover below the frame when there are at least 56 px
  // of it, else over the foot of the photo (always so on desktop, where the frame fills the height).
  useEffect(() => {
    function place() {
      const root = rootRef.current;
      const frame = frameRef.current;
      if (!root || !frame) return;
      // What is left under the frame, less the home indicator's inset: the bar keeps its room above it.
      const probe = document.createElement('div');
      probe.style.cssText =
        'position:fixed;visibility:hidden;pointer-events:none;padding-bottom:env(safe-area-inset-bottom,0px)';
      root.append(probe);
      const inset = Number.parseFloat(getComputedStyle(probe).paddingBottom) || 0;
      probe.remove();
      const leftover = window.innerHeight - frame.getBoundingClientRect().bottom - inset;
      root.dataset.bar = leftover >= BAR_MIN_PX ? 'below' : 'overlay';
    }
    place();
    window.addEventListener('resize', place);
    return () => {
      window.removeEventListener('resize', place);
    };
  }, []);

  // A sheet, the menu or the reply box in use stops the timer.
  // A hold left on the place link never holds the Flash for ever: it goes on after a while.
  useEffect(() => {
    if (!placeFocus) return undefined;
    const timer = setTimeout(() => setPlaceFocus(false), PLACE_HOLD_MS);
    return () => clearTimeout(timer);
  }, [placeFocus]);
  const sheetOpen = panel !== 'none' || replyFocused || stickerHold || placeFocus;
  useEffect(() => {
    dispatch({ t: 'sheet', open: sheetOpen });
  }, [sheetOpen]);

  // The address follows the Flash on screen (a reload resumes there); it never pushes.
  const flashId = flash?.id ?? null;
  useEffect(() => {
    if (!flashId || !followAddress) return;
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
  }, [flashId, followAddress]);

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
        if (isTextField(event.target) && panelRef.current === 'none') {
          // Escape in the pill: the six reactions go away (and the pill lets go of the focus).
          (event.target as HTMLElement).blur();
          setPickerOpen(false);
          return;
        }
        if (panelRef.current !== 'none') {
          const was = panelRef.current;
          setPanel('none');
          (was === 'activity'
            ? activityRef
            : was === 'highlight'
              ? highlightRef
              : moreRef
          ).current?.focus();
        } else dispatch({ t: 'close' });
        event.preventDefault();
        return;
      }
      if (isTextField(event.target)) return;
      const onControl =
        event.target instanceof HTMLElement && Boolean(event.target.closest('button, a, summary'));
      // `A`: the activity sheet of one's own Flash, only while the focus is in the viewer (WCAG 2.1.4).
      if (event.key === 'a' || event.key === 'A') {
        const active = document.activeElement;
        const inside = Boolean(active && rootRef.current?.contains(active));
        if (inside) {
          openActivityRef.current();
          event.preventDefault();
        }
        return;
      }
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

  // ---- The pointer: tap zones, hold, swipes. ----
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
    // A press on a control, or on a sticker, belongs to it: it never goes to the next Flash and
    // holding on it never hides the controls.
    if (
      event.target instanceof HTMLElement &&
      event.target.closest('button, a, input, textarea, label, select, [data-sticker]')
    ) {
      return;
    }
    setPickerOpen(false);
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
    // A tap on the frame beside the open sheet closes it (the machine ignores taps meanwhile).
    if (panelRef.current === 'activity' && (gesture === 'tapNext' || gesture === 'tapPrevious')) {
      closePanel();
    } else if (gesture === 'tapNext') dispatch({ t: 'tapNext' });
    else if (gesture === 'tapPrevious') dispatch({ t: 'tapPrevious' });
    else if (gesture === 'nextPerson') dispatch({ t: 'swipePerson', dir: 'next' });
    else if (gesture === 'previousPerson') dispatch({ t: 'swipePerson', dir: 'previous' });
    else if (gesture === 'close') {
      // With the sheet open a swipe down closes the sheet, not the viewer.
      if (panelRef.current === 'activity') closePanel();
      else dispatch({ t: 'close' });
    } else if (gesture === 'activity') openActivity();
  }

  // ---- What the buttons do. ----
  // Closing the sheet gives the focus back to the button that opened it.
  function closePanel() {
    const was = panelRef.current;
    setPanel('none');
    (was === 'activity'
      ? activityRef
      : was === 'highlight'
        ? highlightRef
        : moreRef
    ).current?.focus();
  }

  /** Opens the picker of Destacados for the own Flash on screen (it pauses the timer like a sheet). */
  function openHighlight() {
    const current = stateRef.current;
    const shown = currentFlash(current);
    if (!shown || panelRef.current !== 'none') return;
    if (current.phase !== 'playing' && current.phase !== 'loading') return;
    setTarget(shown.id);
    setPanel('highlight');
  }

  /** Opens the activity sheet on one's own Flash: a swipe up, the control or the key `A`. */
  function openActivity() {
    const current = stateRef.current;
    const own = currentPerson(current);
    const shown = currentFlash(current);
    if (!own?.mine || own.source || !shown || panelRef.current !== 'none') return;
    if (current.phase !== 'playing' && current.phase !== 'loading') return;
    setTarget(shown.id);
    setAsking(null);
    setMenuRow(null);
    setSheetError(null);
    setPanel('activity');
    void loadViewers(shown.id, 1);
  }

  // The key `A` reads the latest of this, whatever render registered the handler.
  useEffect(() => {
    openActivityRef.current = openActivity;
  });

  function seeMore() {
    // The next page of what is held, by how many people are held: after a block or a departure
    // everyone sits one place earlier, and asking for "the page after the last one read" would skip
    // the person who moved onto it. The de-duplication drops those already held.
    if (ownFlashId && ownViewers) {
      void loadViewers(ownFlashId, Math.floor(ownViewers.items.length / SHEET_PAGE_SIZE) + 1);
    }
  }

  function blockViewer(row: FlashViewerRow) {
    if (!ownFlashId || blocking) return;
    const id = ownFlashId;
    setBlocking(row.ref);
    setSheetError(null);
    startTransition(async () => {
      const result = await blockViewerFromSheetAction(locale, id, row.ref);
      setBlocking(null);
      if (result.ok) {
        setAsking(null);
        setMenuRow(null);
        setViewers((previous) =>
          previous?.flashId === id
            ? {
                ...previous,
                items: previous.items.filter((item) => item.ref !== row.ref),
                total: Math.max(0, previous.total - 1),
              }
            : previous,
        );
        setStatus(tw('blocked', { name: row.nickname }));
        // The row went with the block: the focus has nowhere to be, so it goes to the title.
        sheetTitleRef.current?.focus();
        void loadViewers(id, 1);
      } else {
        setSheetError(result.message);
      }
    });
  }

  function deleteOwn() {
    if (!target || pending) return;
    const id = target;
    setNote(null);
    startTransition(async () => {
      // An archived Flash leaves the archive (and every Destacado); a live one ends (its file goes).
      const result = inArchive
        ? await deleteArchivedAction(locale, [id]).then((done) =>
            done.ok ? { ok: true as const } : { ok: false as const, message: done.message },
          )
        : await deleteOwnFlashAction(locale, id);
      if (result.ok) {
        setPanel('none');
        setStatus(t('deleted'));
        dispatch({ t: 'afterDelete', id });
      } else {
        setNote(noteOf(id, { error: result.message }));
      }
    });
  }

  /** A swipe down on the sheet's handle closes it. */
  function grabDown(event: ReactPointerEvent<HTMLDivElement>) {
    grab.current = { id: event.pointerId, y: event.clientY };
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch {
      // Capture is a convenience: the press still ends on the handle.
    }
  }
  function grabUp(event: ReactPointerEvent<HTMLDivElement>) {
    const start = grab.current;
    grab.current = null;
    if (start && start.id === event.pointerId && event.clientY - start.y >= CLOSE_PX) closePanel();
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
    const input = { reason, details, block: alsoBlock };
    const result = highlightSource
      ? await reportHighlightItemAction(locale, highlightSource.highlightId, id, input)
      : await reportFlashAction(locale, id, input);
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
      const result = highlightSource
        ? await blockHighlightAction(locale, highlightSource.highlightId)
        : await blockFlashAction(locale, id);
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
  // A Destacado's or an archived Flash is some days old, not hours.
  const age = !flash
    ? null
    : flash.ageDays !== undefined && flash.ageDays !== null
      ? flash.ageDays <= 0
        ? th('ageToday')
        : th('ageDays', { days: flash.ageDays })
      : ageText(t, flash.ageHours);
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
      data-night-layer
      data-phase={state.phase}
      data-held={state.held}
      data-paused={state.paused}
    >
      {/* The gesture layer is a named, focusable group: the keys and the buttons do everything its
          pointer does, so it is the one place these three rules do not fit. */}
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
              alt={
                alts[flash.id] ??
                (person?.mine ? t('ownImageAlt') : t('imageAlt', { nickname: authorName }))
              }
              className={styles.image}
              draggable={false}
            />
          ) : null}

          {/* The Location sticker: an invisible link over its box (the pill is in the picture). It
              is there once the picture is, never under a sheet, and a label has none. It comes
              before the interactive stickers, so one drawn over the pill is above it. */}
          {state.phase === 'playing' && currentUrl && flash && panel === 'none' && shownPlace ? (
            <PlaceTarget
              key={`place-${flash.id}`}
              place={shownPlace}
              href={placeHref(
                base,
                shownPlace,
                highlightSource
                  ? {
                      kind: 'highlight',
                      flashId: flash.id,
                      highlightId: highlightSource.highlightId,
                    }
                  : inArchive
                    ? { kind: 'archive', flashId: flash.id }
                    : { kind: 'live', flashId: flash.id },
              )}
              onHold={setPlaceFocus}
            />
          ) : null}

          {/* The stickers exist only for a Flash this viewer opened (its view sent them): the
              author's own route, a Destacado and the archive send none. */}
          {state.phase === 'playing' && currentUrl && flash && !person?.mine && !source ? (
            <FlashStickers
              key={`stickers-${flash.id}`}
              flashId={flash.id}
              stickers={stickersBy[flash.id] ?? []}
              authorName={authorName}
              chatHref={(matchId) => `${base}/matches/${encodeURIComponent(matchId)}`}
              onHold={setStickerHold}
              outcomes={outcomes[flash.id] ?? NO_OUTCOMES}
              onOutcome={keepOutcome}
              onGone={() => dispatch({ t: 'gone', id: flash.id })}
              announce={setStatus}
            />
          ) : null}

          {state.phase === 'loading' ? <p className={styles.status}>{t('loading')}</p> : null}

          {state.phase === 'card' && person ? (
            <div className={styles.card}>
              <PhotoAvatar
                locale={locale}
                photoId={person.photoId}
                name={authorName}
                blur={blur}
                size="6rem"
                className={styles.cardAvatar}
              />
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
              <Button
                ref={openRef}
                onDark
                aria-disabled={guarded}
                aria-describedby="flash-card-notice"
                onClick={pressOpen}
                onKeyDown={ignoreRepeat}
              >
                {t('open')}
              </Button>
              <Button variant="secondary" onDark onClick={() => dispatch({ t: 'skip' })}>
                {t('skip')}
              </Button>
            </div>
          ) : null}

          {state.phase === 'gate' && person ? (
            <div className={styles.card}>
              <PhotoAvatar
                locale={locale}
                photoId={person.photoId}
                name={authorName}
                blur={blur}
                size="6rem"
                className={styles.cardAvatar}
              />
              <h1 className={styles.cardName}>{authorName}</h1>
              <p id="flash-gate-notice" className={styles.warning} role="note">
                {t('onceWarning')}
              </p>
              <Button
                ref={openRef}
                onDark
                aria-disabled={guarded}
                aria-describedby="flash-gate-notice"
                onClick={pressOpen}
                onKeyDown={ignoreRepeat}
              >
                {t('open')}
              </Button>
              <Button variant="secondary" onDark onClick={() => dispatch({ t: 'skip' })}>
                {t('skip')}
              </Button>
            </div>
          ) : null}

          {state.phase === 'error' ? (
            <div className={styles.card}>
              <p className={styles.errorText} role="alert">
                {message ?? (person?.mine ? t('ownImageError') : t('imageError'))}
              </p>
              <Button onDark onClick={() => dispatch({ t: 'retry' })}>
                {t('retry')}
              </Button>
            </div>
          ) : null}

          {state.phase === 'limit' ? (
            <div className={styles.card}>
              <p className={styles.errorText} role="alert">
                {message ?? t('waitAMinute')}
              </p>
              <Button onDark onClick={() => dispatch({ t: 'retry' })}>
                {t('retry')}
              </Button>
              <Button href={backHref} external variant="secondary" onDark>
                {t('backHome')}
              </Button>
            </div>
          ) : null}
        </div>
      </div>

      {/* oxlint-enable jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/no-noninteractive-tabindex, jsx-a11y/prefer-tag-over-role */}
      <div ref={chromeRef} className={styles.chrome}>
        <div className={styles.top}>
          {person && state.phase !== 'limit' ? (
            <div
              className={styles.bars}
              data-density={barDensity(
                person.flashes.filter((f) => !state.removed.includes(f.id)).length,
              )}
              aria-hidden="true"
            >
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
                <PhotoAvatar
                  locale={locale}
                  photoId={person.photoId}
                  name={authorName}
                  blur={blur}
                  size="2rem"
                />
                <div className={styles.whoText}>
                  <span className={styles.name}>
                    {authorName}
                    {person.verified ? <VerifiedBadge label={tv('verified')} /> : null}
                    {person.fromMatch ? (
                      <span className={styles.pill}>{t('matchBadge')}</span>
                    ) : null}
                  </span>
                  {age ? <span className={styles.age}>{age}</span> : null}
                </div>
              </div>
            ) : null}
            <div className={styles.actions}>
              {/* Holding the screen and Space pause too, and the live region says each step: this
                  control is for keyboards and screen readers, and shows only while focused. */}
              <Button
                variant="ghost"
                iconOnly
                onDark
                className={styles.hiddenPause}
                aria-label={state.paused ? t('play') : t('pause')}
                onClick={() => dispatch({ t: 'togglePause' })}
              >
                <Icon name={state.paused ? 'play' : 'pause'} size="lg" />
              </Button>
              <Button
                variant="ghost"
                iconOnly
                onDark
                aria-label={t('more')}
                ref={moreRef}
                aria-haspopup="dialog"
                aria-expanded={panel !== 'none' && panel !== 'activity'}
                onClick={() => {
                  if (panel === 'none') {
                    setTarget(flash?.id ?? null);
                    setPanel('menu');
                  } else {
                    setPanel('none');
                  }
                }}
              >
                <Icon name="more" size="lg" />
              </Button>
              <Button
                href={backHref}
                external
                variant="ghost"
                iconOnly
                onDark
                aria-label={t('close')}
              >
                <Icon name="close" size="lg" />
              </Button>
            </div>
          </div>
        </div>

        <div className={styles.bottom}>
          {person?.mine && state.phase !== 'limit' && state.phase !== 'end' ? (
            <div className={styles.ownBar}>
              {/* The archive keeps no views and no list: there is no activity control there. */}
              {ownFlashId ? (
                <button
                  ref={activityRef}
                  type="button"
                  className={styles.activity}
                  aria-haspopup="dialog"
                  aria-expanded={panel === 'activity'}
                  aria-label={t('activityLabel', { count: ownViewers?.total ?? 0 })}
                  onClick={openActivity}
                >
                  <span className={styles.stack} aria-hidden="true">
                    {(ownViewers?.items ?? []).slice(0, 3).map((row) => (
                      <PhotoAvatar
                        key={row.ref}
                        locale={locale}
                        photoId={row.photoId}
                        name={row.nickname}
                        blur={blur}
                        size="1.75rem"
                        className={styles.stacked}
                      />
                    ))}
                  </span>
                  <span className={styles.activityText} aria-hidden="true">
                    {t('activity')}
                    {ownViewers ? (
                      <span className={styles.activityCount}>{ownViewers.total}</span>
                    ) : null}
                  </span>
                </button>
              ) : null}
              {/* The place of "Highlight" (Destacados), the right end of the bar: a heart in a
                  circle and its label. Not on an ONCE Flash, not before the new rules are accepted. */}
              {mayHighlight ? (
                <button
                  ref={highlightRef}
                  type="button"
                  className={styles.highlightButton}
                  aria-haspopup="dialog"
                  aria-expanded={panel === 'highlight'}
                  aria-label={th('buttonLabel')}
                  onClick={openHighlight}
                >
                  <span className={styles.highlightIcon} aria-hidden="true">
                    <Icon name="heart" size="lg" />
                  </span>
                  <span aria-hidden="true">{th('button')}</span>
                </button>
              ) : null}
            </div>
          ) : null}

          {highlightSource && state.phase !== 'limit' && state.phase !== 'end' ? (
            <p className={styles.highlightNote}>{th('nobodyTold')}</p>
          ) : null}

          {reportable && !person?.mine && !highlightSource ? (
            <div
              ref={composeRef}
              className={styles.compose}
              onFocus={() => setBarFocus(true)}
              onBlur={(event) => {
                if (!composeRef.current?.contains(event.relatedTarget as Node | null)) {
                  setBarFocus(false);
                }
              }}
            >
              {matchId ? (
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
                  {replyText.trim() ? (
                    <Button type="submit" size="sm" onDark disabled={pending}>
                      {t('replySend')}
                    </Button>
                  ) : null}
                </form>
              ) : null}
              <button
                type="button"
                className={`${styles.heart} ${myReaction === 'HEART' ? styles.heartOn : ''}`}
                aria-pressed={myReaction === 'HEART'}
                aria-label={tr('HEART')}
                disabled={pending}
                onClick={() => {
                  setPickerOpen(true);
                  react('HEART');
                }}
              >
                <Icon name={myReaction === 'HEART' ? 'heartFilled' : 'heart'} size="lg" />
              </button>
              {barFocus || pickerOpen || replyText ? (
                <div className={styles.picker}>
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
            </div>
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

        <div className={styles.sheetHost}>
          {panel === 'highlight' && person?.mine && target ? (
            <dialog
              open
              className={`${styles.sheet} ${styles.pickerSheet}`}
              aria-labelledby="flash-highlight-title"
              data-panel="highlight"
            >
              <HighlightPicker
                locale={locale}
                flashIds={[target]}
                fileHref={(id) =>
                  inArchive
                    ? `${base}/archive-file/${encodeURIComponent(id)}`
                    : `${ownFileBaseHref}/${encodeURIComponent(id)}`
                }
                coverHref={(id) => `${base}/highlight-cover/${encodeURIComponent(id)}`}
                headingId="flash-highlight-title"
                onClose={closePanel}
                onTermsNeeded={() => {
                  setTermsNeeded(true);
                  setPanel('none');
                  setNote(noteOf(target, { error: th('errors.terms') }));
                }}
                onDone={(message) => {
                  setPanel('none');
                  setNote(noteOf(target, { feedback: message }));
                  setStatus(message);
                }}
              />
            </dialog>
          ) : null}

          {panel !== 'none' && panel !== 'activity' && panel !== 'highlight' && person ? (
            <dialog open className={styles.sheet} aria-label={t('more')} data-panel={panel}>
              {panel === 'menu' && person.mine ? (
                <div className={styles.sheetActions}>
                  <Button variant="danger" onClick={() => setPanel('delete')}>
                    {t('delete')}
                  </Button>
                  <Button variant="secondary" onClick={closePanel}>
                    {t('cancel')}
                  </Button>
                </div>
              ) : null}
              {panel === 'delete' ? (
                <>
                  <p className={styles.sheetText}>
                    {inArchive ? th('deleteArchiveConfirm') : t('deleteConfirm')}
                  </p>
                  <div className={styles.sheetActions}>
                    <Button variant="danger" disabled={pending} onClick={deleteOwn}>
                      {t('deleteYes')}
                    </Button>
                    <Button variant="secondary" disabled={pending} onClick={closePanel}>
                      {t('cancel')}
                    </Button>
                  </div>
                </>
              ) : null}
              {panel === 'menu' && !person.mine ? (
                <>
                  <p className={styles.sheetText}>
                    {highlightSource ? th('nobodyTold') : t('cardNotice', { nickname: authorName })}
                  </p>
                  <div className={styles.sheetActions}>
                    {reportable ? (
                      <>
                        <Button variant="secondary" onClick={() => setPanel('report')}>
                          {t('report')}
                        </Button>
                        <Button variant="secondary" onClick={() => setPanel('block')}>
                          {t('block')}
                        </Button>
                      </>
                    ) : null}
                    <Button variant="secondary" onClick={closePanel}>
                      {t('cancel')}
                    </Button>
                  </div>
                </>
              ) : null}
              {panel === 'report' ? (
                <>
                  {reportRef ? (
                    <p className={styles.sheetText}>{t('reference', { ref: reportRef })}</p>
                  ) : null}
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
                    <Button variant="danger" disabled={pending} onClick={block}>
                      {t('blockYes')}
                    </Button>
                    <Button variant="secondary" disabled={pending} onClick={closePanel}>
                      {t('cancel')}
                    </Button>
                  </div>
                </>
              ) : null}
            </dialog>
          ) : null}

          {panel === 'activity' && person?.mine ? (
            <dialog
              open
              className={`${styles.sheet} ${styles.activitySheet}`}
              aria-labelledby="flash-activity-title"
              data-panel="activity"
            >
              {/* The handle: a swipe down on it closes the sheet (the close button and Escape do too). */}
              <div
                className={styles.grab}
                onPointerDown={grabDown}
                onPointerUp={grabUp}
                onPointerCancel={() => {
                  grab.current = null;
                }}
              >
                <span className={styles.grabBar} aria-hidden="true" />
              </div>
              <div className={styles.sheetHead}>
                <div className={styles.sheetHeadText}>
                  <h2
                    id="flash-activity-title"
                    ref={sheetTitleRef}
                    tabIndex={-1}
                    className={styles.sheetTitle}
                  >
                    <Icon name="eye" />
                    {t('activity')}
                  </h2>
                  {ownViewers ? (
                    <p className={styles.sheetCount}>{t('seenBy', { count: ownViewers.total })}</p>
                  ) : null}
                </div>
                <Button
                  variant="ghost"
                  iconOnly
                  onDark
                  aria-label={t('activityClose')}
                  onClick={closePanel}
                >
                  <Icon name="close" size="lg" />
                </Button>
              </div>
              {sheetError ? (
                <p className={styles.errorBar} role="alert">
                  {sheetError}
                </p>
              ) : null}
              {ownViewers?.refreshFailed && ownViewers.items.length > 0 ? (
                <output className={styles.sheetNote}>{tw('loadError')}</output>
              ) : null}
              {ownViewers === null ? (
                <p className={styles.sheetNote}>{t('loading')}</p>
              ) : ownViewers.failed && ownViewers.items.length === 0 ? (
                <p className={styles.sheetNote} role="alert">
                  {tw('loadError')}
                </p>
              ) : ownViewers.items.length === 0 ? (
                <p className={styles.sheetNote}>{tw('empty')}</p>
              ) : (
                <ul className={styles.rows}>
                  {ownViewers.items.map((row) => (
                    <li key={row.ref} className={styles.row}>
                      <PhotoAvatar
                        locale={locale}
                        photoId={row.photoId}
                        name={row.nickname}
                        blur={blur}
                        size="2.5rem"
                      />
                      <div className={styles.rowText}>
                        <span className={styles.rowName}>@{row.nickname}</span>
                        {row.reaction ? (
                          <span className={styles.rowReaction}>
                            <span aria-hidden="true">{REACTION_EMOJI[row.reaction]}</span>{' '}
                            {tw('reaction', { kind: tw(`reactions.${row.reaction}`) })}
                          </span>
                        ) : null}
                      </div>
                      {menuRow === row.ref ? null : (
                        <Button
                          variant="ghost"
                          iconOnly
                          onDark
                          aria-label={t('rowMore', { name: row.nickname })}
                          aria-expanded="false"
                          data-focus={`${row.ref}:more`}
                          onClick={() => {
                            moveFocusTo(`${row.ref}:block`);
                            setMenuRow(row.ref);
                            setAsking(null);
                          }}
                        >
                          <Icon name="more" size="lg" />
                        </Button>
                      )}
                      {menuRow === row.ref && asking !== row.ref ? (
                        <div className={styles.sheetActions}>
                          <Button
                            variant="secondary"
                            size="sm"
                            onDark
                            aria-label={tw('blockLabel', { name: row.nickname })}
                            data-focus={`${row.ref}:block`}
                            onClick={() => {
                              moveFocusTo(`${row.ref}:yes`);
                              setAsking(row.ref);
                            }}
                          >
                            {tw('block')}
                          </Button>
                          <Button
                            variant="secondary"
                            size="sm"
                            onDark
                            onClick={() => {
                              moveFocusTo(`${row.ref}:more`);
                              setMenuRow(null);
                            }}
                          >
                            {tw('cancel')}
                          </Button>
                        </div>
                      ) : null}
                      {asking === row.ref ? (
                        <div className={styles.rowConfirm}>
                          <p className={styles.rowQuestion}>
                            {tw('blockQuestion', { name: row.nickname })}
                          </p>
                          <div className={styles.sheetActions}>
                            <Button
                              variant="danger"
                              disabled={blocking !== null}
                              data-focus={`${row.ref}:yes`}
                              onClick={() => blockViewer(row)}
                            >
                              {blocking === row.ref ? tw('blocking') : tw('blockYes')}
                            </Button>
                            <Button
                              variant="secondary"
                              size="sm"
                              onDark
                              disabled={blocking !== null}
                              onClick={() => {
                                moveFocusTo(`${row.ref}:more`);
                                setAsking(null);
                                setMenuRow(null);
                              }}
                            >
                              {tw('cancel')}
                            </Button>
                          </div>
                        </div>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
              {ownViewers &&
              ownViewers.total > ownViewers.items.length &&
              ownViewers.pages < SHEET_MAX_PAGES ? (
                <Button
                  variant="secondary"
                  size="sm"
                  onDark
                  aria-label={tw('moreLabel')}
                  onClick={seeMore}
                >
                  {tw('more')}
                </Button>
              ) : null}
              {ownFlashId ? (
                <AnswersSection
                  key={ownFlashId}
                  locale={locale}
                  flashId={ownFlashId}
                  hidden={state.hidden}
                  onBlocked={() => void loadViewers(ownFlashId, 1)}
                  announce={setStatus}
                />
              ) : null}
            </dialog>
          ) : null}
        </div>
      </div>

      <output className="visually-hidden" aria-live="polite">
        {status ?? feedback ?? announced}
      </output>
    </section>
  );
}
