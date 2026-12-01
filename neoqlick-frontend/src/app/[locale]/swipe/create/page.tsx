import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { MeShell } from '@/components/app/MeShell';
import meStyles from '@/components/app/MeSections.module.css';
import { FlashForm } from '@/components/swipe/FlashForm';
import { MyFlashes, type FlashRow } from '@/components/swipe/MyFlashes';
import styles from '@/components/swipe/Flash.module.css';
import { resolveLocale } from '@/i18n/locale';
import { accountUrl } from '@/lib/account-links';
import { socialFlags } from '@/lib/app-menus';
import { getSwipeStatus } from '@/lib/api/swipe';
import { listFlashViewers, listMyFlashes } from '@/lib/api/swipe-social';
import { requireUser } from '@/lib/auth/session';
import { isLive, nextEnd } from '@/lib/swipe-flash';
import { SwipeGate } from '../Gate';
import { publishFlashAction } from './actions';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const locale = resolveLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'Swipe.flash' });
  // Behind the account, and never indexed.
  return { title: t('title'), robots: { index: false, follow: false } };
}

/**
 * Create a Flash and My Flashes (architecture 10.8). With Flash closed to the person (the switch,
 * the team's stage, the kill) the page does not exist for them: it answers 404 like any page of
 * Swipe that is off, and asks the API for nothing about Flash.
 */
export default async function SwipeCreatePage({ params }: { params: Promise<{ locale: string }> }) {
  const locale = resolveLocale((await params).locale);
  await requireUser(locale, `/${locale}/swipe/create`);
  const status = await getSwipeStatus();
  if (!socialFlags(status.social).flash) notFound();
  const gate = await SwipeGate({ locale, status });
  if (gate) return gate;

  const t = await getTranslations({ locale, namespace: 'Swipe.flash' });
  const nickname = status.profile?.nickname ?? null;

  // What the author is told about each Flash; the list of a live one is read at the same moment.
  const now = Date.now();
  const mine = await listMyFlashes().catch(() => null);
  const rows: FlashRow[] | null =
    mine &&
    (await Promise.all(
      mine.map(async (flash) => {
        const live = isLive(flash, now);
        const viewers = live ? await listFlashViewers(flash.id).catch(() => null) : null;
        return { ...flash, live, viewers };
      }),
    ));

  return (
    <MeShell title={t('title')} lead={t('lead')}>
      <section className={meStyles.panel} aria-labelledby="flash-new">
        <h2 id="flash-new" className={meStyles.panelTitle}>
          {t('form.title')}
        </h2>
        {nickname ? (
          <FlashForm action={publishFlashAction.bind(null, locale)} />
        ) : (
          <p className={styles.hint}>
            {t.rich('form.nicknameFirst', {
              link: (chunks) => <a href={accountUrl(locale, '/profile')}>{chunks}</a>,
            })}
          </p>
        )}
      </section>

      <section className={meStyles.panel} aria-labelledby="flash-mine">
        <h2 id="flash-mine" className={meStyles.panelTitle}>
          {t('mine.title')}
        </h2>
        {rows === null ? (
          <p role="alert">{t('mine.loadError')}</p>
        ) : rows.length === 0 ? (
          <p className={meStyles.muted}>{t('mine.empty')}</p>
        ) : (
          <MyFlashes locale={locale} flashes={rows} endsAt={nextEnd(rows, now)} />
        )}
      </section>
    </MeShell>
  );
}
