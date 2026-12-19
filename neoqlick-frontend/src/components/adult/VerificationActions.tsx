'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useId, useRef, useState, useSyncExternalStore, useTransition } from 'react';
import { compressPhoto } from '@/components/swipe/compress';
import { Button } from '@/components/ui/Button';
import { VERIFICATION_CONSENT_VERSION } from '@/lib/verification';
import styles from './VerificationPanel.module.css';

export type VerificationResult = { ok: true } | { ok: false; message: string };

export type VerificationLabels = {
  pick: string;
  consent: string;
  preview: string;
  send: string;
  sending: string;
  sent: string;
  withdraw: string;
  withdrawConfirm: string;
  withdrawn: string;
  notImage: string;
  error: string;
};

type Props = {
  /** The person may send a photo now (nothing sent, or the last one not approved). */
  canSend: boolean;
  /** The person may withdraw the photo or the badge (waiting or approved). */
  canWithdraw: boolean;
  send: (formData: FormData) => Promise<VerificationResult>;
  withdraw: () => Promise<VerificationResult>;
  labels: VerificationLabels;
};

/**
 * The upload form and the withdraw button of the verification page. It stays on screen when the
 * state changes, so what it answers ("sent", "withdrawn") is still written after the page asks
 * again. The picker waits for the page to be ready: a file chosen while the page still hydrates
 * would fire its change event before anything listens and be lost.
 */
export function VerificationActions({ canSend, canWithdraw, send, withdraw, labels }: Props) {
  const router = useRouter();
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  // False while the page renders on the server and hydrates, true once React runs it.
  const ready = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [consent, setConsent] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, startTransition] = useTransition();

  useEffect(() => () => (preview ? URL.revokeObjectURL(preview) : undefined), [preview]);

  function pick(chosen: File | undefined) {
    setMessage(null);
    setFile(chosen ?? null);
    setPreview(chosen ? URL.createObjectURL(chosen) : null);
  }

  function submit() {
    if (!file || !consent) return;
    startTransition(async () => {
      let small: File;
      try {
        small = await compressPhoto(file);
      } catch {
        setMessage({ ok: false, text: labels.notImage });
        return;
      }
      const form = new FormData();
      form.set('file', small);
      form.set('consent', 'on');
      const result = await send(form);
      if (result.ok) {
        pick(undefined);
        setConsent(false);
        if (input.current) input.current.value = '';
        setMessage({ ok: true, text: labels.sent });
        router.refresh();
      } else {
        setMessage({ ok: false, text: result.message });
      }
    });
  }

  function remove() {
    if (!window.confirm(labels.withdrawConfirm)) return;
    startTransition(async () => {
      const result = await withdraw();
      setMessage(
        result.ok ? { ok: true, text: labels.withdrawn } : { ok: false, text: result.message },
      );
      if (result.ok) router.refresh();
    });
  }

  return (
    <div className={styles.stack}>
      {canSend ? (
        <>
          <label htmlFor={id} className={styles.label}>
            {labels.pick}
          </label>
          <input
            ref={input}
            id={id}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            disabled={!ready || pending}
            onChange={(event) => pick(event.target.files?.[0])}
            className={styles.file}
          />
          {preview ? (
            // A local preview (blob: URL): next/image can't optimise it.
            // oxlint-disable-next-line nextjs/no-img-element
            <img src={preview} alt={labels.preview} className={styles.preview} />
          ) : null}
          <label className={styles.consent}>
            <input
              type="checkbox"
              checked={consent}
              data-consent-version={VERIFICATION_CONSENT_VERSION}
              onChange={(event) => setConsent(event.target.checked)}
            />
            <span>{labels.consent}</span>
          </label>
          <div className={styles.actions}>
            <Button onClick={submit} disabled={!file || !consent || pending}>
              {pending ? labels.sending : labels.send}
            </Button>
          </div>
        </>
      ) : null}
      {canWithdraw ? (
        <div className={styles.actions}>
          <Button variant="secondary" onClick={remove} disabled={pending}>
            {labels.withdraw}
          </Button>
        </div>
      ) : null}
      {message ? (
        <output className={message.ok ? styles.ok : styles.error}>{message.text}</output>
      ) : null}
    </div>
  );
}
