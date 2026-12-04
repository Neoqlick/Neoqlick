'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useId, useRef, useState, useTransition } from 'react';
import { deleteMediaAction, updateMediaAction } from '@/app/[locale]/cruising/actions';
import { compressPhoto } from '@/components/swipe/compress';
import {
  canAddMedia,
  hasOldMark,
  hasProcessing,
  MAX_PHOTO_BYTES,
  MAX_VIDEO_BYTES,
  MAX_VIDEO_SECONDS,
  MEDIA_POLL_MS,
  mediaCounts,
  mediaErrorKey,
  mediaFailureKey,
  mediaFileEndpoint,
  mediaKindOf,
  mediaPosterEndpoint,
  mediaUploadEndpoint,
  MEDIA_ALBUMS,
  movedPosition,
  type MediaAlbum,
  type MediaLimits,
  type MyMedia,
} from '@/lib/cruising-media';
import type { AppLocale } from '@/i18n/routing';
import styles from './CruisingMedia.module.css';
import { readVideoDuration, uploadWithProgress } from './upload';

type MediaManagerProps = {
  locale: AppLocale;
  onHost: boolean;
  items: MyMedia[];
  limits: MediaLimits;
};

/**
 * My photos and videos in their two albums (the public profile and the private one shared from a
 * conversation): upload to one (with the consent each time and a progress bar), status, order,
 * cover, move to the other album and delete. The limits are per album. While something is
 * processing the page asks again every few seconds. A live photo that still carries the mark an
 * earlier version burned in says so and can be replaced by a new upload (a video is deleted and
 * uploaded again).
 */
