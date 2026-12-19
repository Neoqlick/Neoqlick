'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { Link } from '@/i18n/navigation';
import { MAX_LIVE_FLASHES } from '@/lib/flash-composer/limits';
import type { PhotoFailure } from '@/lib/flash-composer/photo-io';
import styles from './Composer.module.css';
import { useCamera } from './useCamera';

type CameraStepProps = {
  active: boolean;
  liveCount: number;
  /** A photo came from the camera (already a JPEG) or the gallery (any file). */
  onCaptured: (blob: Blob) => void;
  onPicked: (file: File) => void;
  onClose: () => void;
  failure: PhotoFailure | null;
  busy: boolean;
};

/** The viewfinder: the camera, the shutter, the flip, the flash light and the gallery. */
export function CameraStep({
  active,
  liveCount,
  onCaptured,
  onPicked,
  onClose,
  failure,
  busy,
}: CameraStepProps) {
  const t = useTranslations('FlashComposer');
  const {
    attachVideo,
    state,
    mirrored,
    canFlip,
    torchAvailable,
    torchOn,
    torchFailed,
    flip,
    toggleTorch,
    capture,
    restart,
  } = useCamera(active && liveCount < MAX_LIVE_FLASHES);
  const shutter = useRef<HTMLButtonElement>(null);
  const gallery = useRef<HTMLButtonElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const full = liveCount >= MAX_LIVE_FLASHES;
  const live = state.phase === 'live' && !full;
  const message = full
    ? t('camera.liveFull', { count: MAX_LIVE_FLASHES })
    : state.phase === 'error'
      ? t(`camera.${state.reason}`)
      : state.phase === 'stopped'
        ? t('camera.stopped')
        : null;

  // The shutter has the focus on arrival; where there is no camera, the gallery has it.
  useEffect(() => {
    if (!active) return;
    if (live) shutter.current?.focus();
    else if (message) gallery.current?.focus();
  }, [active, live, message]);

  // The shutter is off from the tap, not from the answer: a second tap takes no second photo.
  const [shooting, setShooting] = useState(false);
  const shot = useRef(false);

  async function shoot() {
    if (shot.current) return;
    shot.current = true;
    setShooting(true);
    try {
      const taken = await capture();
      if (typeof taken === 'string') return;
      onCaptured(taken.blob);
    } finally {
      shot.current = false;
      setShooting(false);
    }
  }

  function chosen(event: ChangeEvent<HTMLInputElement>) {
    const picked = event.target.files?.[0];
    event.target.value = '';
    if (picked) onPicked(picked);
  }

  const shown = failure ? t(`photo.${failure}`) : message;
  const canRetry =
    state.phase === 'stopped' ||
    (state.phase === 'error' &&
      (state.reason === 'denied' || state.reason === 'inUse' || state.reason === 'other'));

  return (
    <section className={styles.camera} aria-label={t('camera.region')}>
      <video
        ref={attachVideo}
        className={`${styles.video} ${mirrored ? styles.mirror : ''}`}
        playsInline
        muted
        autoPlay
        aria-hidden="true"
      />
      <div className={styles.bar}>
        <button type="button" className={styles.round} onClick={onClose} aria-label={t('close')}>
          <span aria-hidden="true">×</span>
        </button>
        <span className={styles.spacer} />
        {torchAvailable ? (
          <button
            type="button"
            className={styles.round}
            onClick={() => void toggleTorch()}
            aria-pressed={torchOn}
            aria-label={t('camera.torch')}
          >
            <span aria-hidden="true">☼</span>
          </button>
        ) : null}
        {canFlip && live ? (
          <button
            type="button"
            className={styles.round}
            onClick={flip}
            aria-label={t('camera.flip')}
          >
            <span aria-hidden="true">⟲</span>
          </button>
        ) : null}
      </div>

      {(state.phase === 'starting' || state.phase === 'asking') && !full ? (
        <output className={styles.note}>{t('camera.starting')}</output>
      ) : null}
      {shown ? (
        <p className={styles.note} role={failure ? 'alert' : 'status'}>
          {shown}{' '}
          {full ? (
            <Link href="/swipe/my-flashes" className={styles.noteLink}>
              {t('camera.myFlashes')}
            </Link>
          ) : null}
        </p>
      ) : null}
      {torchFailed ? <output className={styles.note}>{t('camera.torchFailed')}</output> : null}
      {busy ? <output className={styles.note}>{t('photo.preparing')}</output> : null}

      <div className={`${styles.dock} ${styles.cameraDock}`}>
        <input
          ref={file}
          type="file"
          accept="image/*"
          className="visually-hidden"
          tabIndex={-1}
          aria-hidden="true"
          onChange={chosen}
        />
        <button
          ref={gallery}
          type="button"
          className={styles.galleryButton}
          onClick={() => file.current?.click()}
          disabled={busy}
        >
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">
            <path
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinejoin="round"
              d="M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4"
            />
          </svg>
          <span>{t('camera.gallery')}</span>
        </button>
        <button
          ref={shutter}
          type="button"
          className={styles.shutter}
          onClick={() => void shoot()}
          disabled={!live || busy || shooting}
          aria-label={t('camera.shutter')}
        />
        {canRetry ? (
          <button type="button" className={styles.retryButton} onClick={restart}>
            {state.phase === 'stopped' ? t('camera.restart') : t('camera.retry')}
          </button>
        ) : (
          <span className={styles.spacer} />
        )}
      </div>
    </section>
  );
}
