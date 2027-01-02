import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { MeShell } from '@/components/app/MeShell';
import { RecordingActions } from '@/components/swipe/RecordingActions';
import { Button } from '@/components/ui/Button';
import { resolveCruisingLocale } from '@/i18n/locale';
import { isApiError } from '@/lib/api/errors';
import { getSwipeStatus } from '@/lib/api/swipe';
import { getLiveRecording } from '@/lib/api/swipe-recordings';
import { requireUser } from '@/lib/auth/session';
import { formatDateTime } from '@/lib/format';
import { daysLeft, recordingFileHref, recordingLength } from '@/lib/live-recording';
import { SwipeGate } from '../../Gate';
import styles from '@/components/swipe/Recordings.module.css';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const metadata: Metadata = { robots: { index: false, follow: false } };

type PageProps = { params: Promise<{ locale: string; id: string }> };

/** One recording: the native player, "Download" and "Delete". Only its host opens it. */
export default async function SwipeRecordingPage({ params }: PageProps) {
  const { locale: raw, id } = await params;
  const locale = resolveCruisingLocale(raw);
  await requireUser(locale, `/${locale}/swipe/recordings/${id}`);
  if (!UUID.test(id)) notFound();
  const status = await getSwipeStatus();
  const gate = await SwipeGate({ locale, status });
  if (gate) return gate;

  let recording;
  try {
    recording = await getLiveRecording(id);
  } catch (error) {
    if (isApiError(error) && error.status === 404) notFound();
    throw error;
  }
  const t = await getTranslations({ locale, namespace: 'Swipe.recordings' });
  const left = daysLeft(recording.expiresAt, Date.now());
  const meta = [
    formatDateTime(recording.startedAt, locale),
    recording.durationS !== null ? recordingLength(recording.durationS) : null,
    left !== null ? t('daysLeft', { count: left }) : null,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <MeShell title={recording.title || t('untitled')} lead={meta}>
      <div className={styles.page}>
        {recording.ready ? (
          <>
            {/* The file comes through the website's own route: it forwards the session and Range. */}
            {/* oxlint-disable-next-line jsx-a11y/media-has-caption -- a recording of a Live has no captions to give */}
            <video
              className={styles.player}
              src={recordingFileHref(locale, recording.id)}
              controls
              playsInline
              preload="metadata"
              aria-label={t('playerLabel')}
            />
            <RecordingActions locale={locale} id={recording.id} />
          </>
        ) : (
          <output>{t('preparing')}</output>
        )}
        <Button href="/swipe/recordings" prefetch={false} variant="ghost">
          {t('back')}
        </Button>
      </div>
    </MeShell>
  );
}
