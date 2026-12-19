import type { ReactNode } from 'react';
import { getTranslations } from 'next-intl/server';
import { MatchList } from '@/components/swipe/MatchList';
import styles from '@/components/swipe/Matches.module.css';
import { Page } from '@/components/ui/Page';
import { resolveCruisingLocale } from '@/i18n/locale';
import { getSwipeStatus } from '@/lib/api/swipe';
import { getCurrentUser } from '@/lib/auth/session';
import { listMatches } from '@/lib/swipe-matches';
import { SwipeGate } from '../Gate';

type LayoutProps = { children: ReactNode; params: Promise<{ locale: string }> };

/**
 * The matches' frame: below 64rem the list page or a chat on its own, from 64rem the list beside
 * the open chat (or the invitation to pick one). The list is the layout's, so it stays while the
 * chat changes; every route, gate and `noindex` stays the page's.
 */
export default async function SwipeMatchesLayout({ children, params }: LayoutProps) {
  const locale = resolveCruisingLocale((await params).locale);
  const column = <Page width="narrow">{children}</Page>;
  // Signed out, or behind the gate, or nobody to list: the page alone (it redirects or explains).
  if (!(await getCurrentUser())) return column;
  const status = await getSwipeStatus();
  if (await SwipeGate({ locale, status })) return column;
  const matches = await listMatches().catch(() => []);
  if (matches.length === 0) return column;
  const t = await getTranslations({ locale, namespace: 'Swipe.matches' });
  const tv = await getTranslations({ locale, namespace: 'Swipe' });
  const tp = await getTranslations({ locale, namespace: 'Swipe.profileView' });
  const labels = {
    you: t('you'),
    noMessages: t('noMessages'),
    verified: tv('verified'),
    profile: tp('profile'),
    album: (count: number) => tv('album.matchHint', { count }),
    unread: (count: number) => t('unread', { count }),
    viewProfileOf: (nickname: string) => tp('viewProfileOf', { nickname }),
  };

  return (
    <Page width="default" narrowFirst className={styles.shell}>
      <nav className={styles.side} aria-label={t('listLabel')}>
        {/* A long list is many Tab stops: this goes to the chat (or the invitation) at once. */}
        <a className={styles.skip} href="#matches-main">
          {t('skip')}
        </a>
        <MatchList
          locale={locale}
          matches={matches}
          blur={status.profile?.blurPhotos ?? false}
          compact
          labels={labels}
        />
      </nav>
      <div id="matches-main" className={styles.main} tabIndex={-1}>
        {children}
      </div>
    </Page>
  );
}
