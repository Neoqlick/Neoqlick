import { useTranslations } from 'next-intl';
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { Page } from '@/components/ui/Page';
import { VerifiedBadge } from '@/components/ui/VerifiedBadge';
import { useFullScreenLayer } from '@/lib/full-screen-layer';
import { heldUpright, liveFit, visibleArea } from '@/lib/live-layer';
import {
  isCommentLine,
  isJoinLine,
  isNoteLine,
  isRoomId,
  joinedSentence,
  type Heart,
  type PinnedComment,
  type RoomLine,
  type ShownQuestion,
} from '@/lib/live-room';
import { LIVE_COMMENT_MAX } from '@/lib/swipe-live';
import pageStyles from './Live.module.css';
import styles from './LiveRoom.module.css';
import { PhotoAvatar } from './PhotoAvatar';

/** The parts a Live's two screens share: what they look like, never what they do. */

/** Focuses the layer `from` is in: for a control that goes away while it has the focus. */
function focusLayer(from: Element | null) {
  from?.closest<HTMLElement>('[data-live-layer]')?.focus();
}

type LiveLayerProps = {
  /** The id of the heading that names the layer. */
  labelledBy: string;
  /** What is on screen: when it changes, a focus that was lost with it comes back to the layer. */
  step: string;
  /** The video's frame and what is drawn inside it. */
  frame: ReactNode;
  /** The controls, over the frame on a phone and beside it on a wide screen. */
  children: ReactNode;
  /** The hearts rising over the picture and the comments. */
  hearts?: Heart[];
  /** More than one picture: on a phone held upright they get a place of their own. */
  crowded?: boolean;
  /** The open sheet, if any. */
  sheet?: ReactNode;
  /** A tap on the picture itself (not on a control, a comment, a link or a sheet). */
  onPictureTap?: () => void;
};

/**
 * The full-screen layer of a Live. The frame never moves; the controls live in the part of the
 * screen the keyboard leaves free (`--kb`, `--visible-top`, from `visualViewport`).
 */
export function LiveLayer({
  labelledBy,
  step,
  frame,
  hearts,
  crowded = false,
  children,
  sheet,
  onPictureTap,
}: LiveLayerProps) {
  const rootRef = useRef<HTMLElement>(null);
  useFullScreenLayer(rootRef);

  useEffect(() => {
    const root = rootRef.current;
    if (root && !root.contains(document.activeElement)) root.focus({ preventScroll: true });
  }, [step]);

  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return undefined;
    function follow() {
      const root = rootRef.current;
      if (!viewport || !root) return;
      const area = visibleArea(root.getBoundingClientRect().bottom, viewport);
      root.style.setProperty('--visible-top', `${area.top}px`);
      root.style.setProperty('--kb', `${area.bottom}px`);
      root.dataset.keyboard = area.keyboard ? 'open' : 'closed';
    }
    follow();
    viewport.addEventListener('resize', follow);
    viewport.addEventListener('scroll', follow);
    return () => {
      viewport.removeEventListener('resize', follow);
      viewport.removeEventListener('scroll', follow);
    };
  }, []);

  return (
    <section
      ref={rootRef}
      className={styles.root}
      aria-labelledby={labelledBy}
      tabIndex={-1}
      data-tabbar-hidden
      data-live-layer={step}
      data-stage={crowded ? 'many' : undefined}
    >
      {/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- the heart button is the keyboard's way to the same thing */}
      <div className={styles.frame} data-live-frame onClick={onPictureTap}>
        {frame}
      </div>
      <div className={styles.chrome}>{children}</div>
      {hearts ? (
        <div className={styles.over}>
          <LiveHearts hearts={hearts} />
        </div>
      ) : null}
      {sheet}
    </section>
  );
}

/** Where a video element goes: a function that is given it, and null when it goes. */
export type VideoRef = (element: HTMLVideoElement | null) => void;

