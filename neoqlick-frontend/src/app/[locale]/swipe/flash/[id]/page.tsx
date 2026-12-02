import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { FlashViewer } from '@/components/swipe/FlashViewer';
import { resolveLocale } from '@/i18n/locale';
import { redirectToCompletion } from '@/lib/account-complete';
import { isAccountIncomplete, isApiError } from '@/lib/api/errors';
import { getSwipeStatus, listSwipeMatches } from '@/lib/api/swipe';
import { getClosedFlash, type ClosedFlash } from '@/lib/api/swipe-social';
import { socialFlags } from '@/lib/app-menus';
import { requireUser } from '@/lib/auth/session';
import { requestWebapp } from '@/lib/webapp-request';
import { SwipeGate } from '../../Gate';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const locale = resolveLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'Swipe.flash.viewer' });
  return { title: t('title'), robots: { index: false, follow: false } };
}

/**
 * Dedicated Flash viewer page (architecture 6.2.1.13 & 10.8).
 * Never renders an ad zone, never prefetched, loaded fresh via plain `<a>` from the deck's circles.
 */
export default async function SwipeFlashPage({
  params,
}: {
  params: Promise<{ locale: string; id: string }>;
}) {
  const { locale: raw, id } = await params;
  const locale = resolveLocale(raw);
  await requireUser(locale, `/${locale}/swipe/flash/${id}`);
  const status = await getSwipeStatus();
  if (!socialFlags(status.social).flash) notFound();
  const gate = await SwipeGate({ locale, status });
  if (gate) return gate;

  const onSwipeHost = (await requestWebapp()) === 'swipe';
  const backHref = onSwipeHost ? `/${locale}/deck` : `/${locale}/swipe/deck`;
  const fileBaseHref = onSwipeHost ? `/${locale}/flash-file` : `/${locale}/swipe/flash-file`;

  let flash: ClosedFlash | null = null;
  if (UUID.test(id)) {
    try {
      flash = await getClosedFlash(id);
    } catch (error) {
      if (isAccountIncomplete(error)) redirectToCompletion(locale, 'swipe');
      if (!isApiError(error) || error.status !== 404) throw error;
    }
  }

  let matchId: string | null = null;
  if (flash && flash.fromMatch && !flash.mine && flash.nickname) {
    const matches = await listSwipeMatches().catch(() => []);
    matchId = matches.find((m) => m.partner.nickname === flash?.nickname)?.id ?? null;
  }

  const chatHref = matchId
    ? onSwipeHost
      ? `/${locale}/matches/${matchId}`
      : `/${locale}/swipe/matches/${matchId}`
    : null;

  return (
    <FlashViewer
      locale={locale}
      flash={flash}
      matchId={matchId}
      backHref={backHref}
      fileBaseHref={fileBaseHref}
      chatHref={chatHref}
    />
  );
}
