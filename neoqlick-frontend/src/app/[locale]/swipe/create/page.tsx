import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { MeShell } from '@/components/app/MeShell';
import meStyles from '@/components/app/MeSections.module.css';
import { FlashForm } from '@/components/swipe/FlashForm';
import { MyFlashes, type FlashRow } from '@/components/swipe/MyFlashes';
import styles from '@/components/swipe/Flash.module.css';
import { Link } from '@/i18n/navigation';
import { resolveCruisingLocale } from '@/i18n/locale';
import { accountUrl } from '@/lib/account-links';
import { getSwipeStatus } from '@/lib/api/swipe';
import {
  listFlashViewers,
  listMyFlashes,
  VIEWERS_MAX_PAGES,
  type MyFlash,
} from '@/lib/api/swipe-social';
import { requireUser } from '@/lib/auth/session';
import { isLive, nextEnd } from '@/lib/swipe-flash';
import { requestWebapp } from '@/lib/webapp-request';
import { SwipeGate } from '../Gate';
import { publishFlashAction } from './actions';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const locale = resolveCruisingLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'Swipe.flash' });
  // Behind the account, and never indexed.
  return { title: t('title'), robots: { index: false, follow: false } };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The list the person asked to see more of (`?more=<id>&pages=<n>`), or nothing. */
function moreOf(search: Record<string, string | string[] | undefined>) {
  const id = typeof search.more === 'string' && UUID.test(search.more) ? search.more : null;
  const pages = typeof search.pages === 'string' ? Number(search.pages) : NaN;
  if (!id || !Number.isInteger(pages) || pages < 2) return null;
  return { id, pages: Math.min(pages, VIEWERS_MAX_PAGES) };
}

/** Why a person who cannot publish now still sees their Flashes. */
type Restriction = 'suspended' | 'terms';

/**
 * Create a Flash and My Flashes.
 *
 * Flash is always on: past the entry step the page is the form and My Flashes, each live one with
 * who opened it. With a suspension or rules to accept again, what the person already published
 * stays theirs to see and end, as the API allows (`mine` and the delete are never off): the page is
 * My Flashes alone, without the form and without the lists of people. Only when they have none is
 * it what any page of Swipe is then: the entry step.
 */
export default async function SwipeCreatePage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const locale = resolveCruisingLocale((await params).locale);
  await requireUser(locale, `/${locale}/swipe/create`);
  const status = await getSwipeStatus();
  const gate = await SwipeGate({ locale, status });
  const t = await getTranslations({ locale, namespace: 'Swipe.flash' });
  const now = Date.now();
  const viewBaseHref =
    (await requestWebapp()) === 'swipe' ? `/${locale}/flash` : `/${locale}/swipe/flash`;

  if (gate) {
    const mine = await listMyFlashes().catch(() => null);
    if (!mine || mine.length === 0) return gate;
    const restriction: Restriction = status.suspended ? 'suspended' : 'terms';
    const rows = mine.map((flash) => ({ ...flash, live: isLive(flash, now), viewers: null }));
    return (
      <MeShell title={t('mine.title')}>
        <p className={styles.notice} role="note">
          {t.rich(`restricted.${restriction}`, {
            link: (chunks) => (
              <Link href="/swipe/deck" prefetch={false}>
                {chunks}
              </Link>
            ),
          })}
        </p>
        <section className={meStyles.panel} aria-labelledby="flash-mine">
          <h2 id="flash-mine" className="visually-hidden">
            {t('mine.title')}
          </h2>
          <MyFlashes
            locale={locale}
            flashes={rows}
            endsAt={nextEnd(rows, now)}
            withViewers={false}
            viewBaseHref={viewBaseHref}
          />
        </section>
      </MeShell>
    );
  }

  const nickname = status.profile?.nickname ?? null;
  const more = moreOf((await searchParams) ?? {});

  // What the author is told about each Flash; the list of a live one is read at the same moment.
  const mine = await listMyFlashes().catch(() => null);
  const rows: FlashRow[] | null = mine && (await Promise.all(mine.map(withViewers)));

  async function withViewers(flash: MyFlash): Promise<FlashRow> {
    const live = isLive(flash, now);
    const pages = more?.id === flash.id ? more.pages : 1;
    const viewers = live ? await listFlashViewers(flash.id, pages).catch(() => null) : null;
    return { ...flash, live, viewers };
  }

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
        <p>
          <Link href="/swipe/archive">{t('mine.archiveLink')} →</Link>
        </p>
        {rows === null ? (
          <p role="alert">{t('mine.loadError')}</p>
        ) : rows.length === 0 ? (
          <p className={meStyles.muted}>{t('mine.empty')}</p>
        ) : (
          <MyFlashes
            locale={locale}
            flashes={rows}
            endsAt={nextEnd(rows, now)}
            viewBaseHref={viewBaseHref}
          />
        )}
      </section>
    </MeShell>
  );
}
