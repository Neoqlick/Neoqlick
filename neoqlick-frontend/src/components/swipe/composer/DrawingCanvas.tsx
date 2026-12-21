'use client';

import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  type Ref,
} from 'react';
import { OVERLAY_HEIGHT, OVERLAY_WIDTH } from '@/lib/flash-composer/limits';
import { workingWidth } from '@/lib/flash-composer/preview';
import { paintStrokes } from '@/lib/flash-composer/stroke-paint';
import type { Stroke } from '@/lib/flash-composer/strokes';
import styles from './Composer.module.css';

/** What the editor calls to show the stroke being drawn before it is kept. */
export type DrawingHandle = { live(stroke: Stroke | null): void };

type DrawingCanvasProps = {
  strokes: readonly Stroke[];
  /** Where the stroke in progress is shown from; none for a drawing that is only looked at. */
  handle?: Ref<DrawingHandle>;
};

/**
 * The drawing over the photo and under the text, emoji and time, painted by the same code as the
 * overlay. It is for the eyes only (hidden from assistive technology) and takes no pointer. The
 * stroke in progress is repainted once per animation frame.
 */
export function DrawingCanvas({ strokes, handle }: DrawingCanvasProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const latest = useRef<{ strokes: readonly Stroke[]; live: Stroke | null }>({
    strokes,
    live: null,
  });
  const frame = useRef(0);

  // The kept strokes, painted once into a bitmap of their own and again only when they or the size
  // change. A frame is that bitmap plus the stroke in progress, so a long drawing costs no more
  // per frame than a short one.
  const kept = useRef<{
    bitmap: HTMLCanvasElement | null;
    strokes: readonly Stroke[] | null;
    width: number;
    height: number;
  }>({ bitmap: null, strokes: null, width: 0, height: 0 });

  const paint = useCallback(() => {
    frame.current = 0;
    const element = canvas.current;
    if (!element) return;
    const width = workingWidth(element.clientWidth || 360, window.devicePixelRatio || 1);
    const height = Math.round((width * OVERLAY_HEIGHT) / OVERLAY_WIDTH);
    if (element.width !== width || element.height !== height) {
      element.width = width;
      element.height = height;
    }
    const context = element.getContext('2d');
    if (!context) return;
    const { strokes: strokesNow, live } = latest.current;
    const cache = kept.current;
    if (
      !cache.bitmap ||
      cache.strokes !== strokesNow ||
      cache.width !== width ||
      cache.height !== height
    ) {
      cache.bitmap ??= document.createElement('canvas');
      cache.bitmap.width = width;
      cache.bitmap.height = height;
      const own = cache.bitmap.getContext('2d');
      if (own) {
        own.clearRect(0, 0, width, height);
        own.save();
        own.scale(width / OVERLAY_WIDTH, height / OVERLAY_HEIGHT);
        paintStrokes(own, strokesNow);
        own.restore();
      }
      cache.strokes = strokesNow;
      cache.width = width;
      cache.height = height;
    }
    context.clearRect(0, 0, width, height);
    context.drawImage(cache.bitmap, 0, 0);
    if (live) {
      // On top of the bitmap, so a live eraser takes away what the kept strokes painted.
      context.save();
      context.scale(width / OVERLAY_WIDTH, height / OVERLAY_HEIGHT);
      paintStrokes(context, [live]);
      context.restore();
    }
  }, []);

  const schedule = useCallback(() => {
    if (frame.current === 0) frame.current = window.requestAnimationFrame(paint);
  }, [paint]);

  useLayoutEffect(() => {
    latest.current.strokes = strokes;
    schedule();
  }, [strokes, schedule]);

  useImperativeHandle(
    handle,
    () => ({
      live(stroke) {
        latest.current.live = stroke;
        schedule();
      },
    }),
    [schedule],
  );

  useEffect(() => {
    const element = canvas.current;
    const sizes = element ? new ResizeObserver(schedule) : null;
    if (element) sizes?.observe(element);
    return () => {
      sizes?.disconnect();
      if (frame.current !== 0) window.cancelAnimationFrame(frame.current);
      frame.current = 0;
    };
  }, [schedule]);

  return <canvas ref={canvas} className={styles.drawing} aria-hidden="true" />;
}
