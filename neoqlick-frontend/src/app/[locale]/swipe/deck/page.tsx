import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { FlashCircles } from '@/components/swipe/FlashCircles';
import styles from '@/components/swipe/Swipe.module.css';
import { SwipeDeck } from '@/components/swipe/SwipeDeck';
import { AdZone } from '@/components/videochat/AdZone';
import { resolveLocale } from '@/i18n/locale';
import { getSwipeDeck, getSwipeStatus, listMySwipePhotos } from '@/lib/api/swipe';
import { listFlashCircles } from '@/lib/api/swipe-social';
import { socialFlags } from '@/lib/app-menus';
import { hasLivePhoto } from '@/lib/swipe-photos';
import { requireUser } from '@/lib/auth/session';
import { blockPersonAction, deckAction, reportAction, undoAction, voteAction } from '../actions';
import { SwipeGate } from '../Gate';

/** Behind the account: kept out of search results. */
export const metadata: Metadata = { robots: { index: false, follow: false } };

type PageProps = { params: Promise<{ locale: string }> };

/** The cards: approved photos of other members, one at a time. */
export default async function SwipeDeckPage({ params }: PageProps) {
  const locale = resolveLocale((await params).locale);
  await requireUser(locale, `/${locale}/swipe/deck`);
  const status = await getSwipeStatus();
  const gate = await SwipeGate({ locale, status });
  if (gate) return gate;
  const t = await getTranslations({ locale, namespace: 'Swipe.deck' });
  const flashOn = socialFlags(status.social).flash;
  const [cards, photos, circles] = await Promise.all([
    getSwipeDeck(),
    // If the list fails, no nudge: better silent than telling someone with photos to add some.
    listMySwipePhotos().catch(() => null),
    // Circles hide silently on error so the deck always stays usable (architecture 6.2.1.13).
    flashOn ? listFlashCircles().catch(() => []) : Promise.resolve([]),
  ]);

  return (
    <>
      <h1 className={styles.srOnly}>{t('title')}</h1>
      {circles.length > 0 ? <FlashCircles locale={locale} circles={circles} /> : null}
      <SwipeDeck
        locale={locale}
        initial={cards}
        voteAction={voteAction}
        undoAction={undoAction}
        moreAction={deckAction}
        reportAction={reportAction}
        blockAction={blockPersonAction}
        hasPhotos={photos === null || hasLivePhoto(photos)}
        superLikesLeft={status.superLikesLeft}
        blur={status.profile?.blurPhotos ?? false}
      />
      <AdZone app="swipe" zone="deck" />
    </>
  );
}
