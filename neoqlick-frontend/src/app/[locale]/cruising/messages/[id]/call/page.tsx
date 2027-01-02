import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { CallPage } from '@/components/calls/CallPage';
import { resolveCruisingLocale } from '@/i18n/locale';
import { CALL_REPORT_REASONS } from '@/lib/api/calls';
import { getCruisingStatus, listCruisingConversations } from '@/lib/api/cruising';
import { requireUser } from '@/lib/auth/session';
import { isCallId } from '@/lib/calls';
import { appPath } from '@/lib/webapp-request';
import {
  acceptCallAction,
  blockCallAction,
  callTokenAction,
  cancelCallAction,
  currentCallAction,
  declineCallAction,
  endCallAction,
  reportCallAction,
  startCallAction,
} from '../../../call-actions';
import { CruisingGate } from '../../../Gate';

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
 * The video call with one conversation (`/messages/<id>/call`). The address has the conversation's
 * id, not the call's: the page asks the server for the person's open call, so a push that opens it
 * after the call ended finds "This call has ended". `?new=1`, put by the call button, starts one.
 * Only this path has the camera and microphone in its Permissions-Policy (the rest of Cruising
 * keeps them off).
 */
export default async function CruisingCallPage({ params, searchParams }: PageProps) {
  const { locale: raw, id } = await params;
  const locale = resolveCruisingLocale(raw);
  await requireUser(locale, `/${locale}/cruising/messages/${id}/call`);
  if (!isCallId(id)) notFound();
  const status = await getCruisingStatus();
  const gate = await CruisingGate({ locale, status });
  if (gate) return gate;
  if (!status.profile) redirect(await appPath(`/${locale}/cruising/me`, locale));
  const conversation = (await listCruisingConversations()).find((item) => item.id === id);
  if (!conversation) notFound();
  const query = await searchParams;
  return (
    <CallPage
      app="cruising"
      locale={locale}
      tieId={id}
      name={conversation.partner.nickname}
      start={query.new === '1'}
      actions={actions}
      reasons={CALL_REPORT_REASONS.cruising}
    />
  );
}
