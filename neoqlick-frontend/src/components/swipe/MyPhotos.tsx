'use client';

import { useTranslations } from 'next-intl';
import { useActionState, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import {
  deletePhotoAction,
  highlightPhotoAction,
  movePhotoAction,
  replacePhotoAction,
  type UploadResult,
} from '@/app/[locale]/swipe/actions';
import { Alert } from '@/components/ui/Alert';
import type { MyPhoto } from '@/lib/api/swipe';
import { formatDate } from '@/lib/format';
import { photoFrame } from '@/lib/photo-frame';
import type { AppLocale } from '@/i18n/routing';
import { initialFormState, type FormState } from '@/lib/forms';
import { focusAfterRemoval, hasOldMark, REFUSED_IMAGE, showsImage } from '@/lib/swipe-me';
import { PhotoUpload } from './PhotoUpload';
import { ProfileDialog } from './ProfileDialog';
import { Button } from '@/components/ui/Button';
import styles from './MyPhotos.module.css';

/** The tallest the large photo of the dialog may be (the same cap as `.large`'s max-height). */
const LARGE_PHOTO_MAX = 'min(50dvh, 28rem)';

type MyPhotosProps = {
  locale: AppLocale;
  /** The photos of this tab, in order. */
  photos: MyPhoto[];
  /** The tab: the album's photos move out of it, the public ones into it. */
  album: boolean;
  /** Whether any live photo, in either tab, still carries the old mark (the notice). */
  anyMarked: boolean;
  /** Whether a new photo can be added here (the account may upload). */
  canAdd: boolean;
  /** Why not, in words (no username yet): shown where the tile would be. */
  addNote: ReactNode;
  /** What may be uploaded: read in the dialog that uploads it. */
  rules: string;
  /** Sends a photo (the public or the album's action, bound to the language). */
  uploadAction: (formData: FormData) => Promise<UploadResult>;
};

type Open =
  // `index` is where the photo was in the list when it was opened.
  | { kind: 'photo'; id: string; index: number }
  | { kind: 'add' }
  // The open photo left the list: its dialog is closed, and the focus goes to `index` (a photo)
  // or, without one, to the plus tile or the heading.
  | { kind: 'gone'; index: number | null }
  | null;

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
  anyMarked,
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
  // What the person asked for, so it can be said once the photo is gone.
  const [intent, setIntent] = useState<'deleted' | 'moved' | 'replaced' | null>(null);
  const focused = useRef<Open>(null);
  const [announcement, setAnnouncement] = useState('');
  const opened = open?.kind === 'photo' ? photos.find((photo) => photo.id === open.id) : undefined;
  const stale = open?.kind === 'photo' && !opened;

  // A photo that left the list (deleted, or moved to the other tab) takes its dialog with it for
  // good, so it cannot open again by itself when the list changes (the moved photo is in the
  // other tab). The focus then goes to the photo that took its place, else the one before, else
  // the add tile.
  if (stale) {
    setOpen({ kind: 'gone', index: focusAfterRemoval(open.index, photos.length) });
    // Gone for another reason (another tab, the team): nothing the person did is announced.
    setAnnouncement(intent ? t(intent) : '');
  }
  useEffect(() => {
    if (open?.kind !== 'gone' || focused.current === open) return;
    focused.current = open;
    const target =
      open.index === null
        ? (addTile.current ?? heading.current)
        : tiles.current.get(photos[open.index]!.id);
    requestAnimationFrame(() => target?.focus());
  }, [open, photos]);

  function close(returnTo: () => HTMLElement | null | undefined) {
    setOpen(null);
    // After the dialog has closed, so the browser's own return of the focus doesn't win; and to
    // the heading when what opened it is gone (the plus tile when it is gone).
    requestAnimationFrame(() => (returnTo() ?? heading.current)?.focus());
  }

  return (
    <div>
      <p ref={heading} tabIndex={-1} className="visually-hidden">
        {t('count', { count: photos.length })}
      </p>
      {anyMarked ? <output className={styles.oldMarkNotice}>{t('oldMarkNotice')}</output> : null}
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
              onClick={() => {
                setIntent(null);
                setOpen({ kind: 'photo', id: photo.id, index });
              }}
            >
              {showsImage(photo) ? (
                // oxlint-disable-next-line nextjs/no-img-element -- private image through the BFF route
                <img
                  src={`/${locale}/swipe/img/${photo.id}`}
                  alt={t('photoAlt', { number: index + 1, status: t(`status.${photo.status}`) })}
                  className={styles.image}
                  loading="lazy"
                  decoding="async"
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
              {hasOldMark(photo) ? <span className={styles.oldMark}>{t('oldMark')}</span> : null}
              {photo.status === 'LIVE' && photo.inAlbum && photo.highlight ? (
                <span className={styles.badge}>{t('highlightBadge')}</span>
              ) : null}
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
      <output aria-live="polite" className="visually-hidden">
        {announcement}
      </output>

      {opened ? (
        <ProfileDialog
          labelledBy="my-photo-title"
          onClose={() => close(() => tiles.current.get(opened.id))}
        >
          <PhotoDetails
            key={opened.id}
            locale={locale}
            photo={opened}
            number={photos.indexOf(opened) + 1}
            onIntent={(kind) => {
              setIntent(kind);
              setAnnouncement('');
            }}
            onAnnounce={setAnnouncement}
            onGone={() => {
              setAnnouncement(intent ? t(intent) : '');
              close(() => tiles.current.get(opened.id));
            }}
          />
        </ProfileDialog>
      ) : null}
      {open?.kind === 'add' ? (
        <ProfileDialog labelledBy="my-photo-add" onClose={() => close(() => addTile.current)}>
          <h2 id="my-photo-add" className={styles.dialogTitle}>
            {album ? t('addToAlbum') : t('add')}
          </h2>
          <p className={styles.note}>{rules}</p>
          <PhotoUpload
            action={uploadAction}
            label={t(album ? 'pickAlbum' : 'pick')}
            submitLabel={t(album ? 'sendAlbum' : 'send')}
            sentLabel={t('sent')}
            crop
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
  onIntent,
  onAnnounce,
  onGone,
}: {
  locale: AppLocale;
  photo: MyPhoto;
  number: number;
  onIntent: (kind: 'deleted' | 'moved' | 'replaced') => void;
  onAnnounce: (message: string) => void;
  onGone: () => void;
}) {
  const t = useTranslations('Swipe.me.photos');
  const tu = useTranslations('Swipe.upload');
  const [confirming, setConfirming] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const replaceId = useId();
  const replaceButton = useRef<HTMLButtonElement>(null);
  const replaceHeading = useRef<HTMLHeadingElement>(null);
  // Opening the section or cancelling it takes the focused button away: focus follows.
  const replaceFocus = useRef<'heading' | 'button' | null>(null);
  useEffect(() => {
    if (replaceFocus.current === 'heading') replaceHeading.current?.focus();
    if (replaceFocus.current === 'button') replaceButton.current?.focus();
    replaceFocus.current = null;
  }, [replacing]);
  const deleteButton = useRef<HTMLButtonElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const nextHighlight = useRef<boolean | null>(null);
  // Pressing Delete takes its button away: the focus goes to Cancel, and back on Cancel.
  const focusAfter = useRef<'cancel' | 'delete' | null>(null);
  useEffect(() => {
    if (focusAfter.current === 'cancel') cancelButton.current?.focus();
    if (focusAfter.current === 'delete') deleteButton.current?.focus();
    focusAfter.current = null;
  }, [confirming]);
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
          // A 3:4 frame from the start (lib/photo-frame): no bars, and the dialog keeps the photo's
          // place while it loads.
          style={photoFrame(3, 4, LARGE_PHOTO_MAX)}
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
      {hasOldMark(photo) ? <p className={styles.oldMarkBadge}>{t('oldMark')}</p> : null}
      {hasOldMark(photo) ? (
        replacing ? (
          <section className={styles.replace} aria-labelledby={replaceId}>
            <h3 id={replaceId} ref={replaceHeading} tabIndex={-1} className={styles.replaceTitle}>
              {t('replaceTitle', { number })}
            </h3>
            <p className={styles.note}>{t('replaceHelp')}</p>
            {photo.inAlbum ? null : <p className={styles.note}>{t('replaceFirst')}</p>}
            <PhotoUpload
              action={replacePhotoAction.bind(null, locale, photo.id)}
              label={t('pick')}
              submitLabel={t('replaceSend')}
              sentLabel={t('replaced')}
              crop
              onSent={() => onIntent('replaced')}
            />
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                replaceFocus.current = 'button';
                setReplacing(false);
              }}
            >
              {t('cancel')}
            </Button>
          </section>
        ) : (
          <Button
            type="button"
            variant="secondary"
            ref={replaceButton}
            onClick={() => {
              replaceFocus.current = 'heading';
              setReplacing(true);
            }}
            aria-label={t('replaceFor', { number })}
          >
            {t('replace')}
          </Button>
        )
      ) : null}
      {photo.status === 'REJECTED' ? null : (
        <PhotoAction
          action={movePhotoAction.bind(null, locale, photo.id, !photo.inAlbum)}
          label={photo.inAlbum ? t('toPublic') : t('toAlbum')}
          pending={t('moving')}
          onSubmit={() => onIntent('moved')}
          onDone={onGone}
        />
      )}
      {photo.status === 'LIVE' && photo.inAlbum ? (
        <PhotoAction
          action={highlightPhotoAction.bind(null, locale, photo.id, !photo.highlight)}
          label={photo.highlight ? t('unhighlight') : t('highlight')}
          pending={t('highlighting')}
          onSubmit={() => {
            nextHighlight.current = !photo.highlight;
            onAnnounce('');
          }}
          onDone={() => {
            const target = nextHighlight.current ?? photo.highlight;
            nextHighlight.current = null;
            onAnnounce(t(target ? 'highlighted' : 'unhighlighted'));
          }}
        />
      ) : null}
      {confirming ? (
        <fieldset className={styles.confirm}>
          <legend className={styles.confirmText}>{t('deleteConfirm')}</legend>
          <div className={styles.row}>
            <PhotoAction
              action={deletePhotoAction.bind(null, locale, photo.id)}
              label={t('deleteYes')}
              pending={t('deleting')}
              danger
              onSubmit={() => onIntent('deleted')}
              onDone={onGone}
            />
            <Button
              ref={cancelButton}
              type="button"
              variant="ghost"
              onClick={() => {
                focusAfter.current = 'delete';
                setConfirming(false);
              }}
            >
              {t('cancel')}
            </Button>
          </div>
        </fieldset>
      ) : (
        <Button
          ref={deleteButton}
          type="button"
          variant="secondary"
          onClick={() => {
            focusAfter.current = 'cancel';
            setConfirming(true);
          }}
        >
          {t('delete')}
        </Button>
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
  onSubmit,
  onDone,
}: {
  action: (previous: FormState, formData: FormData) => Promise<FormState>;
  label: string;
  pending: string;
  danger?: boolean;
  onSubmit: () => void;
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
    <form action={run} onSubmit={onSubmit} className={styles.action}>
      {state.status === 'error' && state.message ? (
        <Alert tone="error">{state.message}</Alert>
      ) : null}
      <Button type="submit" variant={danger ? 'danger' : 'secondary'} disabled={isPending}>
        {isPending ? pending : label}
      </Button>
    </form>
  );
}
