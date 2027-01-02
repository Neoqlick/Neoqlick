'use client';

import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  initialView,
  type CropView,
  cropOf,
  cropField,
  FLASH_CROP,
  maxZoomFor,
} from '@/lib/photo-crop';
import { blockOf } from '@/lib/flash-composer/blocks';
import {
  bakedOf,
  DEFAULT_TEXT_STYLE,
  placeOf,
  type TextStyle,
} from '@/lib/flash-composer/elements';
import { altFromElements, buildStickers } from '@/lib/flash-composer/stickers';
import { DEFAULT_BRUSH, type Brush } from '@/lib/flash-composer/strokes';
import type { FlashFilter } from '@/lib/flash-composer/filters';
import { renderOverlay } from '@/lib/flash-composer/overlay';
import {
  browserEnv,
  canDrawOverlay,
  createMeasurer,
  readFamilies,
} from '@/lib/flash-composer/overlay-canvas';
import type { OverlayNote } from '@/lib/flash-composer/overlay-note';
import { buildTexts } from '@/lib/flash-composer/texts';
import { hasWork, type Step } from '@/lib/flash-composer/dirty';
import { unwind } from '@/lib/flash-composer/history';
import {
  ALT_TEXT_MAX,
  OVERLAY_HEIGHT,
  OVERLAY_WIDTH,
  RECHECK_MS,
} from '@/lib/flash-composer/limits';
import {
  adoptPhoto,
  PhotoError,
  preparePhoto,
  readbackWorks,
  releasePhoto,
  type PhotoFailure,
  type PreparedPhoto,
} from '@/lib/flash-composer/photo-io';
import {
  buildFlashForm,
  codePoints,
  publishedBy,
  sendFlash,
  type PublishChoice,
  type UploadResult,
} from '@/lib/flash-composer/upload';
import { publishRefusal, type FlashAudience, type FlashMode } from '@/lib/swipe-flash';
import { boxOf, tokenExpired } from '@/lib/swipe-places';
import { leavesPage } from '@/lib/form-dirty';
import { CameraStep } from './CameraStep';
import styles from './Composer.module.css';
import { DiscardDialog } from './DiscardDialog';
import { EditorStep } from './EditorStep';
import { FlashPreview } from './FlashPreview';
import { type PlaceLookups } from './PlacePicker';
import { ShareStep, type SendState } from './ShareStep';
import { useElementHistory } from './useElementHistory';

type FlashComposerProps = {
  /** Where the upload goes (`flashUploadPath`). */
  uploadPath: string;
  /** Where each exit lands (host-aware, built by the page). */
  deckHref: string;
  /** Where a Flash's viewer is, without the id (a function cannot cross from the server). */
  viewerBase: string;
  completeHref: string;
  /** The author's Flashes, for the check after a lost answer. */
  listMine: () => Promise<{ id: string; expiresAt: string }[] | null>;
  /** The people the author has a match with, by name, for a mention (null: could not be read). */
  listMatches: () => Promise<string[] | null>;
  /** The Location sticker's lookups: Server Actions, so the browser never calls the API. */
  places: PlaceLookups;
};

const STEP_INDEX: Record<Step, number> = { camera: 0, editor: 1, share: 2 };

