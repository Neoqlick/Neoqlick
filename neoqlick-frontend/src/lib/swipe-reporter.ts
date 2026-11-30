import type { AdminReport } from '@/lib/api/swipe';

/** The reporter line of a Swipe report: `null` when the reporter's account is deleted. */
export function reporterLine(reporter: AdminReport['reporter']): string | null {
  if (!reporter) return null;
  return `${reporter.nickname ?? reporter.name} · ${reporter.email}`;
}
