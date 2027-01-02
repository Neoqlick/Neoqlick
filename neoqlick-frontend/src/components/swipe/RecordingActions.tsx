'use client';

import { useTranslations } from 'next-intl';
import { useRef, useState, useTransition } from 'react';
import { deleteRecordingAction } from '@/app/[locale]/swipe/recordings/actions';
import { Button } from '@/components/ui/Button';
import { useRouter } from '@/i18n/navigation';
import { recordingFileHref } from '@/lib/live-recording';
import { LiveSheet } from './LiveRoomParts';
import room from './LiveRoom.module.css';
import styles from './Recordings.module.css';

/**
 * The two buttons of a recording: "Download" (the file, through the website's own route) and
 * "Delete", which asks first in the Live's own sheet. Each is as wide as its word.
 */
export function RecordingActions({ locale, id }: { locale: string; id: string }) {
  const t = useTranslations('Swipe.recordings');
  const router = useRouter();
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const keepRef = useRef<HTMLButtonElement>(null);

  function remove() {
    setError(null);
    startTransition(async () => {
      // With no network the action rejects: it is an answer that did not come.
      const answer = await deleteRecordingAction(locale, id).catch(() => ({
        ok: false as const,
        message: t('deleteError'),
      }));
      if (answer.ok) router.replace('/swipe/recordings');
      else setError(answer.message);
    });
  }

  return (
    <div className={styles.actions}>
      <Button href={recordingFileHref(locale, id, true)} external variant="secondary" download>
        {t('download')}
      </Button>
      <Button variant="danger" aria-haspopup="dialog" onClick={() => setAsking(true)}>
        {t('delete')}
      </Button>
      {asking ? (
        <div className={styles.scope}>
          <LiveSheet
            title={t('deleteQuestion')}
            onClose={() => (pending ? undefined : setAsking(false))}
            focusRef={keepRef}
          >
            <p className={room.sheetText}>{t('deleteBody')}</p>
            {error ? (
              <p className={room.sheetText} role="alert">
                {error}
              </p>
            ) : null}
            <div className={room.sheetActions}>
              <Button variant="danger" disabled={pending} aria-busy={pending} onClick={remove}>
                {pending ? t('deleting') : t('deleteConfirm')}
              </Button>
              <Button
                ref={keepRef}
                variant="secondary"
                disabled={pending}
                onClick={() => setAsking(false)}
              >
                {t('deleteCancel')}
              </Button>
            </div>
          </LiveSheet>
        </div>
      ) : null}
    </div>
  );
}
