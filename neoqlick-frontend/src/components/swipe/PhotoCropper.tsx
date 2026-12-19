'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useId, useRef, type CSSProperties } from 'react';
import {
  cropOf,
  panView,
  PROFILE_CROP,
  zoomView,
  type CropSpec,
  type CropView,
  type Size,
} from '@/lib/photo-crop';
import styles from './PhotoCropper.module.css';

type PhotoCropperProps = {
  /** The photo (a blob: URL), shown turned the right way up. */
  src: string;
  /** Its size as shown, after EXIF rotation. */
  shown: Size;
  maxZoom: number;
  view: CropView;
  onChange: (view: CropView) => void;
  /** The proportion and minimum of the crop: 3:4 for a Swipe photo (the default), 9:16 for a Flash. */
  spec?: CropSpec;
  /** The window's own label, when it is not the 3:4 one of a profile photo. */
  label?: string;
};

/** One zoom step of the buttons and of + and -. */
const ZOOM_STEP = 0.25;
/** One arrow press moves the photo this share of the window. */
const KEY_STEP = 0.1;

/**
 * A fixed window (3:4, or 9:16 for a Flash) over the photo. The person drags the photo (mouse or touch), pinches, scrolls
 * the wheel, moves the slider or uses the keyboard; the photo always covers the window.
 */
export function PhotoCropper({
  src,
  shown,
  maxZoom,
  view,
  onChange,
  spec = PROFILE_CROP,
  label,
}: PhotoCropperProps) {
  const t = useTranslations('Swipe.upload');
  const helpId = useId();
  const sliderId = useId();
  const area = useRef<HTMLDivElement>(null);
  // The latest view, so several events between two renders add up.
  const current = useRef(view);
  current.current = view;
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ distance: number; zoom: number } | null>(null);

  const crop = cropOf(view, shown, maxZoom, spec);

  function apply(next: CropView) {
    current.current = next;
    onChange(next);
  }

  function windowRect(): DOMRect | null {
    const rect = area.current?.getBoundingClientRect();
    return rect && rect.width > 0 && rect.height > 0 ? rect : null;
  }

  // The wheel zooms towards the pointer; React's wheel listener is passive, so this one is native.
  useEffect(() => {
    const node = area.current;
    if (!node) return undefined;
    function onWheel(event: WheelEvent) {
      const rect = windowRect();
      if (!rect) return;
      event.preventDefault();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 400 : 1;
      const factor = Math.exp((-event.deltaY * unit) / 300);
      const fx = (event.clientX - rect.left) / rect.width;
      const fy = (event.clientY - rect.top) / rect.height;
      apply(zoomView(current.current, current.current.zoom * factor, fx, fy, shown, maxZoom, spec));
    }
    node.addEventListener('wheel', onWheel, { passive: false });
    return () => node.removeEventListener('wheel', onWheel);
    // `apply` only reads refs and the stable props below.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [shown, maxZoom, spec]);

  function onPointerDown(event: React.PointerEvent<HTMLDivElement>) {
    event.currentTarget.setPointerCapture(event.pointerId);
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      pinch.current = {
        distance: Math.hypot(a!.x - b!.x, a!.y - b!.y),
        zoom: current.current.zoom,
      };
    }
  }

  function onPointerMove(event: React.PointerEvent<HTMLDivElement>) {
    const before = pointers.current.get(event.pointerId);
    const rect = windowRect();
    if (!before || !rect) return;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.current.size >= 2 && pinch.current) {
      const [a, b] = [...pointers.current.values()];
      const distance = Math.hypot(a!.x - b!.x, a!.y - b!.y);
      if (pinch.current.distance < 1) return;
      const fx = ((a!.x + b!.x) / 2 - rect.left) / rect.width;
      const fy = ((a!.y + b!.y) / 2 - rect.top) / rect.height;
      apply(
        zoomView(
          current.current,
          pinch.current.zoom * (distance / pinch.current.distance),
          fx,
          fy,
          shown,
          maxZoom,
          spec,
        ),
      );
      return;
    }
    apply(
      panView(
        current.current,
        event.clientX - before.x,
        event.clientY - before.y,
        rect.width,
        shown,
        maxZoom,
        spec,
      ),
    );
  }

  function onPointerEnd(event: React.PointerEvent<HTMLDivElement>) {
    pointers.current.delete(event.pointerId);
    pinch.current = null;
    // One finger stays down after a pinch: it carries on as a drag from where it is.
  }

  function zoomBy(delta: number) {
    apply(zoomView(current.current, current.current.zoom + delta, 0.5, 0.5, shown, maxZoom, spec));
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    const step = KEY_STEP * 100;
    const moves: Record<string, [number, number]> = {
      // The photo moves the way the key points, as when it is dragged.
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    const move = moves[event.key];
    if (move) {
      event.preventDefault();
      // A window 100 units wide: the step is a share of it.
      apply(panView(current.current, move[0], move[1], 100, shown, maxZoom, spec));
    } else if (event.key === '+' || event.key === '=') {
      event.preventDefault();
      zoomBy(ZOOM_STEP);
    } else if (event.key === '-' || event.key === '_') {
      event.preventDefault();
      zoomBy(-ZOOM_STEP);
    }
  }

  return (
    <div className={styles.cropper}>
      <h3 className={styles.title}>{t('cropTitle')}</h3>
      <p id={helpId} className={styles.help}>
        {t('cropHelp')}
      </p>
      {/* A custom widget (drag, pinch, arrows): focusable, with its own keys. */}
      {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions */}
      <div
        ref={area}
        className={styles.window}
        style={{ '--crop-w': spec.w, '--crop-h': spec.h } as CSSProperties}
        role="application"
        // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex
        tabIndex={0}
        aria-label={label ?? t('cropArea')}
        aria-describedby={helpId}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
        onLostPointerCapture={onPointerEnd}
        onKeyDown={onKeyDown}
        data-testid="crop-window"
      >
        {/* A local preview (blob: URL): next/image can't optimise it. */}
        {/* oxlint-disable-next-line nextjs/no-img-element */}
        <img
          src={src}
          alt=""
          className={styles.image}
          draggable={false}
          style={{
            width: `${100 / crop.w}%`,
            height: `${100 / crop.h}%`,
            left: `${(-crop.x / crop.w) * 100}%`,
            top: `${(-crop.y / crop.h) * 100}%`,
          }}
        />
      </div>
      <div className={styles.controls}>
        <button
          type="button"
          className={styles.step}
          onClick={() => zoomBy(-ZOOM_STEP)}
          disabled={view.zoom <= 1}
          aria-label={t('cropZoomOut')}
        >
          −
        </button>
        <label htmlFor={sliderId} className={styles.sliderLabel}>
          <span className={styles.sliderText}>{t('cropZoom')}</span>
          <input
            id={sliderId}
            type="range"
            className={styles.slider}
            min={1}
            max={maxZoom}
            step={0.01}
            value={view.zoom}
            aria-valuetext={`${Math.round(view.zoom * 100)}%`}
            disabled={maxZoom <= 1}
            onChange={(event) =>
              apply(
                zoomView(
                  current.current,
                  Number(event.target.value),
                  0.5,
                  0.5,
                  shown,
                  maxZoom,
                  spec,
                ),
              )
            }
          />
        </label>
        <button
          type="button"
          className={styles.step}
          onClick={() => zoomBy(ZOOM_STEP)}
          disabled={view.zoom >= maxZoom}
          aria-label={t('cropZoomIn')}
        >
          +
        </button>
      </div>
    </div>
  );
}