/** The Live's video. The fit follows the size of the source, which can change while it plays. */
export function LiveVideo({
  videoRef,
  muted,
  own = false,
  mirrored = false,
  tiled = false,
  onSize,
}: {
  videoRef: VideoRef;
  muted: boolean;
  /** The host's own camera: on a phone held upright it always fills the screen. */
  own?: boolean;
  /** Seen as in a mirror (the front camera, for its host only; viewers get it as it is). */
  mirrored?: boolean;
  /** One of several pictures in the frame: each one covers its tile. */
  tiled?: boolean;
  /** The picture's size is known or has changed (never because of the window alone). */
  onSize?: () => void;
}) {
  const [fit, setFit] = useState<'cover' | 'contain'>('cover');
  const elementRef = useRef<HTMLVideoElement | null>(null);
  const bind = useCallback(
    (element: HTMLVideoElement | null) => {
      elementRef.current = element;
      videoRef(element);
    },
    [videoRef],
  );
  function fitTo(video: HTMLVideoElement) {
    const fills = own && heldUpright(window.innerWidth, window.innerHeight);
    // The real fit is kept: a picture that was tiled and is alone again is whole again.
    setFit(fills ? 'cover' : liveFit(video.videoWidth, video.videoHeight));
  }
  function measure(video: HTMLVideoElement) {
    fitTo(video);
    onSize?.();
  }
  // The host's fit also depends on how the phone is held, which may change with no new picture.
  const refit = useEffectEvent(() => {
    if (elementRef.current) fitTo(elementRef.current);
  });
  useEffect(() => {
    if (!own) return;
    window.addEventListener('resize', refit);
    return () => window.removeEventListener('resize', refit);
  }, [own]);
  return (
    // oxlint-disable-next-line jsx-a11y/media-has-caption -- live real-time WebRTC broadcast
    <video
      ref={bind}
      className={mirrored ? `${styles.video} ${styles.mirrored}` : styles.video}
      data-fit={tiled ? 'cover' : fit}
      autoPlay
      playsInline
      muted={muted}
      onLoadedMetadata={(event) => measure(event.currentTarget)}
      onResize={(event) => measure(event.currentTarget)}
    />
  );
}

/** A sentence over the video while there is nothing to see yet, or no more. */
export function LiveStatus({ children }: { children: ReactNode }) {
  return (
    <div className={styles.status}>
      <p>{children}</p>
    </div>
  );
}

/** Hearts rising on the right, over the picture and never in the way of a tap. */
function LiveHearts({ hearts }: { hearts: Heart[] }) {
  return (
    <div className={styles.floatingBar} aria-hidden="true" data-live-hearts>
      {hearts.map((heart) => (
        <span
          key={heart.id}
          className={styles.floatingHeart}
          style={
            {
              '--lane': `${heart.x}px`,
              '--wait': `${heart.wait}ms`,
            } as React.CSSProperties
          }
        >
          ❤️
        </span>
      ))}
    </div>
  );
}

/** The host's name in the room's top bar: it names the layer when the Live has no title. */
export const ROOM_NAME_ID = 'live-room-name';

type LiveTopProps = {
  locale: string;
  host: { nickname: string; verified: boolean; photoId: string | null };
  /** The host's profile; without it the name is text (the host does not leave their own Live). */
  profileHref?: string;
  blur: boolean;
  viewerCount: number;
  /** A practice: this one line takes the place of LIVE and the viewers. */
  practiceLine?: string | null;
  /** The close button. */
  close: ReactNode;
};