/** The Flash composer: the camera, the editor and the share step in one full-screen layer. */
export function FlashComposer({
  uploadPath,
  deckHref,
  viewerBase,
  completeHref,
  listMine,
  listMatches,
  places,
}: FlashComposerProps) {
  const t = useTranslations('FlashComposer');
  const root = useRef<HTMLDialogElement>(null);
  const [step, showStep] = useState<Step>('camera');
  const [photo, setPhoto] = useState<PreparedPhoto | null>(null);
  const [view, setView] = useState<CropView>(initialView);
  const [filter, setFilter] = useState<FlashFilter>('NONE');
  // Whom the last press was for: a retry goes to the same people.
  const [audience, setAudience] = useState<FlashAudience>('DECK');
  const [mode, setMode] = useState<FlashMode>('WINDOW');
  // The description is the person's once they type in it; until then it follows the text boxes.
  const [altTyped, setAltTyped] = useState<string | null>(null);
  const [textStyle, setTextStyle] = useState<TextStyle>(DEFAULT_TEXT_STYLE);
  const [brush, setBrush] = useState<Brush>(DEFAULT_BRUSH);
  const [note, setNote] = useState<OverlayNote | null>(null);
  const elements = useElementHistory();
  const escape = useRef<(() => boolean) | null>(null);
  const [failure, setFailure] = useState<PhotoFailure | null>(null);
  const [busy, setBusy] = useState(false);
  const [readable, setReadable] = useState(true);
  const [send, setSend] = useState<SendState>({ phase: 'idle' });
  const sendRef = useRef(send);
  sendRef.current = send;
  const [intent, setIntent] = useState<'leave' | 'retake' | null>(null);
  // Every announcement is a new node of the live region: the same words said again (a meter that
  // goes full, over, full) are read again, which setting the same text twice would not do.
  const [announcement, setAnnouncement] = useState({ text: '', count: 0 });
  // A new step starts with an empty live region: what the last one said is not heard again.
  const setStep = useCallback((next: Step) => {
    showStep(next);
    setAnnouncement((now) => ({ text: '', count: now.count + 1 }));
  }, []);
  const stepRef = useRef(step);
  stepRef.current = step;
  const photoRef = useRef(photo);
  photoRef.current = photo;
  // The composer's history entries (0 camera, 1 editor, 2 share) and whether it is leaving.
  const leaving = useRef(false);
  const quiet = useRef(false);
  const cancel = useRef<(() => void) | null>(null);
  const pendingHref = useRef<string | null>(null);
  const picking = useRef(0);
  // One upload at a time: set from the press to the answer (or the end of the look-up).
  const inFlight = useRef(false);
  // The body of the upload is out and what happened is not known yet: the Flash may be published,
  // so the person cannot leave the step (nothing can be undone) until the answer comes.
  const bodyOut = useRef(false);
  // The person left, or the composer is gone: whatever was waiting sends nothing and goes nowhere.
  const abandoned = useRef(false);

  const announce = useCallback(
    (text: string) => setAnnouncement((now) => ({ text, count: now.count + 1 })),
    [],
  );
  const texts = buildTexts(elements.elements);
  // What the overlay draws: text, emoji, time and the drawing. The interactive stickers are data.
  const drawn = bakedOf(elements.elements).length > 0 || elements.strokes.length > 0;
  const alt = altTyped ?? altFromElements(elements.elements);

  const unwindEnv = useCallback(
    () => ({
      history: window.history,
      addPopstate: (listener: () => void) => {
        window.addEventListener('popstate', listener);
        return () => window.removeEventListener('popstate', listener);
      },
      setTimer: (callback: () => void, ms: number) => {
        const timer = window.setTimeout(callback, ms);
        return () => window.clearTimeout(timer);
      },
    }),
    [],
  );

  /** Leaves for good: undoes the composer's entries, then goes there as a full load. */
  const leave = useCallback(
    (href: string, replace: boolean) => {
      leaving.current = true;
      abandoned.current = true;
      cancel.current?.();
      unwind(STEP_INDEX[stepRef.current], unwindEnv(), () => {
        releasePhoto(photoRef.current);
        if (replace) window.location.replace(href);
        else window.location.assign(href);
      });
    },
    [unwindEnv],
  );

  function push(index: number) {
    window.history.pushState({ ...window.history.state, flash: index }, '');
  }

  /** Puts back the entries between where Back landed and the step the person stays on. */
  function restore(from: number, to: number) {
    for (let index = from + 1; index <= to; index += 1) push(index);
  }

  /** The person asked to leave while the Flash may be being published: says what is awaited. */
  const stay = useCallback(
    () => announce(t(sendRef.current.phase === 'checking' ? 'share.checking' : 'share.processing')),
    [announce, t],
  );

  function go(next: Step) {
    setStep(next);
    push(STEP_INDEX[next]);
  }

  // Back and Forward: the entry's own index says where the person went.
  useEffect(() => {
    const onPop = () => {
      if (leaving.current || quiet.current) return;
      const target = Number((window.history.state as { flash?: number } | null)?.flash ?? 0);
      const here = STEP_INDEX[stepRef.current];
      if (target === here) return;
      if (target > here) {
        // Forward to a step that has no photo any more: back to where the person was.
        if (!photoRef.current) window.history.go(-(target - here));
        else setStep(target === 2 ? 'share' : 'editor');
        return;
      }
      if (bodyOut.current) {
        restore(target, here);
        stay();
        return;
      }
      if (target === 1 && here === 2) {
        // Until the body is out Back cancels it.
        cancel.current?.();
        setSend({ phase: 'idle' });
        setStep('editor');
        return;
      }
      // Back out of the editor: it holds a photo, so ask before it is lost.
      if (here >= 1 && photoRef.current) {
        restore(target, here);
        setIntent('leave');
      }
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [setStep, stay]);

  // Closing the tab or reloading with a photo: the browser's own question, never when leaving.
  useEffect(() => {
    const onUnload = (event: BeforeUnloadEvent) => {
      if (leaving.current || !hasWork(stepRef.current)) return;
      event.preventDefault();
      event.returnValue = '';
    };
    // A link outside the composer (the header under it, a keyboard user's Tab): the same question.
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || leaving.current) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      if (!hasWork(stepRef.current)) return;
      const anchor = (event.target as Element | null)?.closest?.(
        'a[href]',
      ) as HTMLAnchorElement | null;
      if (!anchor || root.current?.contains(anchor) || !leavesPage(anchor, window.location)) return;
      event.preventDefault();
      event.stopPropagation();
      if (bodyOut.current) return stay();
      pendingHref.current = anchor.href;
      setIntent('leave');
    };
    window.addEventListener('beforeunload', onUnload);
    document.addEventListener('click', onClick, true);
    return () => {
      window.removeEventListener('beforeunload', onUnload);
      document.removeEventListener('click', onClick, true);
    };
  }, [stay]);

  // Nothing outlives the page: the photo's address is freed when the composer goes.
  useEffect(() => {
    abandoned.current = false;
    return () => {
      abandoned.current = true;
      cancel.current?.();
      releasePhoto(photoRef.current);
    };
  }, []);

  async function take(make: () => Promise<PreparedPhoto>) {
    const mine = ++picking.current;
    // Asked in answer to a tap (never during render): the editor shows it once there is a photo.
    setReadable(readbackWorks());
    setFailure(null);
    setBusy(true);
    try {
      const next = await make();
      if (abandoned.current || mine !== picking.current) {
        releasePhoto(next);
        return;
      }
      releasePhoto(photoRef.current);
      setPhoto(next);
      setView(initialView());
      setFilter('NONE');
      setMode('WINDOW');
      setAltTyped(null);
      elements.reset();
      setNote(null);
      setSend({ phase: 'idle' });
      go('editor');
    } catch (error) {
      if (mine === picking.current) {
        setFailure(error instanceof PhotoError ? error.reason : 'unreadable');
      }
    } finally {
      if (mine === picking.current) setBusy(false);
    }
  }

  /** Back to the camera, with the photo and the edits gone. */
  function reset() {
    quiet.current = true;
    unwind(STEP_INDEX[stepRef.current], unwindEnv(), () => {
      quiet.current = false;
      releasePhoto(photoRef.current);
      setPhoto(null);
      setMode('WINDOW');
      elements.reset();
      setAltTyped(null);
      setNote(null);
      setSend({ phase: 'idle' });
      setStep('camera');
    });
  }

  const edited =
    filter !== 'NONE' ||
    drawn ||
    elements.elements.length > 0 ||
    mode !== 'WINDOW' ||
    (altTyped ?? '') !== '' ||
    view.zoom !== 1 ||
    view.cx !== 0.5 ||
    view.cy !== 0.5;

  function close() {
    if (bodyOut.current) return stay();
    if (hasWork(step)) setIntent('leave');
    else leave(deckHref, false);
  }

  function discard() {
    const asked = intent;
    setIntent(null);
    // The question was open when the body went out: too late to discard.
    if (bodyOut.current) {
      pendingHref.current = null;
      return stay();
    }
    if (asked === 'retake') return reset();
    const href = pendingHref.current ?? deckHref;
    pendingHref.current = null;
    leave(href, false);
  }

  function keep() {
    pendingHref.current = null;
    setIntent(null);
  }

  function finished(id: string) {
    announce(t('share.published'));
    leave(`${viewerBase}/${id}`, true);
  }

  /** What each refusal asks of the person: its text, a link, a wait, a retry, the field to fix. */
  function refused(result: Extract<UploadResult, { kind: 'refused' }>) {
    if (result.status === 401) {
      return setSend({
        phase: 'error',
        key: 'sessionEnded',
        link: 'signIn',
        waitSeconds: null,
        retry: true,
        field: null,
      });
    }
    const why = publishRefusal(result.status, result.code);
    if (why === 'accountIncomplete') return leave(completeHref, false);
    const wait =
      why === 'flashBusy'
        ? (result.retryAfter ?? 5)
        : why === 'slowDown'
          ? (result.retryAfter ?? 60)
          : null;
    const retry = ![
      'suspended',
      'cannotPublish',
      'diskFull',
      'removedImage',
      'notImage',
      'cropTooSmall',
      'overlayInvalid',
      'textsInvalid',
      'stickersInvalid',
      'mentionInvalid',
      'placeInvalid',
    ].includes(why);
    setSend({
      phase: 'error',
      key: why,
      link: why === 'rulesChanged' ? 'rules' : null,
      waitSeconds: wait,
      retry,
      field: why === 'altTextInvalid' || why === 'contactSharing' ? 'alt' : null,
    });
  }

  async function lookForIt(shareTime: number) {
    setSend({ phase: 'checking' });
    for (const delay of [0, RECHECK_MS]) {
      if (delay) await new Promise((resolve) => window.setTimeout(resolve, delay));
      if (abandoned.current) return;
      const mine = await listMine().catch(() => null);
      if (abandoned.current) return;
      const found = mine ? publishedBy(mine, shareTime) : undefined;
      if (found) return finished(found.id);
    }
    inFlight.current = false;
    bodyOut.current = false;
    setSend({
      phase: 'error',
      key: 'notPublished',
      link: null,
      waitSeconds: null,
      retry: true,
      field: null,
    });
  }

  async function refreshThenShare(to: FlashAudience) {
    let stopped = false;
    bodyOut.current = false;
    cancel.current = () => {
      stopped = true;
      cancel.current = null;
      inFlight.current = false;
      setSend({ phase: 'idle' });
    };
    setSend({ phase: 'sending', fraction: 0, sent: false });
    await listMine().catch(() => null);
    if (stopped || abandoned.current) return;
    cancel.current = null;
    await share(to, true);
  }

  async function share(to: FlashAudience, retriedSession = false) {
    // A second tap in the same instant finds the ref set, whatever the screen has caught up with.
    if (!photo || (inFlight.current && !retriedSession)) return;
    // Never cut for the person: a description over the limit is refused, and the step says so.
    if (codePoints(alt) > ALT_TEXT_MAX) return;
    inFlight.current = true;
    setAudience(to);
    const shareTime = Date.now();
    const placed = placeOf(elements.elements);
    if (placed && tokenExpired(placed.choice, shareTime)) {
      // The API would refuse it after the photo was sent: it is not sent, and the person is told.
      inFlight.current = false;
      return setSend({
        phase: 'error',
        key: 'placeInvalid',
        link: null,
        waitSeconds: null,
        retry: false,
        field: null,
      });
    }
    let place: PublishChoice['place'] = null;
    setSend({ phase: 'sending', fraction: 0, sent: false });
    // The overlay is drawn now, at the full size, each time: it is never kept between attempts.
    let overlay: Blob | null = null;
    if (drawn) {
      let stopped = false;
      cancel.current = () => {
        stopped = true;
      };
      const layer = root.current;
      const families = layer ? readFamilies(layer) : null;
      const measure = families ? createMeasurer(families) : null;
      const result =
        families && measure && canDrawOverlay()
          ? await renderOverlay(elements.elements, browserEnv(families, measure), elements.strokes)
          : ({ kind: 'failed' } as const);
      cancel.current = null;
      if (abandoned.current) return;
      if (stopped) {
        inFlight.current = false;
        return setSend({ phase: 'idle' });
      }
      if (result.kind === 'over' || result.kind === 'tooBig' || result.kind === 'failed') {
        // Nothing was sent: back to the editor, which says what to change.
        inFlight.current = false;
        setNote({ kind: result.kind, edit: elements.picture });
        setSend({ phase: 'idle' });
        window.history.back();
        return;
      }
      if (result.kind === 'ok') overlay = result.blob;
      // The box is the pill as it was drawn, measured with the same faces as the overlay.
      if (placed) {
        place = {
          choice: placed.choice,
          box: boxOf(placed, blockOf(placed, measure!), {
            width: OVERLAY_WIDTH,
            height: OVERLAY_HEIGHT,
          }),
        };
      }
    }
    const maxZoom = maxZoomFor(photo.size, photo.size, FLASH_CROP);
    const form = buildFlashForm(photo.blob, {
      viewMode: mode,
      audience: to,
      filter,
      crop: cropField(cropOf(view, photo.size, maxZoom, FLASH_CROP)),
      altText: alt,
      overlay,
      texts: overlay ? texts : [],
      stickers: buildStickers(elements.elements),
      place,
    });
    const upload = sendFlash(uploadPath, form, {
      onProgress: (fraction) =>
        setSend((now) => (now.phase === 'sending' && !now.sent ? { ...now, fraction } : now)),
      onSent: () => {
        bodyOut.current = true;
        // A question left open would offer what can no longer be done.
        pendingHref.current = null;
        setIntent(null);
        setSend({ phase: 'sending', fraction: 1, sent: true });
      },
    });
    cancel.current = upload.cancel;
    void upload.done.then((result) => {
      cancel.current = null;
      if (abandoned.current) return;
      if (result.kind === 'ok') return finished(result.id);
      if (result.kind === 'refused' && result.status === 401 && !retriedSession) {
        // Nothing was stored. A call to the page refreshes the session (the proxy does it there),
        // then the upload goes once more; a second 401 is told to the person. Meanwhile the person
        // can cancel or leave, as before the body was out.
        return void refreshThenShare(to);
      }
      if (result.kind === 'lost') return void lookForIt(shareTime);
      inFlight.current = false;
      bodyOut.current = false;
      if (result.kind === 'aborted') return setSend({ phase: 'idle' });
      if (result.kind === 'refused') return refused(result);
      setSend({
        phase: 'error',
        key: 'uploadFailed',
        link: null,
        waitSeconds: null,
        retry: true,
        field: null,
      });
    });
  }

  // The wait after a busy server: a visible count, never an automatic retry.
  useEffect(() => {
    if (send.phase !== 'error' || !send.waitSeconds) return;
    const timer = window.setTimeout(
      () => setSend({ ...send, waitSeconds: send.waitSeconds! - 1 || null }),
      1000,
    );
    return () => window.clearTimeout(timer);
  }, [send]);

  // The composer is a modal dialog: the page under it is inert, so a screen reader's cursor and
  // the Tab key cannot reach it. It is server-rendered open (the page works before scripts load).
  useEffect(() => {
    const layer = root.current;
    if (!layer || typeof layer.showModal !== 'function') return;
    layer.removeAttribute('open');
    layer.showModal();
    return () => {
      if (layer.open) layer.close();
    };
  }, []);

  // Tab stays inside the layer: it covers the page, so nothing under it is reachable.
  useEffect(() => {
    const trap = (event: KeyboardEvent) => {
      const layer = root.current;
      if (event.key !== 'Tab' || !layer || layer.querySelector('dialog[open]')) return;
      const items = [
        ...layer.querySelectorAll<HTMLElement>(
          'a[href],button:not([disabled]),input:not([disabled]):not([tabindex="-1"]),textarea:not([disabled]),[tabindex="0"]',
        ),
      ].filter(
        (element) =>
          !element.closest('[inert]') &&
          (element.offsetParent !== null || element === document.activeElement),
      );
      const first = items[0];
      const last = items[items.length - 1];
      if (!first || !last) return;
      const at = document.activeElement;
      if (!layer.contains(at)) {
        event.preventDefault();
        first.focus();
      } else if (event.shiftKey && at === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && at === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', trap);
    return () => document.removeEventListener('keydown', trap);
  }, []);

  return (
    <dialog
      ref={root}
      open
      className={styles.root}
      data-night-layer
      data-tabbar-hidden
      aria-label={t('title')}
      onClose={(event) => {
        // Chrome lets a repeated Escape close a dialog whose `cancel` was prevented: the layer is
        // never closed by the browser. Unless the composer is leaving, it is modal again at once
        // and the person is asked, as the close button asks.
        // (React brings a sheet's own `close` and `cancel` here too: those are not the layer's.)
        const layer = event.currentTarget;
        if (event.target !== layer) return;
        if (leaving.current || layer.open) return;
        if (typeof layer.showModal === 'function') layer.showModal();
        if (intent !== null) return;
        close();
      }}
      onCancel={(event) => {
        // Escape asks what the close button asks; the dialog is never closed by the browser.
        // With the question open, Escape answers it: Keep editing.
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        if (intent !== null) keep();
        else if (!escape.current?.()) close();
      }}
    >
      {step === 'camera' ? (
        <CameraStep
          active
          failure={failure}
          busy={busy}
          onClose={close}
          onCaptured={(blob) => void take(() => adoptPhoto(blob))}
          onPicked={(file) => void take(() => preparePhoto(file))}
        />
      ) : null}
      {step === 'editor' && photo ? (
        <EditorStep
          photo={photo}
          view={view}
          onView={setView}
          filter={filter}
          onFilter={setFilter}
          readable={readable}
          announce={announce}
          onClose={close}
          onRetake={() => (edited ? setIntent('retake') : reset())}
          onNext={() => go('share')}
          elements={elements}
          brush={brush}
          onBrush={setBrush}
          textStyle={textStyle}
          onTextStyle={setTextStyle}
          note={note}
          escapeRef={escape}
          listMatches={listMatches}
          places={places}
        />
      ) : null}
      {step === 'share' && photo ? (
        <ShareStep
          preview={(over) => (
            <FlashPreview
              photo={photo}
              view={view}
              filter={filter}
              readable={readable}
              elements={elements.elements}
              strokes={elements.strokes}
              label={t('editor.preview', { filter: t(`filters.${filter}`) })}
            >
              {over}
            </FlashPreview>
          )}
          audience={audience}
          mode={mode}
          alt={alt}
          onMode={setMode}
          onAlt={(value) => {
            setAltTyped(value);
            if (send.phase === 'error' && send.field === 'alt') setSend({ phase: 'idle' });
          }}
          state={send}
          onShare={(to) => void share(to)}
          onCancel={() => cancel.current?.()}
          onBack={() => window.history.back()}
          announce={announce}
        />
      ) : null}
      <DiscardDialog open={intent !== null} onKeep={keep} onDiscard={discard} />
      <output className="visually-hidden" aria-live="polite">
        <span key={announcement.count}>{announcement.text}</span>
      </output>
    </dialog>
  );
}
