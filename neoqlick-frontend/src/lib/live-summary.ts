import type { LiveSummary } from '@/lib/api/swipe-social';

const FIELDS = ['duration', 'watchers', 'peakViewers', 'hearts', 'comments', 'newMatches'] as const;

/** What the API answered, if it is what the page reads: six whole numbers, none below zero. */
export function parseLiveSummary(value: unknown): LiveSummary | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  const out: Record<string, number> = {};
  for (const field of FIELDS) {
    const number = record[field];
    if (typeof number !== 'number' || !Number.isFinite(number) || number < 0) return null;
    out[field] = Math.floor(number);
  }
  return out as LiveSummary;
}

/** How long, in the person's language: "45 s", "12 min", "1 h 12 min". */
export function formatDuration(seconds: number, locale: string): string {
  const total = Math.max(0, Math.round(seconds));
  const unit = (value: number, name: 'hour' | 'minute' | 'second') =>
    new Intl.NumberFormat(locale, {
      style: 'unit',
      unit: name,
      unitDisplay: 'short',
      maximumFractionDigits: 0,
    }).format(value);
  if (total < 60) return unit(total, 'second');
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  if (hours === 0) return unit(minutes, 'minute');
  return minutes === 0 ? unit(hours, 'hour') : `${unit(hours, 'hour')} ${unit(minutes, 'minute')}`;
}

/** The lines of the page, in order: only what is not zero, except the length and the people. */
export type SummaryLine =
  | { kind: 'length'; seconds: number }
  | { kind: 'nobody' }
  | { kind: 'people' | 'peak' | 'hearts' | 'comments' | 'matches'; count: number };

export function summaryLines(summary: LiveSummary): SummaryLine[] {
  const lines: SummaryLine[] = [{ kind: 'length', seconds: summary.duration }];
  lines.push(
    summary.watchers > 0 ? { kind: 'people', count: summary.watchers } : { kind: 'nobody' },
  );
  if (summary.peakViewers > 0) lines.push({ kind: 'peak', count: summary.peakViewers });
  if (summary.hearts > 0) lines.push({ kind: 'hearts', count: summary.hearts });
  if (summary.comments > 0) lines.push({ kind: 'comments', count: summary.comments });
  if (summary.newMatches > 0) lines.push({ kind: 'matches', count: summary.newMatches });
  return lines;
}
