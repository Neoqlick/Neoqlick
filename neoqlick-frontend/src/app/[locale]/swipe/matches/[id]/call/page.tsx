import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { CallPage } from '@/components/calls/CallPage';
import { resolveCruisingLocale } from '@/i18n/locale';
import { getSwipeStatus } from '@/lib/api/swipe';
import { CALL_REPORT_REASONS } from '@/lib/api/calls';
import { requireUser } from '@/lib/auth/session';
import { isCallId } from '@/lib/calls';
import { listMatches } from '@/lib/swipe-matches';
import {
  blockCallAction,
  callTokenAction,
  cancelCallAction,
  currentCallAction,
  declineCallAction,
  endCallAction,
  acceptCallAction,
  reportCallAction,
  startCallAction,
} from '../../../call-actions';
import { SwipeGate } from '../../../Gate';

/** A call is private and short-lived: never in search results, never cached. */
export const metadata: Metadata = { robots: { index: false, follow: false } };

type PageProps = {
  params: Promise<{ locale: string; id: string }>;
  searchParams: Promise<{ new?: string | string[] }>;
};

const actions = {
  start: startCallAction,
  accept: acceptCallAction,
  decline: declineCallAction,
  cancel: cancelCallAction,
  end: endCallAction,
  block: blockCallAction,
  token: callTokenAction,
  report: reportCallAction,
  current: currentCallAction,
};

/**
 * The video call with one match (`/matches/<id>/call`). The address has the match's id, not the
 * call's: the page asks the server for the person's open call, so a push that opens it after the
 * call ended finds "This call has ended". `?new=1`, put by the call button, starts one.
 */
export default async function SwipeCallPage({ params, searchParams }: PageProps) {
  const { locale: raw, id } = await params;
  const locale = resolveCruisingLocale(raw);
  await requireUser(locale, `/${locale}/swipe/matches/${id}/call`);
  if (!isCallId(id)) notFound();
  const status = await getSwipeStatus();
  const gate = await SwipeGate({ locale, status });
  if (gate) return gate;
  const match = (await listMatches()).find((item) => item.id === id);
  if (!match) notFound();
  const query = await searchParams;
  return (
    <CallPage
      app="swipe"
      locale={locale}
      tieId={id}
      name={match.partner.nickname}
      start={query.new === '1'}
      actions={actions}
      reasons={CALL_REPORT_REASONS.swipe}
    />
  );
}