export function LiveTop({
  locale,
  host,
  profileHref,
  blur,
  viewerCount,
  practiceLine,
  close,
}: LiveTopProps) {
  const t = useTranslations('Swipe.live');
  const tv = useTranslations('Swipe');
  const who = (
    <>
      <PhotoAvatar locale={locale} photoId={host.photoId} name={host.nickname} blur={blur} />
      <span id={ROOM_NAME_ID} className={styles.hostName}>
        {host.nickname}
      </span>
    </>
  );
  return (
    <div className={styles.top} data-live-top>
      <div className={styles.host}>
        {profileHref ? (
          <a className={styles.who} href={profileHref}>
            {who}
          </a>
        ) : (
          <span className={styles.who}>{who}</span>
        )}
        {host.verified ? <VerifiedBadge label={tv('verified')} /> : null}
      </div>
      {practiceLine !== undefined ? (
        // Said politely when it changes: "Weak connection", "No sound", and back.
        <output className={styles.practiceLine}>{practiceLine}</output>
      ) : (
        <>
          <span className={`${pageStyles.liveBadge} ${styles.badge}`}>
            <span className={pageStyles.liveDot} aria-hidden="true" />
            {t('liveBadge')}
          </span>
          <span className={styles.viewerPill}>
            <Icon name="eye" size="sm" />
            <span aria-hidden="true">{viewerCount}</span>
            <span className={styles.srOnly}>{t('viewersCount', { count: viewerCount })}</span>
          </span>
        </>
      )}
      {close}
    </div>
  );
}

/**
 * Under the top bar: the title of a room (which names the layer; none is drawn for a Live with no
 * title), the comment the host pinned, a line, and what went wrong.
 */
