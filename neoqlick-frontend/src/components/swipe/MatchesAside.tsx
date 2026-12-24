import { getTranslations } from 'next-intl/server';
import { resolveCruisingLocale } from '@/i18n/locale';
import { getSwipeStatus } from '@/lib/api/swipe';
import { getCurrentUser } from '@/lib/auth/session';
import { listMatches } from '@/lib/swipe-matches';
import { SwipeGate } from '@/app/[locale]/swipe/Gate';
import { MatchList } from './MatchList';
import { MatchesRefresh } from './MatchesRefresh';
import styles from './Matches.module.css';

/**
 * The matches beside the open chat (from 64rem). It is the `@list` slot of the matches routes, so it
 * is rendered again on every navigation between them: an unread badge is gone once its chat is
 * open, and a count is the current one. Signed out, behind the gate, or with nobody to list, it is
 * nothing, and the chat or the page stands alone in a narrow column. `openId` is the chat being
 * opened: it is shown read (opening it marks it read, and both are rendered together).
 */
export async function MatchesAside({ locale: raw, openId }: { locale: string; openId?: string }) {
  const locale = resolveCruisingLocale(raw);
  if (!(await getCurrentUser())) return null;
  const status = await getSwipeStatus();
  if (await SwipeGate({ locale, status })) return null;
  const listed = await listMatches().catch(() => []);
  if (listed.length === 0) return null;
  const matches = listed.map((match) => (match.id === openId ? { ...match, unread: 0 } : match));
  const t = await getTranslations({ locale, namespace: 'Swipe.matches' });
  const tv = await getTranslations({ locale, namespace: 'Swipe' });
  const tp = await getTranslations({ locale, namespace: 'Swipe.profileView' });
  const tl = await getTranslations({ locale, namespace: 'Swipe.live' });
  const labels = {
    you: t('you'),
    noMessages: t('noMessages'),
    sharedLive: t('sharedLive'),
    verified: tv('verified'),
    profile: tp('profile'),
    album: (count: number) => tv('album.matchHint', { count }),
    unread: (count: number) => t('unread', { count }),
    viewProfileOf: (nickname: string) => tp('viewProfileOf', { nickname }),
    live: tl('liveBadge'),
    liveOf: (nickname: string) => tl('ringLabel', { name: nickname }),
  };

  return (
    <nav className={styles.side} aria-label={t('listLabel')} data-page-aside>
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
      <MatchesRefresh />
    </nav>
  );
}
