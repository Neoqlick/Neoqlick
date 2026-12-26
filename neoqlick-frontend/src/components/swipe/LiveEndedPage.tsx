'use client';

import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/Button';
import type { LiveSummary } from '@/lib/api/swipe-social';
import { formatDuration, summaryLines, type SummaryLine } from '@/lib/live-summary';
import { LiveNotice } from './LiveRoomParts';
import styles from './LiveEndedPage.module.css';

type LiveEndedPageProps = {
  locale: string;
  /** What the host reads: absent while it is not here, and for good when there is none. */
  summary: LiveSummary | null;
  /** The page replaces a room: the focus goes to its title. */
  replacesLayer?: boolean;
  /** A practice ended: its words, and no summary. */
  practice?: boolean;
  /** The Live was recorded: the line that says nothing was saved goes, and the archive is one button away. */
  recorded?: boolean;
};

/**
 * The page that replaces the host's room when their Live ends, and the one the host opens again
 * later. The ordinary words and the button are there from the start; the lines come in between them,
 * when they arrive, as one announcement. The button then goes down, and nothing takes its place.
 */
export function LiveEndedPage({
  locale,
  summary,
  replacesLayer = false,
  practice = false,
  recorded = false,
}: LiveEndedPageProps) {
  const t = useTranslations('Swipe.live');
  return (
    <LiveNotice
      title={practice ? t('practice.ended') : t('studio.endedTitle')}
      replacesLayer={replacesLayer}
    >
      {practice || recorded ? null : <p>{t('studio.endedBody')}</p>}
      {practice ? null : (
        <output className={styles.region}>
          {summary ? <SummaryList summary={summary} locale={locale} /> : null}
        </output>
      )}
      <div className={styles.buttons}>
        {recorded && !practice ? (
          <Button href="/swipe/recordings" prefetch={false} variant="secondary">
            {t('recording.link')}
          </Button>
        ) : null}
        <Button href="/swipe/live" prefetch={false}>
          {summary ? t('summary.done') : t('backToDirectory')}
        </Button>
      </div>
    </LiveNotice>
  );
}

function SummaryList({ summary, locale }: { summary: LiveSummary; locale: string }) {
  const t = useTranslations('Swipe.live.summary');
  const number = new Intl.NumberFormat(locale);
  const row = (line: SummaryLine) => {
    switch (line.kind) {
      case 'length':
        return [t('length'), formatDuration(line.seconds, locale)] as const;
      case 'nobody':
        return [t('nobody'), null] as const;
      case 'people':
        return [t('people', { count: line.count }), number.format(line.count)] as const;
      case 'peak':
        return [t('peak'), number.format(line.count)] as const;
      case 'hearts':
        return [t('hearts', { count: line.count }), number.format(line.count)] as const;
      case 'comments':
        return [t('comments', { count: line.count }), number.format(line.count)] as const;
      case 'matches':
        return [t('matches', { count: line.count }), number.format(line.count)] as const;
    }
  };
  return (
    <ul className={styles.list}>
      {summaryLines(summary).map((line) => {
        const [label, value] = row(line);
        return (
          <li key={line.kind} className={styles.row}>
            <span className={styles.label}>{label}</span>
            {value === null ? null : <span className={styles.number}>{value}</span>}
          </li>
        );
      })}
    </ul>
  );
}
