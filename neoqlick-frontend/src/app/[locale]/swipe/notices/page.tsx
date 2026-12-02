import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { MeShell } from '@/components/app/MeShell';
import meStyles from '@/components/app/MeSections.module.css';
import { SwipeNotices } from '@/components/swipe/SwipeNotices';
import { resolveLocale } from '@/i18n/locale';
import { isApiError } from '@/lib/api/errors';
import { listMyNotices } from '@/lib/api/swipe-social';
import { requireUser } from '@/lib/auth/session';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const locale = resolveLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'Swipe.notices' });
  return { title: t('title'), robots: { index: false, follow: false } };
}

/**
 * DSA moderation notices and appeals (architecture 6.2.1.13 & 10.8).
 * Intentionally skips `SwipeGate` so suspended members and members on old terms can always read
 * their notices and appeal. Answers 404 for accounts that never entered Swipe.
 */
export default async function SwipeNoticesPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const locale = resolveLocale((await params).locale);
  await requireUser(locale, `/${locale}/swipe/notices`);
  const t = await getTranslations({ locale, namespace: 'Swipe.notices' });

  let notices;
  try {
    notices = await listMyNotices();
  } catch (error) {
    if (isApiError(error) && error.status === 404) notFound();
    throw error;
  }

  return (
    <MeShell title={t('title')} lead={t('lead')}>
      <section className={meStyles.panel} aria-label={t('title')}>
        <SwipeNotices locale={locale} notices={notices} nowMs={Date.now()} />
      </section>
    </MeShell>
  );
}
