'use client';

import { useTranslations } from 'next-intl';
import { useActionState, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  deletePhotoAction,
  movePhotoAction,
  type UploadResult,
} from '@/app/[locale]/swipe/actions';
import { Alert } from '@/components/ui/Alert';
import type { MyPhoto } from '@/lib/api/swipe';
import { formatDate } from '@/lib/format';
import type { SiteLocale } from '@/i18n/routing';
import { initialFormState, type FormState } from '@/lib/forms';
import { focusAfterRemoval, REFUSED_IMAGE, showsImage } from '@/lib/swipe-me';
import { PhotoUpload } from './PhotoUpload';
import { ProfileDialog } from './ProfileDialog';
import styles from './MyPhotos.module.css';

type MyPhotosProps = {
  locale: SiteLocale;
  /** The photos of this tab, in order. */
  photos: MyPhoto[];
  /** The tab: the album's photos move out of it, the public ones into it. */
  album: boolean;
  /** Whether a new photo can be added here (allowed, and below the limit). */
  canAdd: boolean;
  /** Why not, in words (full, or no username yet): shown where the tile would be. */
  addNote: ReactNode;
  /** What may be uploaded: read in the dialog that uploads it. */
  rules: string;
  /** Sends a photo (the public or the album's action, bound to the language). */
  uploadAction: (formData: FormData) => Promise<UploadResult>;
};

type Open = { kind: 'photo'; id: string } | { kind: 'add' } | null;

/**
 * My photos as a grid of three: each tile opens its photo in a dialog with its state, its
 * reference and date and what can be done (move, delete after confirming); the plus tile adds
 * one. Focus goes back to the tile that opened a dialog, and to the next photo when that one is
 * gone (deleted or moved).
 */
export function MyPhotos({
  locale,
  photos,
  album,
  canAdd,
  addNote,
  rules,
  uploadAction,
}: MyPhotosProps) {
  const t = useTranslations('Swipe.me.photos');
  const [open, setOpen] = useState<Open>(null);
  const tiles = useRef(new Map<string, HTMLButtonElement>());
  const addTile = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLParagraphElement>(null);
  const lastIndex = useRef(-1);
  // The photo whose leaving was already answered with a move of the focus.
  const handled = useRef<string | null>(null);
  const opened = open?.kind === 'photo' ? photos.find((photo) => photo.id === open.id) : undefined;
  const stale = open?.kind === 'photo' && !opened;

  // Where the open photo is, so that its place is known once it has left the list.
  useEffect(() => {
    if (opened) lastIndex.current = photos.indexOf(opened);
  }, [opened, photos]);

  // A photo that left the list (deleted, or moved to the other tab) takes its dialog with it, and
  // the focus goes to the photo that took its place, else the one before, else the add tile.
  useEffect(() => {
    if (!open || open.kind !== 'photo' || !stale || handled.current === open.id) return;
    handled.current = open.id;
    const index = focusAfterRemoval(lastIndex.current, photos.length);
    const target =
      index === null ? (addTile.current ?? heading.current) : tiles.current.get(photos[index]!.id);
    requestAnimationFrame(() => target?.focus());
  }, [stale, open, photos]);

  function close(returnTo?: HTMLElement | null) {
    setOpen(null);
    // After the dialog has closed, so the browser's own return of the focus doesn't win.
    requestAnimationFrame(() => returnTo?.focus());
  }

  return (
    <div>
      <p ref={heading} tabIndex={-1} className="visually-hidden">
        {t('count', { count: photos.length })}
      </p>
      <ul className={styles.grid}>
        {photos.map((photo, index) => (
          <li key={photo.id}>
            <button
              type="button"
              ref={(element) => {
                if (element) tiles.current.set(photo.id, element);
                else tiles.current.delete(photo.id);
              }}
              className={styles.tile}
              onClick={() => setOpen({ kind: 'photo', id: photo.id })}
            >
              {showsImage(photo) ? (
                // oxlint-disable-next-line nextjs/no-img-element -- private image through the BFF route
                <img
                  src={`/${locale}/swipe/img/${photo.id}`}
                  alt={t('photoAlt', { number: index + 1, status: t(`status.${photo.status}`) })}
                  className={styles.image}
                  draggable={false}
                />
              ) : (
                <span className={styles.placeholder}>
                  {t('photoAlt', { number: index + 1, status: t(`status.${photo.status}`) })}
                </span>
              )}
              {/* Without the image the tile says its state itself. */}
              {photo.status === 'LIVE' || !showsImage(photo) ? null : (
                <span className={`${styles.badge} ${styles[`badge${photo.status}`] ?? ''}`}>
                  {t(`status.${photo.status}`)}
                </span>
              )}
            </button>
          </li>
        ))}
        {canAdd ? (
          <li>
            <button
              type="button"
              ref={addTile}
              className={`${styles.tile} ${styles.add}`}
              onClick={() => setOpen({ kind: 'add' })}
            >
              <span aria-hidden="true" className={styles.plus}>
                +
              </span>
              <span>{album ? t('addToAlbum') : t('add')}</span>
            </button>
          </li>
        ) : null}
      </ul>
      {canAdd ? null : addNote}

      {opened ? (
        <ProfileDialog
          labelledBy="my-photo-title"
          onClose={() => close(tiles.current.get(opened.id))}
        >
          <PhotoDetails
            key={opened.id}
            locale={locale}
            photo={opened}
            number={photos.indexOf(opened) + 1}
            onGone={() => close(tiles.current.get(opened.id))}
          />
        </ProfileDialog>
      ) : null}
      {open?.kind === 'add' ? (
        <ProfileDialog labelledBy="my-photo-add" onClose={() => close(addTile.current)}>
          <h2 id="my-photo-add" className={styles.dialogTitle}>
            {album ? t('addToAlbum') : t('add')}
          </h2>
          <p className={styles.note}>{rules}</p>
          <PhotoUpload
            action={uploadAction}
            label={t(album ? 'pickAlbum' : 'pick')}
            consentLabel={t('consent')}
            submitLabel={t(album ? 'sendAlbum' : 'send')}
            sentLabel={t('sent')}
          />
        </ProfileDialog>
      ) : null}
    </div>
  );
}

