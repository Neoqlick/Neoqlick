import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { SwipeChat } from '@/components/swipe/SwipeChat';
import { resolveCruisingLocale } from '@/i18n/locale';
import { isApiError } from '@/lib/api/errors';
import { getSwipeStatus, listSwipeAlbum, readSwipeMessages } from '@/lib/api/swipe';
import { listMatches } from '@/lib/swipe-matches';
import { getTranslations } from 'next-intl/server';
import styles from '@/components/swipe/Swipe.module.css';
import { requireUser } from '@/lib/auth/session';
import { ChatsBack } from '@/components/shell/ChatsBack';
import { appPageUrl } from '@/lib/shell-request';
import { messagesAction, reportAction, sendMessageAction, unmatchAction } from '../../actions';
import { SwipeGate } from '../../Gate';

/** Behind the account: kept out of search results. */
export const metadata: Metadata = { robots: { index: false, follow: false } };

type PageProps = { params: Promise<{ locale: string; id: string }> };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The chat with one match. */
export default async function SwipeChatPage({ params }: PageProps) {
  const { locale: raw, id } = await params;
  const locale = resolveCruisingLocale(raw);
  await requireUser(locale, `/${locale}/swipe/matches/${id}`);
  if (!UUID.test(id)) notFound();
  const status = await getSwipeStatus();
  const gate = await SwipeGate({ locale, status });
  if (gate) return gate;
  const match = (await listMatches()).find((item) => item.id === id);
  if (!match) notFound();
  let read;
  try {
    read = await readSwipeMessages(id);
  } catch (error) {
    if (isApiError(error) && error.status === 404) notFound();
    throw error;
  }
  const album = match.partner.albumPhotos > 0 ? await listSwipeAlbum(id).catch(() => []) : [];
  const t = await getTranslations({ locale, namespace: 'Swipe.album' });
  const nickname = match.partner.nickname;

  return (
    <>
      <ChatsBack locale={locale} />
      {album.length > 0 ? (
        <details className={styles.album}>
          <summary>
            🔒 {t('of', { nickname })} · {t('count', { count: album.length })}
          </summary>
          <ul className={styles.photoGrid}>
            {album.map((photo) => (
              <li key={photo.id} className={styles.photoItem}>
                <a href={`/${locale}/swipe/img/${photo.id}`} target="_blank" rel="noreferrer">
                  {/* oxlint-disable-next-line nextjs/no-img-element -- private image through the BFF route */}
                  <img
                    src={`/${locale}/swipe/img/${photo.id}`}
                    alt={t('alt', { nickname })}
                    className={`${styles.thumb} ${status.profile?.blurPhotos ? styles.blurred : ''}`}
                    loading="lazy"
                  />
                </a>
                <code className={styles.hint}>{photo.ref}</code>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      <SwipeChat
        locale={locale}
        matchId={id}
        canCall={match.canCall === true}
        nickname={match.partner.nickname}
        bio={match.partner.bio}
        verified={match.partner.verified}
        liveId={match.partner.liveId ?? null}
        photoId={match.partner.photoId}
        blur={status.profile?.blurPhotos ?? false}
        safetyUntil={match.safetyUntil ?? null}
        safetyTimerHref={await appPageUrl('cruising', locale, '/me/safety#timer')}
        initial={read.items}
        initialCards={read.cards}
        loadAction={messagesAction}
        sendAction={sendMessageAction}
        endAction={unmatchAction}
        reportAction={reportAction}
      />
    </>
  );
}
