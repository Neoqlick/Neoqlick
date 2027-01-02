import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { MeShell } from '@/components/app/MeShell';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import meStyles from '@/components/app/MeSections.module.css';
import { MyFlashes, type FlashRow } from '@/components/swipe/MyFlashes';
import styles from '@/components/swipe/Flash.module.css';
import { Link } from '@/i18n/navigation';
import { resolveCruisingLocale } from '@/i18n/locale';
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

/**
 * The one list the person opened (`?more=<id>`, and `&pages=<n>` for more of it), or nothing. Only
 * that Flash's list is read: the route that lists people is limited per minute, so the page never
 * reads the list of every live Flash.
 */
function openedOf(search: Record<string, string | string[] | undefined>) {
  const id = typeof search.more === 'string' && UUID.test(search.more) ? search.more : null;
  if (!id) return null;
  const pages = typeof search.pages === 'string' ? Number(search.pages) : 1;
  return {
    id,
    pages: Number.isInteger(pages) && pages >= 1 ? Math.min(pages, VIEWERS_MAX_PAGES) : 1,
  };
}

/** Why a person who cannot publish now still sees their Flashes. */
type Restriction = 'suspended' | 'terms';

/**
 * My Flashes: each live one with who opened it, and the way to a new one (the composer at
 * `/swipe/create`, a screen of its own). With a suspension or rules to accept again, what the person already published
 * stays theirs to see and end, as the API allows (`mine` and the delete are never off): the page is
 * My Flashes alone, without the form and without the lists of people. Only when they have none is
 * it what any page of Swipe is then: the entry step.
 */
export default async function SwipeMyFlashesPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const locale = resolveCruisingLocale((await params).locale);
  await requireUser(locale, `/${locale}/swipe/my-flashes`);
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
    const rows = mine.map((flash) => ({
      ...flash,
      live: isLive(flash, now),
      open: false,
      viewers: null,
    }));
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
        <section className={meStyles.panel}>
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

  const opened = openedOf((await searchParams) ?? {});

  // What the author is told about each Flash (the number of people comes with `mine`); the list of
  // people is read only for the one Flash the person opened, if it is live.
  const mine = await listMyFlashes().catch(() => null);
  const rows: FlashRow[] | null = mine && (await Promise.all(mine.map(withViewers)));

  async function withViewers(flash: MyFlash): Promise<FlashRow> {
    const live = isLive(flash, now);
    const open = live && opened?.id === flash.id;
    const viewers = open ? await listFlashViewers(flash.id, opened.pages).catch(() => null) : null;
    return { ...flash, live, open, viewers };
  }

  return (
    <MeShell title={t('mine.title')}>
      {rows !== null && rows.length === 0 ? (
        <EmptyState
          title={t('mine.emptyTitle')}
          body={t('mine.empty')}
          action={<Button href="/swipe/create">{t('mine.newLink')}</Button>}
        />
      ) : (
        <>
          <p>
            <Button href="/swipe/create">{t('mine.newLink')}</Button>
          </p>

          <section className={meStyles.panel}>
            <p>
              <Link href="/swipe/archive" className="link-alone">
                {t('mine.archiveLink')} →
              </Link>
            </p>
            {rows === null ? (
              <p role="alert">{t('mine.loadError')}</p>
            ) : (
              <MyFlashes
                locale={locale}
                flashes={rows}
                endsAt={nextEnd(rows, now)}
                viewBaseHref={viewBaseHref}
              />
            )}
          </section>
        </>
      )}
    </MeShell>
  );
}
