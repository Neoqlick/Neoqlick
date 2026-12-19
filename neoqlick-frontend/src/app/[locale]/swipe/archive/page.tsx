import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { MeShell } from '@/components/app/MeShell';
import { ArchiveScreen } from '@/components/swipe/ArchiveScreen';
import { resolveCruisingLocale } from '@/i18n/locale';
import { redirectToCompletion } from '@/lib/account-complete';
import { isAccountIncomplete } from '@/lib/api/errors';
import { getSwipeStatus } from '@/lib/api/swipe';
import { getArchivePage, type ArchivePage } from '@/lib/api/swipe-highlights';
import { requireUser } from '@/lib/auth/session';
import { firstParam, parsePage } from '@/lib/format';
import { requestWebapp } from '@/lib/webapp-request';
import { SwipeGate } from '../Gate';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const locale = resolveCruisingLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'Swipe.archive' });
  // Private to the author: behind the account and never indexed.
  return { title: t('title'), robots: { index: false, follow: false } };
}

/**
 * The Archive: the author's ended Flashes, kept privately for them alone until they
 * delete them. A grid by date; a Flash opens in the viewer in the author's mode; several can be
 * chosen to put in a Destacado or to delete, and the whole archive can be deleted. Nobody else sees
 * this page, and it carries no ad.
 */
export default async function SwipeArchivePage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const locale = resolveCruisingLocale((await params).locale);
  await requireUser(locale, `/${locale}/swipe/archive`);
  const status = await getSwipeStatus();
  const gate = await SwipeGate({ locale, status });
  if (gate) return gate;

  const search = await searchParams;
  const page = parsePage(search.page);
  const t = await getTranslations({ locale, namespace: 'Swipe.archive' });
  const base = (await requestWebapp()) === 'swipe' ? `/${locale}` : `/${locale}/swipe`;

  let archive: ArchivePage | null = null;
  try {
    archive = await getArchivePage(page);
  } catch (error) {
    if (isAccountIncomplete(error)) redirectToCompletion(locale, 'swipe');
  }

  return (
    <MeShell title={t('title')} lead={t('lead')}>
      {archive ? (
        <ArchiveScreen
          locale={locale}
          items={archive.items}
          page={archive.page}
          totalPages={archive.totalPages}
          paused={archive.paused}
          // An older API sends no switch: the archive is on unless it says otherwise.
          keepArchive={status.profile?.keepArchive ?? true}
          base={base}
          startSelecting={firstParam(search.select) === '1'}
        />
      ) : (
        <p role="alert">{t('loadError')}</p>
      )}
    </MeShell>
  );
}
