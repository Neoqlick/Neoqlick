'use client';

import { useTranslations } from 'next-intl';
import { useId, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import type { UploadResult } from '@/app/[locale]/swipe/actions';
import {
  cropField,
  cropOf,
  initialView,
  isTooSmall,
  maxZoomFor,
  type CropView,
  type Size,
} from '@/lib/photo-crop';
import { compressPhoto, readPhotoSize } from './compress';
import { PhotoCropper } from './PhotoCropper';
import styles from './Swipe.module.css';

type PhotoUploadProps = {
  /** The Server Action that sends the photo (verification or a normal photo). */
  action: (formData: FormData) => Promise<UploadResult>;
  label: string;
  consentLabel: string;
  submitLabel: string;
  /** What a good answer says: a photo is live at once, a verification waits for the team. */
  sentLabel: string;
  /** A Swipe profile photo: the person crops it to 3:4 before it is sent. */
  crop?: boolean;
};

/** Picks a photo, shows it, shrinks it in the browser and sends it with the consent box. */
export function PhotoUpload({
  action,
  label,
  consentLabel,
  submitLabel,
  sentLabel,
  crop = false,
}: PhotoUploadProps) {
  const t = useTranslations('Swipe.upload');
  const router = useRouter();
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [consent, setConsent] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, startTransition] = useTransition();
  // The photo's size as shown (after EXIF rotation) and as sent, once read; and the cropper's view.
  const [sizes, setSizes] = useState<{ shown: Size; sent: Size } | null>(null);
  // The shrunk photo that is sent (when it is cropped, shrunk first: the cap needs its real size).
  const [shrunk, setShrunk] = useState<File | null>(null);
  const [view, setView] = useState<CropView>(initialView);
  // The latest pick: a slow read of an earlier photo must not land on a later one.
  const latest = useRef(0);

  function pick(chosen: File | undefined) {
    setMessage(null);
    if (preview) URL.revokeObjectURL(preview);
    setFile(chosen ?? null);
    setPreview(chosen ? URL.createObjectURL(chosen) : null);
    setSizes(null);
    setShrunk(null);
    setView(initialView());
    latest.current += 1;
    if (!crop || !chosen) return;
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
        () => {
          if (mine === latest.current) setMessage({ ok: false, text: t('notImage') });
        },
      );
  }

  const tooSmall = sizes ? isTooSmall(sizes.shown, sizes.sent) : false;
  const maxZoom = sizes ? maxZoomFor(sizes.shown, sizes.sent) : 1;

  function send() {
    if (!file) return;
    startTransition(async () => {
      let small: File;
      try {
        small = crop && shrunk ? shrunk : await compressPhoto(file);
      } catch {
        setMessage({ ok: false, text: t('notImage') });
        return;
      }
      const form = new FormData();
      form.set('file', small);
      form.set('consent', consent ? 'on' : '');
      if (crop && sizes) form.set('crop', cropField(cropOf(view, sizes.shown, maxZoom)));
      const result = await action(form);
      if (result.ok) {
        // Emptying the form clears the message: the answer is written after it.
        pick(undefined);
        setMessage({ ok: true, text: sentLabel });
        setConsent(false);
        if (input.current) input.current.value = '';
        router.refresh();
      } else {
        setMessage({ ok: false, text: result.message });
      }
    });
  }

  return (
    <div className={styles.upload}>
      <label htmlFor={id} className={styles.uploadLabel}>
        {label}
      </label>
      <input
        ref={input}
        id={id}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        onChange={(event) => pick(event.target.files?.[0])}
        className={styles.fileInput}
      />
      {crop && preview && sizes && !tooSmall ? (
        <PhotoCropper
          src={preview}
          shown={sizes.shown}
          maxZoom={maxZoom}
          view={view}
          onChange={setView}
        />
      ) : null}
      {crop && tooSmall ? <p className={styles.error}>{t('cropTooSmall')}</p> : null}
      {!crop && preview ? (
        // A local preview (blob: URL): next/image can't optimise it.
        // oxlint-disable-next-line nextjs/no-img-element
        <img src={preview} alt={t('preview')} className={styles.preview} />
      ) : null}
      <label className={styles.consent}>
        <input
          type="checkbox"
          checked={consent}
          onChange={(event) => setConsent(event.target.checked)}
        />
        <span>{consentLabel}</span>
      </label>
      <button
        type="button"
        className={styles.primary}
        onClick={send}
        disabled={!file || !consent || pending || (crop && (!sizes || tooSmall))}
      >
        {pending ? t('sending') : submitLabel}
      </button>
      {message ? (
        <output className={message.ok ? styles.ok : styles.error}>{message.text}</output>
      ) : null}
    </div>
  );
}