export function LiveInfo({
  title,
  pinned,
  onUnpin,
  question,
  onQuestionDone,
  lead,
  error,
}: {
  title?: { id: string; text: string };
  pinned?: PinnedComment | null;
  /** The host's button on the pinned line. */
  onUnpin?: () => void;
  /** The question on screen: it takes the pinned line's place, and the pin comes back after it. */
  question?: ShownQuestion | null;
  /** The host's cross on the question: it is done. */
  onQuestionDone?: (id: string) => void;
  lead?: string;
  error: string | null;
}) {
  const t = useTranslations('Swipe.live');
  const tv = useTranslations('Swipe');
  return (
    <div className={styles.info}>
      {title?.text ? (
        <h1 id={title.id} className={styles.title}>
          {title.text}
        </h1>
      ) : null}
      {/* Read whole, with its nickname, whatever the screen cuts. Always there: a line that comes is read out. */}
      <p className={styles.srOnly} aria-live="polite">
        {question ? t('questionShown', { name: question.from.nickname, text: question.text }) : ''}
      </p>
      {question ? (
        <div className={`${styles.pin} ${styles.question}`} data-live-question>
          <p className={styles.questionText} aria-hidden="true">
            <strong>{question.from.nickname}</strong>
            {question.from.verified ? <VerifiedBadge label={tv('verified')} /> : null}:{' '}
            {question.text}
          </p>
          {onQuestionDone ? (
            <Button
              variant="ghost"
              iconOnly
              onDark
              onClick={(event) => {
                onQuestionDone(question.id);
                focusLayer(event.currentTarget);
              }}
              aria-label={t('questions.done')}
              title={t('questions.done')}
            >
              <Icon name="close" />
            </Button>
          ) : null}
        </div>
      ) : pinned ? (
        <div className={styles.pin} data-live-pin>
          <p className={styles.pinText}>
            <strong>{pinned.from.nickname}</strong>: {pinned.text}
          </p>
          {onUnpin ? (
            <Button
              variant="ghost"
              iconOnly
              onDark
              onClick={(event) => {
                onUnpin();
                // The line goes with its button: the focus stays in the room.
                focusLayer(event.currentTarget);
              }}
              aria-label={t('unpin')}
              title={t('unpin')}
            >
              <Icon name="close" />
            </Button>
          ) : null}
        </div>
      ) : null}
      {lead ? <p className={styles.lead}>{lead}</p> : null}
      {error ? (
        <p className={styles.error} role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** How near the end counts as "reading the newest". */
const STICK_PX = 32;

type HostPin = {
  /** The comment that is pinned now. */
  pinnedId: string | null;
  onPin: (commentId: string) => void;
  onUnpin: () => void;
  /** Invite the author of a comment on camera, while the stage is open. */
  onInvite?: (commentId: string) => void;
};

type ModeratorTools = {
  onReport: (commentId: string) => void;
  onRemove: (commentId: string) => void;
};

/**
 * The comments and the "joined" lines, the newest at the bottom: the list follows it unless the
 * person scrolled up. With `hostPin` (the host, on a room that knows the pin) a tap on a comment
 * shows one button under it, "Pin" or "Unpin"; with `moderation` (a moderator) it shows "Report"
 * and "Remove".
 */
export function LiveComments({
  lines,
  hostPin,
  moderation,
  hidden,
}: {
  lines: RoomLine[];
  hostPin?: HostPin;
  moderation?: ModeratorTools;
  /** Comments the person reported: they are not drawn for them any more. */
  hidden?: ReadonlySet<string>;
}) {
  const t = useTranslations('Swipe.live');
  const tv = useTranslations('Swipe');
  const [chosen, setChosen] = useState<string | null>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const follows = useRef(true);
  /** Whether the list followed the newest line before a line was opened: it goes back to that. */
  const followedBefore = useRef(true);
  /** Opens a line (its buttons under it) or closes it; an open line is not scrolled away from. */
  function choose(id: string | null) {
    if (id !== null && chosen === null) followedBefore.current = follows.current;
    if (id !== null) follows.current = false;
    else follows.current = followedBefore.current;
    setChosen(id);
  }
  // The whole opened line, the comment and its buttons, comes into view (a strip is a few lines).
  useLayoutEffect(() => {
    if (chosen === null) return;
    listRef.current?.querySelector('[data-chosen]')?.scrollIntoView?.({ block: 'nearest' });
  }, [chosen]);
  /** The height the last scroll was measured at: a list being resized is not a person scrolling. */
  const settledHeight = useRef(0);

  useLayoutEffect(() => {
    const list = listRef.current;
    if (list && follows.current) list.scrollTop = list.scrollHeight;
  }, [lines, chosen]);

  // The keyboard makes the list shorter: the newest comment stays in sight.
  useEffect(() => {
    const list = listRef.current;
    if (!list || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => {
      if (follows.current) list.scrollTop = list.scrollHeight;
      settledHeight.current = list.clientHeight;
    });
    observer.observe(list);
    return () => observer.disconnect();
  }, []);

  return (
    <ul
      ref={listRef}
      className={styles.comments}
      aria-live="polite"
      aria-label={t('commentsLabel')}
      // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a list that scrolls is scrolled with the keyboard
      tabIndex={0}
      onScroll={(event) => {
        const list = event.currentTarget;
        const atEnd = list.scrollHeight - list.scrollTop - list.clientHeight < STICK_PX;
        if (atEnd) follows.current = true;
        else if (list.clientHeight === settledHeight.current) follows.current = false;
      }}
    >
      <li className={styles.note}>{t('noRecordingHint')}</li>
      {lines.length === 0 ? <li className={styles.note}>{t('commentsEmpty')}</li> : null}
      {lines.map((item) => {
        if (isNoteLine(item)) {
          return (
            <li key={item.id} className={styles.joined}>
              {t(`notes.${item.note}`)}
            </li>
          );
        }
        if (isCommentLine(item) && hidden?.has(item.id)) return null;
        if (isJoinLine(item)) {
          const { key, values } = joinedSentence(item.joined);
          return (
            <li key={item.id} className={styles.joined}>
              {t(key, values)}
            </li>
          );
        }
        const who = (
          <>
            <strong className={item.from.isHost ? styles.commentHost : undefined}>
              {item.from.nickname}
            </strong>
            {item.from.verified ? <VerifiedBadge label={tv('verified')} /> : null}: {item.text}
          </>
        );
        // A moderator taps what is a comment of somebody else: a line the room can find again.
        const tools = moderation && !item.from.isHost && isRoomId(item.id) ? moderation : null;
        if (tools) {
          const open = chosen === item.id;
          return (
            <li key={item.id} className={styles.comment} data-tap data-chosen={open || undefined}>
              <button
                type="button"
                className={styles.commentTap}
                aria-expanded={open}
                onClick={() => choose(open ? null : item.id)}
              >
                <span>{who}</span>
              </button>
              {open ? (
                <div className={styles.commentActions}>
                  <Button
                    variant="secondary"
                    size="sm"
                    onDark
                    className={styles.pinButton}
                    onClick={(event) => {
                      tools.onReport(item.id);
                      event.currentTarget.closest('li')?.querySelector('button')?.focus();
                      choose(null);
                    }}
                  >
                    {t('share.report')}
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    onDark
                    className={styles.pinButton}
                    onClick={(event) => {
                      tools.onRemove(item.id);
                      event.currentTarget.closest('li')?.querySelector('button')?.focus();
                      choose(null);
                    }}
                  >
                    {t('studio.kick')}
                  </Button>
                </div>
              ) : null}
            </li>
          );
        }
        if (!hostPin) {
          return (
            <li key={item.id} className={styles.comment}>
              {who}
            </li>
          );
        }
        const open = chosen === item.id;
        const pinned = hostPin.pinnedId === item.id;
        return (
          <li key={item.id} className={styles.comment} data-tap data-chosen={open || undefined}>
            <button
              type="button"
              className={styles.commentTap}
              aria-expanded={open}
              onClick={() => choose(open ? null : item.id)}
            >
              <span>{who}</span>
            </button>
            {open ? (
              <div className={styles.commentActions}>
                <Button
                  variant="secondary"
                  size="sm"
                  onDark
                  className={styles.pinButton}
                  onClick={(event) => {
                    if (pinned) hostPin.onUnpin();
                    else hostPin.onPin(item.id);
                    // This button goes: the focus stays on its comment.
                    event.currentTarget.closest('li')?.querySelector('button')?.focus();
                    choose(null);
                  }}
                >
                  {pinned ? t('unpin') : t('pin')}
                </Button>
                {hostPin.onInvite && !item.from.isHost ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    onDark
                    className={styles.pinButton}
                    onClick={(event) => {
                      hostPin.onInvite?.(item.id);
                      event.currentTarget.closest('li')?.querySelector('button')?.focus();
                      choose(null);
                    }}
                  >
                    {t('guest.invite')}
                  </Button>
                ) : null}
              </div>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * The comment box, or one short line while comments are off, and the heart beside it (`heart`, for
 * a viewer).
 */
export function LiveCompose({
  text,
  onText,
  onSubmit,
  commentsOn = true,
  heart,
  above,
}: {
  text: string;
  onText: (text: string) => void;
  onSubmit: (event: React.FormEvent) => void;
  commentsOn?: boolean;
  heart?: ReactNode;
  /** One line over the box: a request to join, an invitation. */
  above?: ReactNode;
}) {
  const t = useTranslations('Swipe.live');
  const footRef = useRef<HTMLDivElement>(null);
  // The box went while someone was writing in it: the focus stays in the room.
  useEffect(() => {
    if (!commentsOn && document.activeElement === document.body) focusLayer(footRef.current);
  }, [commentsOn]);
  return (
    <div ref={footRef} className={styles.foot}>
      {/* Always there, so that a line that comes (a request, an invitation) is read out. */}
      <div className={styles.stageSlot} aria-live="polite">
        {above}
      </div>
      {commentsOn ? (
        <form className={styles.compose} onSubmit={onSubmit}>
          <input
            className={styles.commentInput}
            value={text}
            onChange={(event) => onText(event.target.value)}
            maxLength={LIVE_COMMENT_MAX}
            placeholder={t('commentPlaceholder')}
            aria-label={t('commentPlaceholder')}
            enterKeyHint="send"
          />
          <Button type="submit" iconOnly onDark aria-label={t('send')} disabled={!text.trim()}>
            <Icon name="send" />
          </Button>
          {heart}
        </form>
      ) : (
        <div className={styles.compose}>
          <output className={styles.commentsOff}>{t('commentsOff')}</output>
          {heart}
        </div>
      )}
    </div>
  );
}

/**
 * The foot of a practice, in the place of the comment box: the declaration and "Go live". Pressing
 * the button is the declaration, as at a plain start.
 */
export function LivePracticeFoot({
  declaration,
  children,
}: {
  declaration: string;
  children: ReactNode;
}) {
  return (
    <div className={styles.foot}>
      <div className={styles.practiceFoot}>
        <p id="live-practice-declaration" className={styles.practiceDeclaration}>
          {declaration}
        </p>
        {children}
      </div>
    </div>
  );
}

type LiveSheetProps = {
  title: string;
  /** Escape, a press outside and the close button. */
  onClose: () => void;
  /** Takes the focus instead of the title (the safe answer of a question). */
  focusRef?: RefObject<HTMLElement | null>;
  /** A button of the sheet's header, beside the close button (the host's "Share"). */
  action?: ReactNode;
  /** What Escape does, when it is not to close the sheet (it closes something inside it first). */
  onEscape?: () => void;
  /** No dark layer behind it and always at the bottom: the picture is seen as it will be. */
  seeThrough?: boolean;
  children: ReactNode;
};

/**
 * A sheet over a Live: a native modal dialog, so the room behind is out of reach while it goes on.
 * Mounted is open. The focus goes in, stays in when what had it goes away (a removed viewer's
 * row, a sent form), and back to the button that opened it.
 */
export function LiveSheet({
  title,
  onClose,
  focusRef,
  action,
  onEscape,
  seeThrough = false,
  children,
}: LiveSheetProps) {
  const t = useTranslations('Swipe.live');
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    const opener = document.activeElement;
    const layer = dialog?.closest<HTMLElement>('[data-live-layer]');
    if (dialog && !dialog.open) dialog.showModal();
    (focusRef?.current ?? titleRef.current)?.focus();
    return () => {
      dialog?.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
      // The button that opened it is gone (a tool that was taken away): the room has the focus.
      else if (layer?.isConnected) layer.focus({ preventScroll: true });
    };
  }, [focusRef]);

  useEffect(() => {
    if (!dialogRef.current?.contains(document.activeElement)) titleRef.current?.focus();
  });

  return (
    // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions -- a press outside closes it; Escape and the button do the same
    <dialog
      ref={dialogRef}
      className={seeThrough ? `${styles.sheet} ${styles.sheetSeeThrough}` : styles.sheet}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        (onEscape ?? onClose)();
      }}
      onClose={(event) => {
        // Closed by the browser (a repeated Escape cannot be cancelled); ours is reopened or gone.
        if (!event.currentTarget.open) onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className={styles.sheetBody}>
        <div className={styles.sheetHead}>
          <h2 id={titleId} ref={titleRef} tabIndex={-1} className={styles.sheetTitle}>
            {title}
          </h2>
          <div className={styles.sheetTools}>
            {action}
            <Button variant="ghost" iconOnly aria-label={t('closeSheet')} onClick={onClose}>
              <Icon name="close" size="lg" />
            </Button>
          </div>
        </div>
        {children}
      </div>
    </dialog>
  );
}

/**
 * The page that takes the place of a Live (ended, removed, full, busy) or stands in its way. When
 * it replaces the layer the focus goes to its title, so what happened is read out.
 */
export function LiveNotice({
  title,
  replacesLayer = false,
  children,
}: {
  title: string;
  replacesLayer?: boolean;
  children: ReactNode;
}) {
  const titleRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (replacesLayer) titleRef.current?.focus();
  }, [replacesLayer]);
  return (
    <Page width="wide" className={pageStyles.page}>
      <section className={pageStyles.notice}>
        <h1 ref={titleRef} tabIndex={-1} className={pageStyles.title}>
          {title}
        </h1>
        {children}
      </section>
    </Page>
  );
}
