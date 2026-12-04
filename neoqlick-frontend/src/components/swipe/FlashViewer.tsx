'use client';

import { useTranslations } from 'next-intl';
import {
  useActionState,
  useEffect,
  useRef,
  useState,
  useTransition,
  type CSSProperties,
} from 'react';
import {
  blockFlashAction,
  openFlashAction,
  reactFlashAction,
  replyFlashAction,
  reportFlashAction,
  type OpenFlashState,
} from '@/app/[locale]/swipe/flash/[id]/actions';
import { VerifiedBadge } from '@/components/ui/VerifiedBadge';
import type { SiteLocale } from '@/i18n/routing';
import type { ClosedFlash } from '@/lib/api/swipe-social';
import { photoFrame } from '@/lib/photo-frame';
import { REACTION_KINDS, type ReactionKind } from '@/lib/swipe-flash';
import { ReportForm } from './ReportForm';
import styles from './Flash.module.css';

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

/** Space kept under the photo, and the least height the frame is squeezed to, in pixels. */
const FRAME_BOTTOM_GAP = 12;
// On the smallest landscape phones the headers leave less than this, so the frame can end a
// little below the screen: an accepted trade (a photo under 160 px would be of no use).
const FRAME_MIN_HEIGHT = 160;

type FlashViewerProps = {
  locale: SiteLocale;
  /** The closed Flash metadata, or null when already gone (HTTP 404). */
  flash: ClosedFlash | null;
  /** Live match id when the author is a match (enables replying to the Flash). */
  matchId: string | null;
  /** Plain full-page back URL to the deck (`/{locale}/deck` or `/{locale}/swipe/deck`). */
  backHref: string;
  /** Base path for the single-use Flash image route (`/{locale}/flash-file` or `/{locale}/swipe/flash-file`). */
  fileBaseHref?: string;
  /** Base path for the author's own Flash image route (`/{locale}/flash-file/own` on the Swipe host). */
  ownFileBaseHref?: string;
  /** Direct chat link for a match (`/{locale}/matches/{id}` or `/{locale}/swipe/matches/{id}`). */
  chatHref?: string | null;
};

/**
 * Measures the room under what sits above the photo (the site header, the viewer's own) and
 * returns the height the frame may have, on every resize and when the toolbar of a phone comes
 * and goes. `active` is whatever is showing (null: nothing to fit).
 */
function useFrameFit(
  frameRef: React.RefObject<HTMLDivElement | null>,
  active: string | null,
  imageError: boolean,
): number | null {
  const [fit, setFit] = useState<number | null>(null);
  useEffect(() => {
    if (!active) return undefined;
    function measure() {
      const top = frameRef.current?.parentElement?.getBoundingClientRect().top;
      if (top === undefined) return;
      // A bar fixed to the bottom of the screen (Swipe's tab bar on a phone) covers what is under it.
      let bottom = window.innerHeight;
      for (const nav of document.querySelectorAll('nav')) {
        if (getComputedStyle(nav).position !== 'fixed') continue;
        const bar = nav.getBoundingClientRect();
        if (bar.top > window.innerHeight / 2) bottom = Math.min(bottom, bar.top);
      }
      const room = bottom - (top + window.scrollY) - FRAME_BOTTOM_GAP;
      setFit(Math.max(FRAME_MIN_HEIGHT, Math.floor(room)));
    }
    measure();
    window.addEventListener('resize', measure);
    window.visualViewport?.addEventListener('resize', measure);
    // A header that changes height with no resize of the window (a font that loads) measures again.
    let observer: ResizeObserver | undefined;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(measure);
      for (const header of document.querySelectorAll('header')) observer.observe(header);
      const own = frameRef.current?.closest('section')?.firstElementChild;
      if (own) observer.observe(own);
    }
    return () => {
      window.removeEventListener('resize', measure);
      window.visualViewport?.removeEventListener('resize', measure);
      observer?.disconnect();
    };
  }, [frameRef, active, imageError]);
  return fit;
}

