import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { MeShell } from '@/components/app/MeShell';
import styles from '@/components/swipe/Flash.module.css';
import { FlashComposer } from '@/components/swipe/composer/FlashComposer';
import { APP_NAMESPACES, ClientMessages } from '@/i18n/ClientMessages';
import { Link } from '@/i18n/navigation';
import { resolveCruisingLocale } from '@/i18n/locale';
import { accountUrl } from '@/lib/account-links';
import { getSwipeStatus } from '@/lib/api/swipe';
import { listMyFlashes } from '@/lib/api/swipe-social';
import { requireUser } from '@/lib/auth/session';
import { flashUploadPath } from '@/lib/flash-composer/upload-path';
import { requestWebapp } from '@/lib/webapp-request';
import { SwipeGate } from '../Gate';
import { listMatchNamesAction, listMineAction } from '../my-flashes/actions';
import { nearbyPlacesAction, searchPlacesAction } from './place-actions';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const locale = resolveCruisingLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'FlashComposer' });
  // Behind the account, and never indexed.
  return { title: t('title'), robots: { index: false, follow: false } };
}

/**
 * The Flash composer: the camera, the editor and the share step in one screen. A person who cannot
 * publish (suspended, or rules to accept again) gets the restriction and the way to My Flashes, never
 * a camera; one with no Swipe profile gets the entry step.
 */
export default async function SwipeCreatePage({ params }: { params: Promise<{ locale: string }> }) {
  const locale = resolveCruisingLocale((await params).locale);
  await requireUser(locale, `/${locale}/swipe/create`);
  const status = await getSwipeStatus();
  const gate = await SwipeGate({ locale, status });
  const t = await getTranslations({ locale, namespace: 'Swipe.flash' });
  const onSwipeHost = (await requestWebapp()) === 'swipe';

  if (gate) {
    const restriction = status.suspended ? 'suspended' : 'terms';
    const mine = await listMyFlashes().catch(() => null);
    if (!mine || mine.length === 0) return gate;
    return (
      <MeShell title={t('title')}>
        <p className={styles.notice} role="note">
          {t.rich(`restricted.${restriction}`, {
            link: (chunks) => (
              <Link href="/swipe/deck" prefetch={false}>
                {chunks}
              </Link>
            ),
          })}
        </p>
        <p>
          <Link href="/swipe/my-flashes">{t('mine.title')}</Link>
        </p>
      </MeShell>
    );
  }

  if (!status.profile?.nickname) {
    return (
      <MeShell title={t('title')}>
        <p className={styles.hint}>
          {t.rich('form.nicknameFirst', {
            link: (chunks) => <a href={accountUrl(locale, '/profile')}>{chunks}</a>,
          })}
        </p>
      </MeShell>
    );
  }

  const prefix = onSwipeHost ? `/${locale}` : `/${locale}/swipe`;

  return (
    <ClientMessages extra={APP_NAMESPACES.swipeCompose}>
      <FlashComposer
        uploadPath={flashUploadPath(locale)}
        deckHref={`${prefix}/deck`}
        viewerBase={`${prefix}/flash`}
        completeHref={accountUrl(locale, '/profile')}
        listMine={listMineAction}
        listMatches={listMatchNamesAction}
        places={{
          nearby: nearbyPlacesAction.bind(null, locale),
          search: searchPlacesAction.bind(null, locale),
        }}
      />
    </ClientMessages>
  );
}
