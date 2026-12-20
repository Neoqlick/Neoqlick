'use client';

import { useTranslations } from 'next-intl';
import { Link } from '@/i18n/navigation';
import { useId, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import type { UploadResult } from '@/app/[locale]/swipe/actions';
import { compressPhoto } from './compress';
import { FilePicker } from '@/components/ui/FilePicker';
import { PhotoCropper } from './PhotoCropper';
import { useCropPhoto } from './useCropPhoto';
import { Button } from '@/components/ui/Button';
import styles from './Swipe.module.css';

type PhotoUploadProps = {
  /** The Server Action that sends the photo. */
  action: (formData: FormData) => Promise<UploadResult>;
  label: string;
  submitLabel: string;
  /** What a good answer says. */
  sentLabel: string;
  /** A Swipe profile photo: the person crops it to 3:4 before it is sent. */
  crop?: boolean;
  /** Called once the photo was accepted, before the page asks again. */
  onSent?: () => void;
};

/** Picks a photo, shows it, shrinks it in the browser and sends it. */
export function PhotoUpload({
  action,
  label,
  submitLabel,
  sentLabel,
  crop = false,
  onSent,
}: PhotoUploadProps) {
  const t = useTranslations('Swipe.upload');
  const router = useRouter();
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, startTransition] = useTransition();
  const picked = useCropPhoto(crop, () => setMessage({ ok: false, text: t('notImage') }));
  const { file, preview, sizes, shrunk, view, tooSmall, maxZoom } = picked;

  function pick(chosen: File | undefined) {
    setMessage(null);
    picked.pick(chosen);
  }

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
      if (crop && picked.cropValue) form.set('crop', picked.cropValue);
      const result = await action(form);
      if (result.ok) {
        onSent?.();
        // Emptying the form clears the message: the answer is written after it.
        pick(undefined);
        setMessage({ ok: true, text: sentLabel });
        if (input.current) input.current.value = '';
        router.refresh();
      } else {
        setMessage({ ok: false, text: result.message });
      }
    });
  }

  return (
    <div className={styles.upload}>
      <FilePicker
        id={id}
        inputRef={input}
        label={label}
        buttonLabel={t('chooseButton')}
        accept="image/jpeg,image/png,image/webp"
        fileName={file?.name}
        onChange={(chosen) => pick(chosen)}
      />
      <p className={styles.hint}>
        {t.rich('declaration', {
          link: (chunks) => (
            <Link href="/swipe/terms-of-use" target="_blank">
              {chunks}
            </Link>
          ),
        })}
      </p>
      {crop && preview && sizes && !tooSmall ? (
        <PhotoCropper
          src={preview}
          shown={sizes.shown}
          maxZoom={maxZoom}
          view={view}
          onChange={picked.setView}
        />
      ) : null}
      {crop && tooSmall ? <p className={styles.error}>{t('cropTooSmall')}</p> : null}
      {!crop && preview ? (
        // A local preview (blob: URL): next/image can't optimise it.
        // oxlint-disable-next-line nextjs/no-img-element
        <img src={preview} alt={t('preview')} className={styles.preview} />
      ) : null}
      <Button
        type="button"
        onClick={send}
        disabled={!file || pending || (crop && (!sizes || tooSmall))}
      >
        {pending ? t('sending') : submitLabel}
      </Button>
      {message ? (
        <output className={message.ok ? styles.ok : styles.error}>{message.text}</output>
      ) : null}
    </div>
  );
}
