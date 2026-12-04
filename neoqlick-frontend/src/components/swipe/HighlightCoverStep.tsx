'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import type { CoverCrop } from '@/app/[locale]/swipe/highlight/actions';
import {
  cropOf,
  initialView,
  isTooSmall,
  maxZoomFor,
  type CropView,
  type Size,
} from '@/lib/photo-crop';
import { COVER_CROP } from '@/lib/swipe-highlights';
import { readPhotoSize } from './compress';
import { PhotoCropper } from './PhotoCropper';
import styles from './Highlights.module.css';

type Source =
  { state: 'loading' } | { state: 'failed' } | { state: 'ready'; url: string; shown: Size };

type HighlightCoverStepProps = {
  /** The Flashes the cover may come from (one of them). */
  flashIds: string[];
  /** The picture of one of those Flashes, read at its own size to cut the cover from. */
  fileHref: (flashId: string) => string;
  /** Names the radio group of a choice between several Flashes. */
  groupId: string;
  busy: boolean;
  error: string | null;
  /** What the main button says ("Create", "Save cover"). */
  submitLabel: string;
  onSubmit: (coverFlashId: string, crop: CoverCrop | undefined) => void;
  onBack: () => void;
};

/**
 * The cover of a Destacado (6.2.1.20 item 7): one of its Flashes (a choice when there are several),
 * cut to a square with the existing cropper, or the whole picture. The crop is the API's: four
 * fractions of the stored picture, which makes the 400x400 cover on the server.
 */
export function HighlightCoverStep({
  flashIds,
  fileHref,
  groupId,
  busy,
  error,
  submitLabel,
  onSubmit,
  onBack,
}: HighlightCoverStepProps) {
  const t = useTranslations('Swipe.highlights');
  const [coverId, setCoverId] = useState(flashIds[0]!);
  // What was read, and for which Flash: a choice of another Flash is "loading" until it arrives.
  const [loaded, setLoaded] = useState<{ id: string; source: Source } | null>(null);
  const [view, setView] = useState<CropView>(initialView);
  // The latest address builder, read by the loading (an inline function must not reload it).
  const fileHrefRef = useRef(fileHref);
  useEffect(() => {
    fileHrefRef.current = fileHref;
  });

  useEffect(() => {
    const run = { current: true, url: null as string | null };
    (async () => {
      let source: Source;
      try {
        const response = await fetch(fileHrefRef.current(coverId), { cache: 'no-store' });
        if (!response.ok) throw new Error('picture');
        const blob = await response.blob();
        const shown = await readPhotoSize(
          new File([blob], 'flash.webp', { type: blob.type || 'image/webp' }),
        );
        run.url = URL.createObjectURL(blob);
        source = { state: 'ready', url: run.url, shown };
      } catch {
        source = { state: 'failed' };
      }
      if (run.current) setLoaded({ id: coverId, source });
      else if (run.url) URL.revokeObjectURL(run.url);
    })();
    return () => {
      run.current = false;
      if (run.url) URL.revokeObjectURL(run.url);
    };
  }, [coverId]);

  const source: Source = loaded?.id === coverId ? loaded.source : { state: 'loading' };
  const shown = source.state === 'ready' ? source.shown : null;
  const tooSmall = shown ? isTooSmall(shown, shown, COVER_CROP) : false;
  const maxZoom = shown ? maxZoomFor(shown, shown, COVER_CROP) : 1;

  function submitCrop() {
    if (!shown) return;
    const crop = cropOf(view, shown, maxZoom, COVER_CROP);
    // Rounded as the form's `crop` is, and never leaving the picture after rounding.
    const r = (n: number) => Math.round(n * 1e6) / 1e6;
    const w = r(crop.w);
    const h = r(crop.h);
    onSubmit(coverId, {
      x: Math.min(Math.max(r(crop.x), 0), 1 - w),
      y: Math.min(Math.max(r(crop.y), 0), 1 - h),
      w,
      h,
    });
  }

  return (
    <div className={styles.pickerForm}>
      {flashIds.length > 1 ? (
        <fieldset className={styles.coverChoice}>
          <legend className={styles.pickerLead}>{t('coverFrom')}</legend>
          {flashIds.map((id, index) => (
            <label key={id} className={styles.coverOption}>
              <input
                type="radio"
                name={`${groupId}-cover`}
                checked={coverId === id}
                onChange={() => {
                  setCoverId(id);
                  setView(initialView());
                }}
              />
              {/* oxlint-disable-next-line nextjs/no-img-element -- a private picture through the BFF route */}
              <img
                src={fileHref(id)}
                alt={t('coverOption', { number: index + 1 })}
                className={styles.coverThumb}
                loading="lazy"
                draggable={false}
              />
            </label>
          ))}
        </fieldset>
      ) : null}
      {source.state === 'loading' ? <output>{t('loading')}</output> : null}
      {source.state === 'failed' ? (
        <p role="alert" className={styles.pickerError}>
          {t('errors.picture')}
        </p>
      ) : null}
      {source.state === 'ready' && !tooSmall ? (
        <PhotoCropper
          src={source.url}
          shown={source.shown}
          maxZoom={maxZoom}
          view={view}
          onChange={setView}
          spec={COVER_CROP}
        />
      ) : null}
      {source.state === 'ready' && tooSmall ? (
        <p className={styles.pickerLead}>{t('coverTooSmall')}</p>
      ) : null}
      {error ? (
        <p role="alert" className={styles.pickerError}>
          {error}
        </p>
      ) : null}
      <div className={styles.pickerActions}>
        <button
          type="button"
          className={styles.primary}
          disabled={busy || source.state !== 'ready' || tooSmall}
          onClick={submitCrop}
        >
          {busy ? t('saving') : submitLabel}
        </button>
        <button
          type="button"
          className={styles.ghost}
          disabled={busy}
          onClick={() => onSubmit(coverId, undefined)}
        >
          {t('useWhole')}
        </button>
        <button type="button" className={styles.ghost} disabled={busy} onClick={onBack}>
          {t('back')}
        </button>
      </div>
    </div>
  );
}
