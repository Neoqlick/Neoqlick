import { useTranslations } from 'next-intl';
import {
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
import { LIVE_COMMENT_MAX } from '@/lib/swipe-live';
import pageStyles from './Live.module.css';
import styles from './LiveRoom.module.css';
import { PhotoAvatar } from './PhotoAvatar';

/** The parts a Live's two screens share: what they look like, never what they do. */

export type CommentItem = {
  id: string;
  from: { nickname: string; verified: boolean; isHost: boolean };
  text: string;
};
export type FloatingReaction = { id: string; emoji: string };

type LiveLayerProps = {
  /** The id of the heading that names the layer. */
  labelledBy: string;
  /** What is on screen: when it changes, a focus that was lost with it comes back to the layer. */
  step: string;
  /** The video's frame and what is drawn inside it. */
  frame: ReactNode;
  /** The controls, over the frame on a phone and beside it on a wide screen. */
  children: ReactNode;
  /** The open sheet, if any. */
  sheet?: ReactNode;
};

/**
 * The full-screen layer of a Live. The frame never moves; the controls live in the part of the
 * screen the keyboard leaves free (`--kb`, `--visible-top`, from `visualViewport`).
 */
export function LiveLayer({ labelledBy, step, frame, children, sheet }: LiveLayerProps) {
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
    >
      <div className={styles.frame} data-live-frame>
        {frame}
      </div>
      <div className={styles.chrome}>{children}</div>
      {sheet}
    </section>
  );
}

