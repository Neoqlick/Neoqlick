'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  cropField,
  cropOf,
  initialView,
  isTooSmall,
  maxZoomFor,
  PROFILE_CROP,
  type CropSpec,
  type CropView,
  type Size,
} from '@/lib/photo-crop';
import { compressPhoto, readPhotoSize } from './compress';

/**
 * The state both croppers share (a Swipe photo at 3:4 and a Flash at 9:16, by `spec`): the picked photo and its blob
 * preview, the photo shrunk at pick time (the cap needs the size that is really sent), its sizes,
 * the zoom cap from them and the cropper's view. A slow read of an earlier pick never lands on a
 * later one, and every preview's address is freed when it is replaced or the component goes.
 *
 * With `enabled` off it only keeps the picked file and its preview (no shrinking, no sizes).
 * `onError` hears why a photo could not be prepared (the browser could not read or shrink it).
 */
export function useCropPhoto(
  enabled: boolean,
  onError: (error: unknown) => void,
  spec: CropSpec = PROFILE_CROP,
) {
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  // The photo's size as shown (after EXIF rotation) and as sent, once read.
  const [sizes, setSizes] = useState<{ shown: Size; sent: Size } | null>(null);
  const [shrunk, setShrunk] = useState<File | null>(null);
  const [view, setView] = useState<CropView>(initialView);
  const latest = useRef(0);
  const url = useRef<string | null>(null);
  const report = useRef(onError);
  useEffect(() => {
    report.current = onError;
  });

  useEffect(
    () => () => {
      if (url.current) URL.revokeObjectURL(url.current);
    },
    [],
  );

  const pick = useCallback(
    (chosen: File | undefined) => {
      if (url.current) URL.revokeObjectURL(url.current);
      url.current = chosen ? URL.createObjectURL(chosen) : null;
      setFile(chosen ?? null);
      setPreview(url.current);
      setSizes(null);
      setShrunk(null);
      setView(initialView());
      latest.current += 1;
      if (!enabled || !chosen) return;
      const mine = latest.current;
      // Shrink first, then measure what will really be sent: the browser may go under 1600 px.
      compressPhoto(chosen)
        .then(async (small) => ({
          small,
          shown: await readPhotoSize(chosen),
          sent: await readPhotoSize(small),
        }))
        .then(
          (read) => {
            if (mine !== latest.current) return;
            setShrunk(read.small);
            setSizes({ shown: read.shown, sent: read.sent });
          },
          (error: unknown) => {
            if (mine === latest.current) report.current(error);
          },
        );
    },
    [enabled],
  );

  const tooSmall = sizes ? isTooSmall(sizes.shown, sizes.sent, spec) : false;
  const maxZoom = sizes ? maxZoomFor(sizes.shown, sizes.sent, spec) : 1;
  /** The `crop` field of the form, as drawn by the cropper (null until the photo is read). */
  const cropValue = sizes ? cropField(cropOf(view, sizes.shown, maxZoom, spec)) : null;

  return { file, preview, sizes, shrunk, view, setView, tooSmall, maxZoom, cropValue, pick };
}