/**
 * The dedicated Flash viewer page. The author of the Flash gets the author mode (their own file,
 * nothing recorded, no warning, no reactions); anyone else gets the viewer flow:
 * - Opens only after an explicit POST press (`openFlashAction`), working with or without JS.
 * - Drops the image on `pagehide` and resets to closed on back-forward cache (`pageshow.persisted`).
 * - Escape key and Close button return to Home; focus starts on Open.
 * - Never embeds ads or prefetched links.
 */
export function FlashViewer(props: FlashViewerProps) {
  if (props.flash?.mine) {
    return (
      <AuthorFlash
        flashId={props.flash.id}
        backHref={props.backHref}
        fileBaseHref={props.ownFileBaseHref ?? `/${props.locale}/swipe/flash-file/own`}
      />
    );
  }
  return <ViewerFlow {...props} />;
}

/**
 * The author looking at their own live Flash as the others see it. The image comes straight from
 * the own-file route: no `openFlashAction`, so nothing is recorded, no list entry, no ONCE spent.
 */
function AuthorFlash({
  flashId,
  backHref,
  fileBaseHref,
}: {
  flashId: string;
  backHref: string;
  fileBaseHref: string;
}) {
  const t = useTranslations('Swipe.flash.viewer');
  const [imageError, setImageError] = useState(false);
  const frameRef = useRef<HTMLDivElement>(null);
  const fit = useFrameFit(frameRef, flashId, imageError);
  const [dropped, setDropped] = useState(false);

  // As in the viewer: Escape leaves, and the image is dropped when the page is hidden or restored.
  useEffect(() => {
    function onPageHide() {
      setDropped(true);
    }
    function onPageShow(event: PageTransitionEvent) {
      if (event.persisted) {
        setDropped(true);
        window.location.reload();
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229) return;
      window.location.assign(backHref);
    }
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('pageshow', onPageShow);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('pageshow', onPageShow);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [backHref]);

  return (
    <section className={styles.viewerShell} aria-labelledby="flash-viewer-heading">
      <div className={styles.viewerHeader}>
        <a href={backHref} className={styles.backLink}>
          ← {t('back')}
        </a>
        <h1 id="flash-viewer-heading" className={styles.viewerAuthor}>
          <span className={styles.viewerAuthorName}>{t('ownTitle')}</span>
        </h1>
        <a href={backHref} className={styles.closeLink} aria-label={t('close')}>
          ✕
        </a>
      </div>
      <div className={styles.viewerShowing}>
        <div className={styles.viewerStageCol}>
          {imageError ? (
            <div className={styles.viewerCard}>
              <p className={styles.errorText} role="alert">
                {t('ownImageError')}
              </p>
              <a href={backHref} className={styles.primaryLink}>
                {t('backHome')}
              </a>
            </div>
          ) : (
            <>
              <div
                ref={frameRef}
                className={styles.viewerFrame}
                style={{
                  ...photoFrame(9, 16, 'var(--flash-photo-max, 68dvh)'),
                  ...(fit ? ({ '--flash-photo-max': `${fit}px` } as CSSProperties) : {}),
                }}
              >
                {dropped ? null : (
                  // The author's own Flash through our strict no-store BFF route
                  // oxlint-disable-next-line nextjs/no-img-element
                  <img
                    src={`${fileBaseHref}/${encodeURIComponent(flashId)}`}
                    alt={t('ownImageAlt')}
                    className={styles.viewerImage}
                    draggable={false}
                    onError={() => setImageError(true)}
                  />
                )}
              </div>
              <p className={styles.viewerText}>{t('ownCaption')}</p>
            </>
          )}
        </div>
      </div>
    </section>
  );
}

function ViewerFlow({
  locale,
  flash,
  matchId,
  backHref,
  fileBaseHref = `/${locale}/swipe/flash-file`,
  chatHref = matchId ? `/${locale}/swipe/matches/${matchId}` : null,
}: FlashViewerProps) {
  const t = useTranslations('Swipe.flash.viewer');
  const tv = useTranslations('Swipe');
  const tr = useTranslations('Swipe.flash.viewers.reactions');

  const boundOpen = openFlashAction.bind(null, locale, flash?.id ?? '');
  const [openState, openFormAction, opening] = useActionState<OpenFlashState, FormData>(boundOpen, {
    status: flash ? 'closed' : 'gone',
  });

  // Drops the rendered image on `pagehide` or bfcache restore (`pageshow` with `persisted`).
  const [dropped, setDropped] = useState(false);
  const [imageError, setImageError] = useState(false);
  const [reaction, setReaction] = useState<ReactionKind | null>(null);
  const [reactionInitializedFor, setReactionInitializedFor] = useState<string | null>(null);
  const [replyText, setReplyText] = useState('');
  const [replySent, setReplySent] = useState(false);
  const [panel, setPanel] = useState<'none' | 'report' | 'block'>('none');
  const [alsoBlock, setAlsoBlock] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const openButtonRef = useRef<HTMLButtonElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);

  const showing = openState.status === 'showing' && !dropped ? openState.opened : null;
  const activeReaction =
    showing && reactionInitializedFor === showing.token ? reaction : (showing?.myReaction ?? null);

  // The height left under the headers, so a Flash fits the screen with no scrolling.
  const fit = useFrameFit(frameRef, showing?.token ?? null, imageError);

  useEffect(() => {
    if (openState.status === 'closed') {
      openButtonRef.current?.focus();
    }
  }, [openState.status]);

  useEffect(() => {
    function onPageHide() {
      setDropped(true);
    }
    function onPageShow(event: PageTransitionEvent) {
      if (event.persisted) {
        setDropped(true);
        window.location.reload();
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        // Escape while typing a report, or closing an IME's candidates, is not "leave the Flash".
        if (event.isComposing || event.keyCode === 229) return;
        const target = event.target instanceof HTMLElement ? event.target : null;
        if (
          target?.closest(
            'input, textarea, select, [contenteditable]:not([contenteditable="false"])',
          )
        ) {
          return;
        }
        if (panel !== 'none') {
          setPanel('none');
        } else {
          window.location.assign(backHref);
        }
      }
    }
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('pageshow', onPageShow);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('pageshow', onPageShow);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [backHref, panel]);

  function onOpenSubmit() {
    setDropped(false);
    setImageError(false);
    setFeedback(null);
    setError(null);
  }

  function handleReact(kind: ReactionKind) {
    if (!flash || !showing || pending) return;
    const next = activeReaction === kind ? null : kind;
    setError(null);
    setFeedback(null);
    startTransition(async () => {
      const result = await reactFlashAction(locale, flash.id, next);
      if (result.ok) {
        setReactionInitializedFor(showing.token);
        setReaction(next);
        setFeedback(next ? t('reacted', { kind: tr(next) }) : t('reactionRemoved'));
      } else {
        setError(result.message);
      }
    });
  }

  function handleReply(event: React.FormEvent) {
    event.preventDefault();
    if (!flash || !matchId || !replyText.trim() || pending) return;
    setError(null);
    setFeedback(null);
    startTransition(async () => {
      const result = await replyFlashAction(locale, matchId, flash.id, replyText);
      if (result.ok) {
        setReplyText('');
        setReplySent(true);
        setFeedback(t('replySent'));
      } else {
        setError(result.message);
      }
    });
  }

  async function handleReport(reason: string, details: string): Promise<void> {
    if (!flash) return;
    setError(null);
    const result = await reportFlashAction(locale, flash.id, {
      reason,
      details,
      block: alsoBlock,
    });
    if (result.ok) {
      window.location.assign(backHref);
      return;
    }
    setError(result.message);
  }

  function handleBlock() {
    if (!flash || pending) return;
    setError(null);
    startTransition(async () => {
      const result = await blockFlashAction(locale, flash.id);
      if (result.ok) {
        window.location.assign(backHref);
      } else {
        setError(result.message);
      }
    });
  }

  const authorName = flash?.nickname ?? t('member');
  const authorInitial = authorName.slice(0, 1).toUpperCase();

  if (!flash || openState.status === 'gone') {
    return (
      <section className={styles.viewerShell} aria-labelledby="flash-viewer-heading">
        <div className={styles.viewerHeader}>
          <a href={backHref} className={styles.backLink}>
            ← {t('back')}
          </a>
        </div>
        <div className={styles.viewerCard}>
          <h1 id="flash-viewer-heading" className={styles.viewerTitle}>
            {t('goneTitle')}
          </h1>
          <p className={styles.viewerText}>{t('gone')}</p>
          <a href={backHref} className={styles.primaryLink}>
            {t('backHome')}
          </a>
        </div>
      </section>
    );
  }

  const hasSidebar = Boolean(showing);

  return (
    <section
      className={`${styles.viewerShell} ${hasSidebar ? styles.viewerShellSplit : ''}`}
      aria-labelledby="flash-viewer-heading"
    >
      <div className={styles.viewerHeader}>
        <a href={backHref} className={styles.backLink}>
          ← {t('back')}
        </a>
        <h1 id="flash-viewer-heading" className={styles.viewerAuthor}>
          <span className={styles.viewerAuthorName}>{authorName}</span>
          {flash.verified ? <VerifiedBadge label={tv('verified')} /> : null}
          {flash.fromMatch ? <span className={styles.pill}>{t('matchBadge')}</span> : null}
        </h1>
        <a href={backHref} className={styles.closeLink} aria-label={t('close')}>
          ✕
        </a>
      </div>

      {!showing ? (
        <div className={styles.viewerCard}>
          <span className={styles.viewerAvatarRing} aria-hidden="true">
            <span className={styles.viewerAvatar}>{authorInitial}</span>
          </span>
          <p className={styles.viewerText}>{t('listedNotice', { nickname: authorName })}</p>
          {flash.once ? (
            <p className={styles.warningNote} role="note">
              {t('onceWarning')}
            </p>
          ) : null}
          {openState.status === 'error' ? (
            <p className={styles.errorText} role="alert">
              {openState.message}
            </p>
          ) : null}
          <form action={openFormAction} onSubmit={onOpenSubmit} className={styles.openForm}>
            <button
              ref={openButtonRef}
              type="submit"
              className={styles.primaryButton}
              disabled={opening}
            >
              {opening ? t('opening') : t('open')}
            </button>
          </form>
        </div>
      ) : (
        <div className={`${styles.viewerShowing} ${hasSidebar ? styles.viewerShowingSplit : ''}`}>
          <div className={styles.viewerStageCol}>
            {imageError ? (
              <div className={styles.viewerCard}>
                <p className={styles.errorText} role="alert">
                  {t('imageError')}
                </p>
                <form action={openFormAction} onSubmit={onOpenSubmit} className={styles.openForm}>
                  <button type="submit" className={styles.primaryButton} disabled={opening}>
                    {t('retry')}
                  </button>
                </form>
              </div>
            ) : (
              <div
                ref={frameRef}
                className={styles.viewerFrame}
                style={{
                  ...photoFrame(9, 16, 'var(--flash-photo-max, 68dvh)'),
                  ...(fit ? ({ '--flash-photo-max': `${fit}px` } as CSSProperties) : {}),
                }}
              >
                {/* Private single-use Flash image through our strict no-store BFF route */}
                {/* oxlint-disable-next-line nextjs/no-img-element */}
                <img
                  src={`${fileBaseHref}/${encodeURIComponent(showing.token)}`}
                  alt={t('imageAlt', { nickname: authorName })}
                  className={styles.viewerImage}
                  draggable={false}
                  onError={() => setImageError(true)}
                />
              </div>
            )}
          </div>

          <div className={styles.viewerSide}>
            <div className={styles.reactionsBlock}>
              <p className={styles.reactionsNote}>{t('reactionNotice')}</p>
              <fieldset className={styles.reactionsRow}>
                <legend className="visually-hidden">{t('reactionsLabel')}</legend>
                {REACTION_KINDS.map((kind) => {
                  const pressed = activeReaction === kind;
                  return (
                    <button
                      key={kind}
                      type="button"
                      className={`${styles.reactionBtn} ${pressed ? styles.reactionActive : ''}`}
                      aria-pressed={pressed}
                      aria-label={tr(kind)}
                      disabled={pending}
                      onClick={() => handleReact(kind)}
                    >
                      <span className={styles.reactionEmoji} aria-hidden="true">
                        {REACTION_EMOJI[kind]}
                      </span>
                      <span className={styles.reactionName}>{tr(kind)}</span>
                    </button>
                  );
                })}
              </fieldset>
            </div>

            {matchId ? (
              <form className={styles.replyForm} onSubmit={handleReply}>
                <label htmlFor="flash-reply-input" className={styles.label}>
                  {t('replyLabel', { nickname: authorName })}
                </label>
                <div className={styles.replyRow}>
                  <input
                    id="flash-reply-input"
                    type="text"
                    value={replyText}
                    onChange={(event) => setReplyText(event.target.value)}
                    maxLength={1000}
                    placeholder={t('replyPlaceholder')}
                    autoComplete="off"
                    className={styles.replyInput}
                    disabled={pending}
                  />
                  <button
                    type="submit"
                    className={styles.primaryButton}
                    disabled={pending || !replyText.trim()}
                  >
                    {t('replySend')}
                  </button>
                </div>
                {replySent && chatHref ? (
                  <p className={styles.hint}>
                    <a href={chatHref} className={styles.chatLink}>
                      {t('openChat')}
                    </a>
                  </p>
                ) : null}
              </form>
            ) : null}

            {feedback ? (
              <output className={styles.feedback} aria-live="polite">
                {feedback}
              </output>
            ) : null}
            {error ? (
              <p className={styles.errorText} role="alert">
                {error}
              </p>
            ) : null}

            <div className={styles.viewerActions}>
              <button
                type="button"
                className={styles.ghostButton}
                onClick={() => setPanel(panel === 'report' ? 'none' : 'report')}
              >
                {t('report')}
              </button>
              <button
                type="button"
                className={styles.ghostButton}
                onClick={() => setPanel(panel === 'block' ? 'none' : 'block')}
              >
                {t('block')}
              </button>
            </div>

            {panel === 'report' ? (
              <div className={styles.panelBox}>
                <label className={styles.checkRow}>
                  <input
                    type="checkbox"
                    checked={alsoBlock}
                    onChange={(event) => setAlsoBlock(event.target.checked)}
                  />
                  <span>{t('alsoBlock', { nickname: authorName })}</span>
                </label>
                <ReportForm
                  reasons={[...REPORT_REASONS]}
                  onSend={handleReport}
                  onCancel={() => setPanel('none')}
                />
              </div>
            ) : null}

            {panel === 'block' ? (
              <div className={styles.panelBox}>
                <p className={styles.viewerText}>{t('blockConfirm', { nickname: authorName })}</p>
                <div className={styles.viewerActions}>
                  <button
                    type="button"
                    className={styles.dangerButton}
                    disabled={pending}
                    onClick={handleBlock}
                  >
                    {t('blockYes')}
                  </button>
                  <button
                    type="button"
                    className={styles.ghostButton}
                    disabled={pending}
                    onClick={() => setPanel('none')}
                  >
                    {t('cancel')}
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      )}
    </section>
  );
}
