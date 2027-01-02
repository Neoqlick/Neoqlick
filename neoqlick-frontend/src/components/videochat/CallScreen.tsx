'use client';

import { useTranslations } from 'next-intl';
import type { ReactNode, RefObject } from 'react';
import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { CallMenuView, type Devices } from './CallMenuView';
import styles from './VideochatRoom.module.css';

type CallTopProps = {
  /** Paused: the X leaves the room instead of ending the call. */
  stopped: boolean;
  onStop: () => void;
  onLeave: () => void;
  /** The call has the screen to itself: the chat is behind a button. */
  wide: boolean;
  chatOpen: boolean;
  unread: number;
  onChat: () => void;
  chatButton: RefObject<HTMLButtonElement | null>;
  /** The way in and out of full screen, where the call is not always so (a phone). */
  fullScreen: { on: boolean; toggle: () => void } | null;
  onMore: () => void;
  /** Who is on the other side. */
  children: ReactNode;
};

/** The top of the call: the way out, who is there, and what is not needed all the time. */
export function CallTop({
  stopped,
  onStop,
  onLeave,
  wide,
  chatOpen,
  unread,
  onChat,
  chatButton,
  fullScreen,
  onMore,
  children,
}: CallTopProps) {
  const t = useTranslations('Videochat.room');
  const end = t(stopped ? 'leaveRoom' : 'stop');
  return (
    <div className={styles.top}>
      <Button
        variant="ghost"
        iconOnly
        onDark
        className={styles.topButton}
        onClick={stopped ? onLeave : onStop}
        aria-label={end}
        title={end}
      >
        <Icon name="close" size="lg" />
      </Button>
      {children}
      <div className={styles.topEnd}>
        {wide ? (
          <Button
            ref={chatButton}
            variant="ghost"
            iconOnly
            onDark
            className={styles.topButton}
            onClick={onChat}
            aria-expanded={chatOpen}
            aria-label={unread > 0 ? t('chatUnread', { count: unread }) : t('chatLabel')}
            title={t('chatLabel')}
          >
            <Icon name="chat" size="lg" />
            {unread > 0 ? (
              <span className={styles.unread} aria-hidden="true">
                {unread > 9 ? '9+' : unread}
              </span>
            ) : null}
          </Button>
        ) : null}
        {fullScreen ? (
          <Button
            variant="ghost"
            iconOnly
            onDark
            className={styles.topButton}
            onClick={fullScreen.toggle}
            aria-pressed={fullScreen.on}
            aria-label={t('fullScreen')}
            title={t(fullScreen.on ? 'exitFullScreen' : 'fullScreen')}
          >
            <Icon name={fullScreen.on ? 'shrink' : 'expand'} size="lg" />
          </Button>
        ) : null}
        <Button
          variant="ghost"
          iconOnly
          onDark
          className={styles.topButton}
          onClick={onMore}
          aria-haspopup="dialog"
          aria-label={t('moreActions')}
          title={t('moreActions')}
        >
          <Icon name="more" size="lg" />
        </Button>
      </div>
    </div>
  );
}

type CallControlsProps = {
  wide: boolean;
  hasCamera: boolean;
  micOn: boolean;
  camOn: boolean;
  onMic: () => void;
  onCam: () => void;
  liked: boolean;
  canLike: boolean;
  onLike: () => void;
  stopped: boolean;
  /** Not while the connection is being made: the press would be lost. */
  canNext: boolean;
  onNext: () => void;
  onResume: () => void;
  /** The browser keeps the other person's sound off until a tap: the tap, or null. */
  onHear?: (() => void) | null;
};

/** The four buttons of the call: sound, camera, like and the next person. */
export function CallControls({
  wide,
  hasCamera,
  micOn,
  camOn,
  onMic,
  onCam,
  liked,
  canLike,
  onLike,
  stopped,
  canNext,
  onNext,
  onResume,
  onHear = null,
}: CallControlsProps) {
  const t = useTranslations('Videochat.room');
  return (
    <div className={styles.controls}>
      {onHear ? (
        // In the strip, never over the picture.
        <Button
          variant="secondary"
          size="sm"
          className={styles.hear}
          onDark={wide}
          onClick={onHear}
        >
          {t('tapToHear')}
        </Button>
      ) : null}
      <Button
        variant="secondary"
        iconOnly
        onDark={wide}
        onClick={onMic}
        disabled={!hasCamera}
        aria-pressed={!micOn}
        aria-label={t('mute')}
        title={t(micOn ? 'mute' : 'unmute')}
      >
        <Icon name={micOn ? 'mic' : 'micOff'} size="lg" />
      </Button>
      <Button
        variant="secondary"
        iconOnly
        onDark={wide}
        onClick={onCam}
        disabled={!hasCamera}
        aria-pressed={!camOn}
        aria-label={t('cameraOff')}
        title={t(camOn ? 'cameraOff' : 'cameraOn')}
      >
        <Icon name={camOn ? 'video' : 'videoOff'} size="lg" />
      </Button>
      <Button
        variant="secondary"
        iconOnly
        onDark={wide}
        onClick={onLike}
        disabled={!canLike}
        aria-pressed={liked}
        aria-label={t('like')}
        title={t('like')}
      >
        <Icon name={liked ? 'heartFilled' : 'heart'} size="lg" />
      </Button>
      {stopped ? (
        <Button className={styles.next} onDark={wide} onClick={onResume} title={t('resume')}>
          <Icon name="play" size="lg" />
          <span className={styles.nextLabel}>{t('resume')}</span>
        </Button>
      ) : (
        <Button
          className={styles.next}
          onDark={wide}
          onClick={onNext}
          disabled={!canNext}
          aria-keyshortcuts="Escape"
          title={t('next')}
        >
          <Icon name="next" size="lg" />
          <span className={styles.nextLabel}>
            {t('next')} <kbd className={styles.kbd}>Esc</kbd>
          </span>
        </Button>
      )}
    </div>
  );
}

type CallMenuProps = {
  dialog: RefObject<HTMLDialogElement | null>;
  canReport: boolean;
  onReport: () => void;
  onBlock: () => void;
  onSwitchCamera: (() => void) | null;
  busy: boolean;
  cameras: Devices;
  microphones: Devices;
};

/** Behind "More": report and block, and which camera and microphone. */
export function CallMenu(props: CallMenuProps) {
  const t = useTranslations('Videochat.room');
  return (
    <CallMenuView
      {...props}
      ids={{
        title: 'videochat-menu-title',
        camera: 'videochat-live-camera',
        mic: 'videochat-live-mic',
      }}
      text={{
        title: t('moreActions'),
        close: t('closePanel'),
        report: t('report'),
        block: t('block'),
        switchCamera: t('switchCamera'),
        cameraSelect: t('cameraSelect'),
        micSelect: t('micSelect'),
        cameraOption: (number) => t('cameraOption', { number }),
        micOption: (number) => t('micOption', { number }),
      }}
    />
  );
}
