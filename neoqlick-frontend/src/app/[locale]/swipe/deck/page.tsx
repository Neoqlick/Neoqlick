import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { FlashTray } from '@/components/swipe/FlashTray';
import styles from '@/components/swipe/Swipe.module.css';
import { SwipeDeck } from '@/components/swipe/SwipeDeck';
import { AdZone } from '@/components/videochat/AdZone';
import { resolveCruisingLocale } from '@/i18n/locale';
import { getSwipeDeck, getSwipeStatus, listMySwipePhotos } from '@/lib/api/swipe';
import { getFlashTray, listLiveStreams, listMyFlashes } from '@/lib/api/swipe-social';
import { oldestLiveId } from '@/lib/swipe-flash';
import { requestWebapp } from '@/lib/webapp-request';
import { hasLivePhoto } from '@/lib/swipe-photos';
import { requireUser } from '@/lib/auth/session';
import { blockPersonAction, deckAction, reportAction, undoAction, voteAction } from '../actions';
import { SwipeGate } from '../Gate';
import { Page } from '@/components/ui/Page';

/** Behind the account: kept out of search results. */
export const metadata: Metadata = { robots: { index: false, follow: false } };

type PageProps = { params: Promise<{ locale: string }> };

/** The cards: approved photos of other members, one at a time. */
export default async function SwipeDeckPage({ params }: PageProps) {
  const locale = resolveCruisingLocale((await params).locale);
  await requireUser(locale, `/${locale}/swipe/deck`);
  const status = await getSwipeStatus();
  const gate = await SwipeGate({ locale, status });
  if (gate) return gate;
  const t = await getTranslations({ locale, namespace: 'Swipe.deck' });
  const [cards, photos, tray, lives] = await Promise.all([
    getSwipeDeck(),
    // If the list fails, no nudge: better silent than telling someone with photos to add some.
    listMySwipePhotos().catch(() => null),
    // The tray hides silently on error so the deck always stays usable.
    getFlashTray().catch(() => null),
    listLiveStreams().catch(() => []),
  ]);

  // The tray's own circle opens the author mode on the viewer's oldest live Flash (the tray carries
  // only a count), so the list is read only when there is one.
  const ownFlashId =
    tray && tray.mine.live > 0
      ? oldestLiveId(await listMyFlashes().catch(() => []), Date.now())
      : null;
  const base = (await requestWebapp()) === 'swipe' ? `/${locale}` : `/${locale}/swipe`;
  const blur = status.profile?.blurPhotos ?? false;

  return (
    <Page width="narrow">
      <div className={styles.deckColumn}>
        <h1 className={styles.srOnly}>{t('title')}</h1>
        {/* One row: the viewer's circle, the people who are live, then the Flash people. If the
            Flash tray cannot be read the Lives still show, with an empty tray of Flashes. */}
        {tray || lives.length > 0 ? (
          <FlashTray
            locale={locale}
            tray={tray ?? { people: [], mine: { photoId: null, nickname: null, live: 0 } }}
            ownFlashId={ownFlashId}
            blur={blur}
            base={base}
            lives={lives}
          />
        ) : null}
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
      </div>
    </Page>
  );
}