/** One photo's state and what can be done with it. */
function PhotoDetails({
  locale,
  photo,
  number,
  onGone,
}: {
  locale: SiteLocale;
  photo: MyPhoto;
  number: number;
  onGone: () => void;
}) {
  const t = useTranslations('Swipe.me.photos');
  const tu = useTranslations('Swipe.upload');
  const [confirming, setConfirming] = useState(false);
  const status = t(`status.${photo.status}`);

  return (
    <>
      <h2 id="my-photo-title" className={styles.dialogTitle}>
        {t('dialogTitle', { number })}
      </h2>
      {showsImage(photo) ? (
        // oxlint-disable-next-line nextjs/no-img-element -- private image through the BFF route
        <img
          src={`/${locale}/swipe/img/${photo.id}`}
          alt={t('photoAlt', { number, status })}
          className={styles.large}
          draggable={false}
        />
      ) : null}
      <dl className={styles.facts}>
        <div>
          <dt>{t('state')}</dt>
          <dd>{status}</dd>
        </div>
        {photo.status === 'REJECTED' && photo.rejectReason ? (
          <div>
            <dt>{t('reason')}</dt>
            <dd>{photo.rejectReason === REFUSED_IMAGE ? tu('blocked') : photo.rejectReason}</dd>
          </div>
        ) : null}
        <div>
          <dt>{t('reference')}</dt>
          <dd>
            <code>{photo.ref}</code>
          </dd>
        </div>
        <div>
          <dt>{t('date')}</dt>
          <dd>{formatDate(photo.createdAt, locale)}</dd>
        </div>
      </dl>
      {photo.status === 'REJECTED' ? null : (
        <PhotoAction
          action={movePhotoAction.bind(null, locale, photo.id, !photo.inAlbum)}
          label={photo.inAlbum ? t('toPublic') : t('toAlbum')}
          pending={t('moving')}
          onDone={onGone}
        />
      )}
      {confirming ? (
        <fieldset className={styles.confirm}>
          <legend className={styles.confirmText}>{t('deleteConfirm')}</legend>
          <div className={styles.row}>
            <PhotoAction
              action={deletePhotoAction.bind(null, locale, photo.id)}
              label={t('deleteYes')}
              pending={t('deleting')}
              danger
              onDone={onGone}
            />
            <button type="button" className={styles.secondary} onClick={() => setConfirming(false)}>
              {t('cancel')}
            </button>
          </div>
        </fieldset>
      ) : (
        <button type="button" className={styles.secondary} onClick={() => setConfirming(true)}>
          {t('delete')}
        </button>
      )}
    </>
  );
}

/** A button that runs a photo's action and, when it worked, tells the grid the photo is gone. */
function PhotoAction({
  action,
  label,
  pending,
  danger = false,
  onDone,
}: {
  action: (previous: FormState, formData: FormData) => Promise<FormState>;
  label: string;
  pending: string;
  danger?: boolean;
  onDone: () => void;
}) {
  const [state, run, isPending] = useActionState(action, initialFormState);
  const done = state.status === 'success';
  const latest = useRef(onDone);
  useEffect(() => {
    latest.current = onDone;
  });
  useEffect(() => {
    if (done) latest.current();
  }, [done]);
  return (
    <form action={run} className={styles.action}>
      {state.status === 'error' && state.message ? (
        <Alert tone="error">{state.message}</Alert>
      ) : null}
      <button
        type="submit"
        className={danger ? styles.danger : styles.secondary}
        disabled={isPending}
      >
        {isPending ? pending : label}
      </button>
    </form>
  );
}
