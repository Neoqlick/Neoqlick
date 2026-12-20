'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Chip } from '@/components/ui/Chip';
import { PhotoCropper } from '@/components/swipe/PhotoCropper';
import { cropOf, FLASH_CROP, maxZoomFor, type CropView } from '@/lib/photo-crop';
import { CSS_APPROXIMATION, FLASH_FILTERS, type FlashFilter } from '@/lib/flash-composer/filters';
import type { PreparedPhoto } from '@/lib/flash-composer/photo-io';
import { drawFrame, workingWidth } from '@/lib/flash-composer/preview';
import styles from './Composer.module.css';

/** How far a finger must travel sideways to change the filter. */
const SWIPE_PX = 48;

type EditorStepProps = {
  photo: PreparedPhoto;
  view: CropView;
  onView: (view: CropView) => void;
  filter: FlashFilter;
  onFilter: (filter: FlashFilter) => void;
  readable: boolean;
  onRetake: () => void;
  onClose: () => void;
  onNext: () => void;
  /** Something the person must hear (a live region). */
  announce: (text: string) => void;
};

/** The editor: the frame with its filter, the Crop tool, the filter strip and Next. */
export function EditorStep({
  photo,
  view,
  onView,
  filter,
  onFilter,
  readable,
  onRetake,
  onClose,
  onNext,
  announce,
}: EditorStepProps) {
  const t = useTranslations('FlashComposer');
  const [cropping, setCropping] = useState(false);
  const maxZoom = maxZoomFor(photo.size, photo.size, FLASH_CROP);
  const crop = cropOf(view, photo.size, maxZoom, FLASH_CROP);
  const frame = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const strip = useRef<HTMLFieldSetElement>(null);
  const [filtered, setFiltered] = useState(true);
  const name = t(`filters.${filter}`);

  // Redraws the frame when the crop or the filter changes, at the size it is shown (at most 1080 wide).
  useEffect(() => {
    const element = canvas.current;
    const box = frame.current;
    if (!element || !box || cropping) return;
    const width = workingWidth(box.clientWidth || 360, window.devicePixelRatio || 1);
    element.width = width;
    element.height = Math.round((width * 16) / 9);
    setFiltered(drawFrame(element, photo.image, crop, filter, readable));
  }, [photo, crop.x, crop.y, crop.w, crop.h, filter, readable, cropping]); // eslint-disable-line react-hooks/exhaustive-deps

  // Which end of the filter row has more filters: that end fades out (as the account tabs do).
  useEffect(() => {
    const row = strip.current;
    if (!row) return;
    const mark = () => {
      row.dataset.fadeStart = String(row.scrollLeft > 1);
      row.dataset.fadeEnd = String(row.scrollLeft + row.clientWidth < row.scrollWidth - 1);
    };
    mark();
    // A filter reached by keyboard is brought fully in, clear of the fade.
    const reveal = (event: FocusEvent) =>
      (event.target as HTMLElement).scrollIntoView({ block: 'nearest', inline: 'nearest' });
    row.addEventListener('scroll', mark, { passive: true });
    row.addEventListener('focusin', reveal);
    const sizes = new ResizeObserver(mark);
    sizes.observe(row);
    return () => {
      row.removeEventListener('scroll', mark);
      row.removeEventListener('focusin', reveal);
      sizes.disconnect();
    };
  }, [cropping]);

  function change(next: FlashFilter) {
    onFilter(next);
    announce(t('editor.filterAnnounce', { filter: t(`filters.${next}`) }));
  }

  /** One filter along the strip (never past its ends), from an arrow key or a sideways swipe. */
  function step(by: 1 | -1) {
    const at = FLASH_FILTERS.indexOf(filter) + by;
    const next = FLASH_FILTERS[at];
    if (next) change(next);
  }
  const swipe = useRef<{ x: number; y: number } | null>(null);
  return (
    <section className={styles.editor} aria-label={t('editor.region')}>
      <div className={styles.bar}>
        <Button variant="ghost" onDark iconOnly onClick={onClose} aria-label={t('close')}>
          <span aria-hidden="true">×</span>
        </Button>
        <span className={styles.spacer} />
        <Button variant="secondary" size="sm" onDark onClick={onRetake}>
          {t('editor.retake')}
        </Button>
        <Button
          variant="secondary"
          size="sm"
          onDark
          onClick={() => {
            if (cropping) announce(t('editor.cropChanged'));
            setCropping(!cropping);
          }}
        >
          {cropping ? t('editor.cropDone') : t('editor.crop')}
        </Button>
      </div>

      {cropping ? (
        <div className={styles.cropper}>
          <PhotoCropper
            src={photo.url}
            shown={photo.size}
            maxZoom={maxZoom}
            view={view}
            onChange={onView}
            spec={FLASH_CROP}
            label={t('editor.cropArea')}
          />
        </div>
      ) : (
        <div
          ref={frame}
          className={styles.stage}
          onPointerDown={(event) => {
            swipe.current = { x: event.clientX, y: event.clientY };
          }}
          onPointerCancel={() => {
            swipe.current = null;
          }}
          onPointerUp={(event) => {
            const from = swipe.current;
            swipe.current = null;
            if (!from) return;
            const dx = event.clientX - from.x;
            const dy = event.clientY - from.y;
            // A clear sideways stroke: left goes to the next filter, right to the one before.
            if (Math.abs(dx) >= SWIPE_PX && Math.abs(dx) > 1.5 * Math.abs(dy)) {
              step(dx < 0 ? 1 : -1);
            }
          }}
        >
          {/* The keyboard's and the screen reader's way to the same change: arrows on a slider. */}
          <input
            type="range"
            className={`visually-hidden ${styles.filterSlider}`}
            aria-label={t('editor.stage')}
            min={0}
            max={FLASH_FILTERS.length - 1}
            step={1}
            value={FLASH_FILTERS.indexOf(filter)}
            aria-valuetext={name}
            onChange={(event) => {
              const next = FLASH_FILTERS[Number(event.target.value)];
              if (next) change(next);
            }}
          />
          <canvas
            ref={canvas}
            className={styles.canvas}
            aria-hidden="true"
            style={!filtered ? { filter: CSS_APPROXIMATION[filter] } : undefined}
          />
        </div>
      )}

      <p className="visually-hidden">{t('editor.preview', { filter: name })}</p>
      {!readable || !filtered ? (
        <output className={styles.note}>{t('editor.limited')}</output>
      ) : null}

      {!cropping ? (
        <div className={styles.dock}>
          <fieldset ref={strip} className={styles.filters}>
            <legend className="visually-hidden">{t('editor.filters')}</legend>
            {FLASH_FILTERS.map((one) => (
              <FilterButton
                key={one}
                filter={one}
                label={t(`filters.${one}`)}
                active={filter === one}
                photo={photo}
                crop={crop}
                readable={readable}
                onPick={() => change(one)}
              />
            ))}
          </fieldset>
          <div className={styles.nextBar}>
            <Button onDark onClick={onNext}>
              {t('editor.next')}
            </Button>
          </div>
        </div>
      ) : null}
    </section>
  );
}

/** One filter of the strip, with a small thumbnail drawn once (a name only where pixels can't be read). */
function FilterButton({
  filter,
  label,
  active,
  photo,
  crop,
  readable,
  onPick,
}: {
  filter: FlashFilter;
  label: string;
  active: boolean;
  photo: PreparedPhoto;
  crop: { x: number; y: number; w: number; h: number };
  readable: boolean;
  onPick: () => void;
}) {
  const thumb = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const element = thumb.current;
    if (!element || !readable) return;
    element.width = 54;
    element.height = 96;
    drawFrame(element, photo.image, crop, filter, true);
  }, [photo, crop.x, crop.y, crop.w, crop.h, filter, readable]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Chip onDark pressed={active} onClick={onPick}>
      {readable ? <canvas ref={thumb} className={styles.thumb} aria-hidden="true" /> : null}
      <span>{label}</span>
    </Chip>
  );
}