export function MediaManager({ locale, onHost, items, limits }: MediaManagerProps) {
  const t = useTranslations('Cruising.media');
  const router = useRouter();
  const fileId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [consent, setConsent] = useState(false);
  const [album, setAlbum] = useState<MediaAlbum>('PUBLIC');
  const [progress, setProgress] = useState<number | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  // The marked photo the next upload replaces.
  const [replacing, setReplacing] = useState<string | null>(null);
  const replaceButtons = useRef(new Map<string, HTMLButtonElement>());
  // Where the focus goes once a replacement ends: the item's Replace button, else the file input.
  const focusAfterReplace = useRef<string | null>(null);
  const [pending, startTransition] = useTransition();

  const marked = items.filter(hasOldMark);
  // Only while that photo is still a live, marked one (a refresh may have changed it).
  const target = replacing ? (marked.find((item) => item.id === replacing) ?? null) : null;
  const counts = mediaCounts(items, album);
  const processing = hasProcessing(items);
  const uploading = progress !== null;
  const kind = file ? mediaKindOf(file) : null;
  // A replacement takes the place of its photo, so the limits do not apply to it.
  const full = !target && kind !== null && !canAddMedia(kind, counts, limits);

  useEffect(() => {
    if (!processing) return;
    const timer = setInterval(() => router.refresh(), MEDIA_POLL_MS);
    return () => clearInterval(timer);
  }, [processing, router]);

  // The button that was focused (Cancel) is gone, and an upload in progress disables the others.
  useEffect(() => {
    if (uploading || replacing !== null || focusAfterReplace.current === null) return;
    const id = focusAfterReplace.current;
    focusAfterReplace.current = null;
    (replaceButtons.current.get(id) ?? input.current)?.focus();
  }, [uploading, replacing]);

  function pick(chosen: File | undefined) {
    setMessage(null);
    setFile(chosen ?? null);
  }

  function startReplace(id: string) {
    setMessage(null);
    setFile(null);
    setConsent(false);
    if (input.current) input.current.value = '';
    setReplacing(id);
    input.current?.focus();
  }

  function stopReplace() {
    focusAfterReplace.current = replacing;
    setReplacing(null);
    setFile(null);
    if (input.current) input.current.value = '';
  }

  async function upload() {
    // Only a photo is replaced.
    if (!file || !kind || (target && kind !== 'PHOTO')) {
      setMessage({ ok: false, text: t('errors.invalid') });
      return;
    }
    setMessage(null);
    setProgress(0);
    try {
      let toSend: File = file;
      if (kind === 'PHOTO') {
        if (file.size > MAX_PHOTO_BYTES * 3) {
          setMessage({ ok: false, text: t('errors.tooLarge') });
          return;
        }
        try {
          toSend = await compressPhoto(file);
        } catch {
          setMessage({ ok: false, text: t('errors.invalid') });
          return;
        }
      } else {
        if (file.size > MAX_VIDEO_BYTES) {
          setMessage({ ok: false, text: t('errors.tooLarge') });
          return;
        }
        const seconds = await readVideoDuration(file);
        if (seconds !== null && seconds > MAX_VIDEO_SECONDS) {
          setMessage({ ok: false, text: t('errors.tooLong') });
          return;
        }
      }
      const form = new FormData();
      form.set('consent', 'true');
      form.set('album', target ? target.album : album);
      if (target) form.set('replaces', target.id);
      form.set('file', toSend, toSend.name);
      const { status } = await uploadWithProgress(mediaUploadEndpoint(locale), form, setProgress);
      if (status >= 200 && status < 300) {
        setMessage({
          ok: true,
          text: t(target ? 'replaced' : kind === 'VIDEO' ? 'sentVideo' : 'sentPhoto'),
        });
        setReplacing(null);
        setFile(null);
        setConsent(false);
        if (input.current) input.current.value = '';
        router.refresh();
      } else {
        setMessage({ ok: false, text: t(`errors.${mediaErrorKey(status, target !== null)}`) });
        // The photo changed or went meanwhile: show the list as it is now.
        // It can no longer be replaced: leave replace mode and drop the tick, so what was meant
        // as a replacement can't be sent as a plain upload.
        if (target && (status === 404 || status === 409)) {
          stopReplace();
          setConsent(false);
          router.refresh();
        }
      }
    } finally {
      setProgress(null);
    }
  }

  function change(run: () => ReturnType<typeof updateMediaAction>) {
    setMessage(null);
    startTransition(async () => {
      const result = await run();
      if (result.ok) router.refresh();
      else setMessage({ ok: false, text: result.message });
    });
  }

  const percent = Math.round((progress ?? 0) * 100);

  return (
    <div className={styles.state}>
      <p className={styles.counts}>
        <span>{t('perDay', { max: limits.perDay })}</span>
        <span>{t('perAlbum')}</span>
      </p>

      <div className={styles.upload}>
        {target ? (
          <div className={styles.replaceBar}>
            <p id={`${fileId}-replacing`}>{t('replacing', { ref: target.ref })}</p>
            <button
              type="button"
              className={styles.small}
              onClick={stopReplace}
              disabled={uploading}
            >
              {t('cancel')}
            </button>
          </div>
        ) : null}
        <fieldset className={styles.albumChoice} disabled={target !== null}>
          <legend className={styles.fieldLabel}>{t('albumLabel')}</legend>
          {MEDIA_ALBUMS.map((value) => (
            <label key={value} className={styles.albumOption}>
              <input
                type="radio"
                name={`${fileId}-album`}
                value={value}
                checked={(target ? target.album : album) === value}
                onChange={() => setAlbum(value)}
                disabled={uploading}
              />
              <span>
                <strong>{t(`album.${value}`)}</strong> {t(`albumHint.${value}`)}
              </span>
            </label>
          ))}
        </fieldset>
        <label htmlFor={fileId} className={styles.fieldLabel}>
          {t('fileLabel')}
        </label>
        <input
          ref={input}
          id={fileId}
          type="file"
          accept={
            target
              ? 'image/jpeg,image/png,image/webp'
              : 'image/jpeg,image/png,image/webp,video/mp4,video/quicktime,video/webm'
          }
          onChange={(event) => pick(event.target.files?.[0])}
          className={styles.file}
          disabled={uploading}
          aria-describedby={target ? `${fileId}-replacing ${fileId}-hint` : `${fileId}-hint`}
        />
        <p id={`${fileId}-hint`} className={styles.counts}>
          {t('fileHint', { seconds: MAX_VIDEO_SECONDS })}
        </p>
        <label className={styles.consent}>
          <input
            type="checkbox"
            checked={consent}
            onChange={(event) => setConsent(event.target.checked)}
            required
          />
          <span>{t('consent')}</span>
        </label>
        {full ? <p className={styles.error}>{t('errors.limit')}</p> : null}
        <button
          type="button"
          className={styles.send}
          onClick={() => void upload()}
          disabled={!file || !consent || uploading || full}
        >
          {uploading ? t('sending') : target ? t('sendReplace') : t('send')}
        </button>
        {uploading ? (
          <div>
            <progress
              className={styles.progress}
              value={percent}
              max={100}
              aria-label={t('progress')}
            />
            <span>{t('percent', { percent })}</span>
          </div>
        ) : null}
        {message ? (
          <output className={message.ok ? styles.ok : styles.error}>{message.text}</output>
        ) : null}
      </div>

      {items.length === 0 ? <p className={styles.empty}>{t('empty')}</p> : null}
      {marked.length > 0 ? (
        <output className={styles.oldMarkNotice}>{t('oldMarkNotice')}</output>
      ) : null}
      {MEDIA_ALBUMS.map((each) => {
        const albumItems = items.filter((item) => item.album === each);
        const albumCounts = mediaCounts(items, each);
        return (
          <div key={each} className={styles.albumGroup}>
            <h3 className={styles.albumTitle}>{t(`album.${each}`)}</h3>
            <p className={styles.counts}>
              <span>{t('photosCount', { count: albumCounts.photos, max: limits.photos })}</span>
              <span>{t('videosCount', { count: albumCounts.videos, max: limits.videos })}</span>
            </p>
            {albumItems.length === 0 ? <p className={styles.empty}>{t('albumEmpty')}</p> : null}
            <ul className={styles.items} aria-label={t(`listLabel.${each}`)}>
              {albumItems.map((item, index) => {
                const up = movedPosition(items, item.id, -1);
                const down = movedPosition(items, item.id, 1);
                const thumb =
                  item.status === 'LIVE' || item.status === 'HIDDEN'
                    ? item.kind === 'VIDEO'
                      ? mediaPosterEndpoint(locale, onHost, item.id)
                      : mediaFileEndpoint(locale, onHost, item.id)
                    : null;
                return (
                  <li key={item.id} className={styles.item}>
                    <div className={styles.thumb}>
                      {thumb ? (
                        // A private image through the BFF route: next/image can't optimise it.
                        // oxlint-disable-next-line nextjs/no-img-element
                        <img src={thumb} alt="" loading="lazy" draggable={false} />
                      ) : (
                        <span>{t(`kind.${item.kind}`)}</span>
                      )}
                    </div>
                    <div className={styles.itemBody}>
                      <p>
                        <strong>{t(`kind.${item.kind}`)}</strong> ·{' '}
                        <span
                          className={
                            item.status === 'LIVE'
                              ? `${styles.status} ${styles.statusLive}`
                              : styles.status
                          }
                        >
                          {t(`status.${item.status}`)}
                        </span>
                        {item.cover ? ` · ${t('cover')}` : ''}
                      </p>
                      {hasOldMark(item) ? (
                        <p className={styles.oldMarkBadge}>{t('oldMark')}</p>
                      ) : null}
                      <p className={styles.counts}>
                        <span>{t('ref', { ref: item.ref })}</span>
                        {item.durationSeconds !== null ? (
                          <span>
                            {t('duration', { seconds: Math.round(item.durationSeconds) })}
                          </span>
                        ) : null}
                      </p>
                      <p className={styles.counts}>{t(`explain.${item.status}`)}</p>
                      {item.status === 'FAILED' ? (
                        <p className={styles.error}>
                          {t(`failures.${mediaFailureKey(item.failure)}`)}
                        </p>
                      ) : null}
                      <div className={styles.row}>
                        <button
                          type="button"
                          className={styles.small}
                          disabled={pending || up === null}
                          onClick={() =>
                            up !== null &&
                            change(() => updateMediaAction(locale, item.id, { position: up }))
                          }
                          aria-label={t('moveUpFor', { number: index + 1 })}
                        >
                          {t('moveUp')}
                        </button>
                        <button
                          type="button"
                          className={styles.small}
                          disabled={pending || down === null}
                          onClick={() =>
                            down !== null &&
                            change(() => updateMediaAction(locale, item.id, { position: down }))
                          }
                          aria-label={t('moveDownFor', { number: index + 1 })}
                        >
                          {t('moveDown')}
                        </button>
                        {item.album === 'PUBLIC' &&
                        item.kind === 'PHOTO' &&
                        item.status === 'LIVE' &&
                        !item.cover ? (
                          <button
                            type="button"
                            className={styles.small}
                            disabled={pending}
                            onClick={() =>
                              change(() => updateMediaAction(locale, item.id, { cover: true }))
                            }
                          >
                            {t('makeCover')}
                          </button>
                        ) : null}
                        <button
                          type="button"
                          className={styles.small}
                          disabled={pending}
                          onClick={() =>
                            change(() =>
                              updateMediaAction(locale, item.id, {
                                album: item.album === 'PUBLIC' ? 'PRIVATE' : 'PUBLIC',
                              }),
                            )
                          }
                        >
                          {t(item.album === 'PUBLIC' ? 'moveToPrivate' : 'moveToPublic')}
                        </button>
                        {hasOldMark(item) && item.kind === 'PHOTO' ? (
                          <button
                            type="button"
                            ref={(element) => {
                              if (element) replaceButtons.current.set(item.id, element);
                              else replaceButtons.current.delete(item.id);
                            }}
                            className={styles.small}
                            disabled={pending || uploading}
                            onClick={() => startReplace(item.id)}
                            aria-label={t('replaceFor', { number: index + 1 })}
                          >
                            {t('replace')}
                          </button>
                        ) : null}
                        {confirming === item.id ? (
                          <>
                            <button
                              type="button"
                              className={styles.small}
                              disabled={pending}
                              onClick={() => {
                                setConfirming(null);
                                change(() => deleteMediaAction(locale, item.id));
                              }}
                            >
                              {t('deleteConfirm')}
                            </button>
                            <button
                              type="button"
                              className={styles.small}
                              onClick={() => setConfirming(null)}
                            >
                              {t('cancel')}
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            className={styles.small}
                            disabled={pending}
                            onClick={() => setConfirming(item.id)}
                          >
                            {t('delete')}
                          </button>
                        )}
                      </div>
                      {confirming === item.id ? (
                        <p className={styles.counts} role="alert">
                          {t('deleteLead')}
                        </p>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}
    </div>
  );
}