/** The Live's video. The fit follows the size of the source, which can change while it plays. */
export function LiveVideo({
  videoRef,
  muted,
  own = false,
  mirrored = false,
  onSize,
}: {
  videoRef: RefObject<HTMLVideoElement | null>;
  muted: boolean;
  /** The host's own camera: on a phone held upright it always fills the screen. */
  own?: boolean;
  /** Seen as in a mirror (the front camera, for its host only; viewers get it as it is). */
  mirrored?: boolean;
  /** The picture's size is known or has changed (never because of the window alone). */
  onSize?: () => void;
}) {
  const [fit, setFit] = useState<'cover' | 'contain'>('cover');
  function fitTo(video: HTMLVideoElement) {
    const fills = own && heldUpright(window.innerWidth, window.innerHeight);
    setFit(fills ? 'cover' : liveFit(video.videoWidth, video.videoHeight));
  }
  function measure(video: HTMLVideoElement) {
    fitTo(video);
    onSize?.();
  }
  // The host's fit also depends on how the phone is held, which may change with no new picture.
  const refit = useEffectEvent(() => {
    if (videoRef.current) fitTo(videoRef.current);
  });
  useEffect(() => {
    if (!own) return;
    window.addEventListener('resize', refit);
    return () => window.removeEventListener('resize', refit);
  }, [own]);
  return (
    // oxlint-disable-next-line jsx-a11y/media-has-caption -- live real-time WebRTC broadcast
    <video
      ref={videoRef}
      className={mirrored ? `${styles.video} ${styles.mirrored}` : styles.video}
      data-fit={fit}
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

export function LiveReactionsRise({ reactions }: { reactions: FloatingReaction[] }) {
  return (
    <div className={styles.floatingBar} aria-hidden="true">
      {reactions.map((item) => (
        <span key={item.id} className={styles.floatingEmoji}>
          {item.emoji}
        </span>
      ))}
    </div>
  );
}

type LiveTopProps = {
  locale: string;
  host: { nickname: string; verified: boolean; photoId: string | null };
  /** The host's profile; without it the name is text (the host does not leave their own Live). */
  profileHref?: string;
  blur: boolean;
  viewerCount: number;
  /** The close button. */
  close: ReactNode;
};

export function LiveTop({ locale, host, profileHref, blur, viewerCount, close }: LiveTopProps) {
  const t = useTranslations('Swipe.live');
  const tv = useTranslations('Swipe');
  const who = (
    <>
      <PhotoAvatar locale={locale} photoId={host.photoId} name={host.nickname} blur={blur} />
      <span className={styles.hostName}>{host.nickname}</span>
    </>
  );
  return (
    <div className={styles.top}>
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
      <span className={`${pageStyles.liveBadge} ${styles.badge}`}>
        <span className={pageStyles.liveDot} aria-hidden="true" />
        {t('liveBadge')}
      </span>
      <span className={styles.viewerPill}>
        <Icon name="eye" size="sm" />
        <span aria-hidden="true">{viewerCount}</span>
        <span className={styles.srOnly}>{t('viewersCount', { count: viewerCount })}</span>
      </span>
      {close}
    </div>
  );
}

/** Under the top bar: the title of a room (which names the layer), a line, and what went wrong. */
export function LiveInfo({
  title,
  lead,
  error,
}: {
  title?: { id: string; text: string };
  lead?: string;
  error: string | null;
}) {
  return (
    <div className={styles.info}>
      {title ? (
        <h1 id={title.id} className={styles.title}>
          {title.text}
        </h1>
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

/** The comments, the newest at the bottom: the list follows it unless the person scrolled up. */
export function LiveComments({ comments }: { comments: CommentItem[] }) {
  const t = useTranslations('Swipe.live');
  const tv = useTranslations('Swipe');
  const listRef = useRef<HTMLUListElement>(null);
  const follows = useRef(true);
  /** The height the last scroll was measured at: a list being resized is not a person scrolling. */
  const settledHeight = useRef(0);

  useLayoutEffect(() => {
    const list = listRef.current;
    if (list && follows.current) list.scrollTop = list.scrollHeight;
  }, [comments]);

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
      {comments.length === 0 ? <li className={styles.note}>{t('commentsEmpty')}</li> : null}
      {comments.map((item) => (
        <li key={item.id} className={styles.comment}>
          <strong className={item.from.isHost ? styles.commentHost : undefined}>
            {item.from.nickname}
          </strong>
          {item.from.verified ? <VerifiedBadge label={tv('verified')} /> : null}: {item.text}
        </li>
      ))}
    </ul>
  );
}

/** The comment box, and whatever goes under it. */
export function LiveCompose({
  text,
  onText,
  onSubmit,
  children,
}: {
  text: string;
  onText: (text: string) => void;
  onSubmit: (event: React.FormEvent) => void;
  children?: ReactNode;
}) {
  const t = useTranslations('Swipe.live');
  return (
    <div className={styles.foot}>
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
      </form>
      {children}
    </div>
  );
}

type LiveSheetProps = {
  title: string;
  /** Escape, a press outside and the close button. */
  onClose: () => void;
  /** Takes the focus instead of the title (the safe answer of a question). */
  focusRef?: RefObject<HTMLButtonElement | null>;
  children: ReactNode;
};

/**
 * A sheet over a Live: a native modal dialog, so the room behind is out of reach while it goes on.
 * Mounted is open. The focus goes in, stays in when what had it goes away (a removed viewer's
 * row, a sent form), and back to the button that opened it.
 */
export function LiveSheet({ title, onClose, focusRef, children }: LiveSheetProps) {
  const t = useTranslations('Swipe.live');
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    const opener = document.activeElement;
    if (dialog && !dialog.open) dialog.showModal();
    (focusRef?.current ?? titleRef.current)?.focus();
    return () => {
      dialog?.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, [focusRef]);

  useEffect(() => {
    if (!dialogRef.current?.contains(document.activeElement)) titleRef.current?.focus();
  });

  return (
    // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions -- a press outside closes it; Escape and the button do the same
    <dialog
      ref={dialogRef}
      className={styles.sheet}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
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
          <Button variant="ghost" iconOnly aria-label={t('closeSheet')} onClick={onClose}>
            <Icon name="close" size="lg" />
          </Button>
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
