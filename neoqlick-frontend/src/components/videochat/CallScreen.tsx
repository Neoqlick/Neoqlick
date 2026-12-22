'use client';

import { useTranslations } from 'next-intl';
import type { ReactNode, RefObject } from 'react';
import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import styles from './VideochatRoom.module.css';

/** What a row of the menu or a picker of devices needs to know. */
type Devices = {
  items: MediaDeviceInfo[];
  selected: string;
  onSelect: (id: string) => void;
};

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
}: CallControlsProps) {
  const t = useTranslations('Videochat.room');
  return (
    <div className={styles.controls}>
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
export function CallMenu({
  dialog,
  canReport,
  onReport,
  onBlock,
  onSwitchCamera,
  busy,
  cameras,
  microphones,
}: CallMenuProps) {
  const t = useTranslations('Videochat.room');
  const close = () => dialog.current?.close();
  /** One press, and the menu is out of the way of what comes next. */
  const choose = (action: () => void) => () => {
    close();
    action();
  };
  const picker = (
    id: string,
    label: string,
    devices: Devices,
    unnamed: 'cameraOption' | 'micOption',
  ) =>
    devices.items.length > 1 ? (
      <div className={styles.deviceField}>
        <label htmlFor={id}>{label}</label>
        <select
          id={id}
          className={styles.select}
          value={devices.selected}
          onChange={(event) => devices.onSelect(event.target.value)}
          disabled={busy}
        >
          {devices.items.map((device, index) => (
            <option key={device.deviceId || index} value={device.deviceId}>
              {device.label || t(unnamed, { number: index + 1 })}
            </option>
          ))}
        </select>
      </div>
    ) : null;

  return (
    // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions -- a press outside closes it; Escape and the button do the same
    <dialog
      ref={dialog}
      className={styles.menu}
      aria-labelledby="videochat-menu-title"
      onClick={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div className={styles.menuBody}>
        <div className={styles.menuHead}>
          <h2 id="videochat-menu-title" className={styles.menuTitle}>
            {t('moreActions')}
          </h2>
          <Button
            variant="ghost"
            iconOnly
            onClick={close}
            aria-label={t('closePanel')}
            title={t('closePanel')}
          >
            <Icon name="close" size="lg" />
          </Button>
        </div>
        <Button
          variant="ghost"
          menuRow
          className={styles.menuRow}
          onClick={choose(onReport)}
          disabled={!canReport}
        >
          <Icon name="flag" /> {t('report')}
        </Button>
        <Button
          variant="ghost"
          menuRow
          className={styles.menuRow}
          onClick={choose(onBlock)}
          disabled={!canReport}
        >
          <Icon name="block" /> {t('block')}
        </Button>
        {onSwitchCamera ? (
          <Button
            variant="ghost"
            menuRow
            className={styles.menuRow}
            onClick={choose(onSwitchCamera)}
            disabled={busy}
          >
            <Icon name="flip" /> {t('switchCamera')}
          </Button>
        ) : null}
        {picker('videochat-live-camera', t('cameraSelect'), cameras, 'cameraOption')}
        {picker('videochat-live-mic', t('micSelect'), microphones, 'micOption')}
      </div>
    </dialog>
  );
}
