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
  handle: Ref<DrawingHandle>;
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
    context.clearRect(0, 0, width, height);
    context.save();
    context.scale(width / OVERLAY_WIDTH, height / OVERLAY_HEIGHT);
    const { strokes: kept, live } = latest.current;
    paintStrokes(context, live ? [...kept, live] : kept);
    context.restore();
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
