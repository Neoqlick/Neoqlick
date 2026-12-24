'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { cropOf, FLASH_CROP, maxZoomFor, type CropView } from '@/lib/photo-crop';
import type { FlashElement } from '@/lib/flash-composer/elements';
import { CSS_APPROXIMATION, type FlashFilter } from '@/lib/flash-composer/filters';
import { roughMeasurer } from '@/lib/flash-composer/overlay-canvas';
import type { PreparedPhoto } from '@/lib/flash-composer/photo-io';
import { drawFrame, workingWidth } from '@/lib/flash-composer/preview';
import type { Stroke } from '@/lib/flash-composer/strokes';
import styles from './Composer.module.css';
import { DrawingCanvas } from './DrawingCanvas';
import { StillElements } from './ElementsLayer';
import { useDrawingTools } from './useDrawingTools';

type FlashPreviewProps = {
  photo: PreparedPhoto;
  view: CropView;
  filter: FlashFilter;
  readable: boolean;
  elements: readonly FlashElement[];
  strokes: readonly Stroke[];
  /** What the picture is, for who cannot see it. */
  label: string;
  /** What is laid over the picture. */
  children?: ReactNode;
};

/** The finished Flash as it will be published: the crop, the filter, the drawing and the elements. */
export function FlashPreview({
  photo,
  view,
  filter,
  readable,
  elements,
  strokes,
  label,
  children,
}: FlashPreviewProps) {
  const { drawing, fontsVersion } = useDrawingTools();
  const frame = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [filtered, setFiltered] = useState(true);
  const crop = cropOf(view, photo.size, maxZoomFor(photo.size, photo.size, FLASH_CROP), FLASH_CROP);

  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const width = workingWidth(frame.current?.clientWidth || 360, window.devicePixelRatio || 1);
    element.width = width;
    element.height = Math.round((width * 16) / 9);
    setFiltered(drawFrame(element, photo.image, crop, filter, readable));
  }, [photo, crop.x, crop.y, crop.w, crop.h, filter, readable]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div ref={frame} className={styles.stage}>
      <p className="visually-hidden">{label}</p>
      <div className={styles.picture} aria-hidden="true">
        <canvas
          ref={canvas}
          className={styles.canvas}
          style={!filtered ? { filter: CSS_APPROXIMATION[filter] } : undefined}
        />
        {strokes.length > 0 ? <DrawingCanvas strokes={strokes} /> : null}
        <StillElements
          elements={elements}
          measure={drawing.measure ?? roughMeasurer}
          fontsVersion={fontsVersion}
        />
      </div>
      {children}
    </div>
  );
}
