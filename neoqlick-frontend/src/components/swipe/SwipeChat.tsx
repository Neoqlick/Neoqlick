'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState, useTransition } from 'react';
import { Button } from '@/components/ui/Button';
import { useRouter } from '@/i18n/navigation';
import type { SwipeMessage, SwipeShareCard } from '@/lib/api/swipe';
import { isSafetyActive } from '@/lib/swipe-now';
import { useOwnHost } from '@/i18n/webapp-context';
import { swipeProfileHref } from '@/lib/swipe-profile';
import { LiveRingLink } from './LiveRingLink';
import { LiveShareCard } from './LiveShareCard';
import { mergeMessages, POLL_MS, SAFE_CHAT_MESSAGES, shareCardsOf } from './logic';
import { ReportForm } from './ReportForm';
import { VerifiedBadge } from '@/components/ui/VerifiedBadge';
import { CallButton } from '@/components/calls/CallButton';
import { callPageHref } from '@/lib/calls';
import styles from './Swipe.module.css';

type SwipeChatProps = {
  locale: string;
  matchId: string;
  /** The server says a video call may start here: both people have written. */
  canCall?: boolean;
  nickname: string;
  /** The partner's sentence, under their name. */
  bio: string | null;
  /** The partner's verification photo was approved. */
  verified: boolean;
  /** The partner's Live while they are live: their face gets the ring, as its own link to it. */
  liveId?: string | null;
  /** The partner's first live photo and the viewer's blur switch, for that face. */
  photoId?: string | null;
  blur?: boolean;
  /** Shown as a static safety card while in the future (48 hours on Now matches). */
  safetyUntil?: string | null;
  /** Same-tab link to Cruising's "Check on me" timer. */
  safetyTimerHref?: string;
  initial: SwipeMessage[];
  /** The cards of the Lives shared in `initial` (none from an older API). */
  initialCards?: SwipeShareCard[];
  loadAction: (
    matchId: string,
    after?: string,
  ) => Promise<
    { ok: true; items: SwipeMessage[]; cards?: SwipeShareCard[] } | { ok: false; gone: boolean }
  >;
  sendAction: (
    matchId: string,
    text: string,
  ) => Promise<{ ok: true; message: SwipeMessage } | { ok: false; contactBlocked?: boolean }>;
  endAction: (matchId: string, block: boolean) => Promise<{ ok: boolean }>;
  reportAction: (input: {
    matchId: string;
    reason: string;
    details?: string;
  }) => Promise<{ ok: boolean }>;
};

type PendingMessage = {
  id: string;
  text: string;
  createdAt: string;
  status: 'sending' | 'failed';
};

/** A text chat between two matches. New messages arrive by asking every few seconds. */
export function SwipeChat({
  locale,
  matchId,
  canCall = false,
  nickname,
  bio,
  verified,
  liveId = null,
  photoId = null,
  blur = false,
  safetyUntil,
  safetyTimerHref,
  initial,
  initialCards,
  loadAction,
  sendAction,
  endAction,
  reportAction,
}: SwipeChatProps) {
  const ownHost = useOwnHost();
  const t = useTranslations('Swipe.chat');
  const tv = useTranslations('Swipe');
  const tl = useTranslations('Swipe.live');
  const router = useRouter();
  const [messages, setMessages] = useState(initial);
  const [cards, setCards] = useState(() => shareCardsOf({}, initialCards));
  const [optimistic, setOptimistic] = useState<PendingMessage[]>([]);
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [gone, setGone] = useState(false);
  const [menu, setMenu] = useState<'none' | 'end' | 'report'>('none');
  const [pending, startTransition] = useTransition();
  const list = useRef<HTMLOListElement>(null);
  const lastRef = useRef<string | undefined>(initial.at(-1)?.createdAt);

  useEffect(() => {
    lastRef.current = messages.at(-1)?.createdAt;
  }, [messages]);

  useEffect(() => {
    if (gone) return undefined;
    const timer = setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      void loadAction(matchId, lastRef.current).then((result) => {
        if (result.ok) {
          // The cards come with every read, also an empty one: a Live that ended shows it now. They
          // change no message, so nothing here refreshes the page or moves the list.
          setCards((current) => shareCardsOf(current, result.cards));
          if (result.items.length > 0)
            setMessages((current) => mergeMessages(current, result.items));
        } else if (result.gone) {
          setGone(true);
        }
      });
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [loadAction, matchId, gone]);

  // The list beside the chat shows the last message and the count: when a message is added, sent or
  // received, ask for the current ones. Never while a send is pending: a refresh started inside that
  // transition (or before it ends) is entangled with it, and the composer would stay disabled until
  // the refresh is back. Not on the first render either.
  const shown = useRef(messages.length);
  useEffect(() => {
    if (pending || messages.length === shown.current) return;
    shown.current = messages.length;
    router.refresh();
  }, [messages.length, pending, router]);

  useEffect(() => {
    list.current?.lastElementChild?.scrollIntoView({ block: 'end' });
  }, [messages.length, optimistic.length]);

  function deliver(tempId: string, clean: string) {
    startTransition(async () => {
      try {
        const result = await sendAction(matchId, clean);
        if (result.ok) {
          setError(null);
          setOptimistic((current) => current.filter((item) => item.id !== tempId));
          setMessages((current) => mergeMessages(current, [result.message]));
        } else if (result.contactBlocked) {
          setOptimistic((current) => current.filter((item) => item.id !== tempId));
          setText((current) => (current ? current : clean));
          setError(t('contactBlocked', { count: SAFE_CHAT_MESSAGES }));
        } else {
          setOptimistic((current) =>
            current.map((item) => (item.id === tempId ? { ...item, status: 'failed' } : item)),
          );
          setError(t('sendError'));
        }
      } catch {
        setOptimistic((current) =>
          current.map((item) => (item.id === tempId ? { ...item, status: 'failed' } : item)),
        );
        setError(t('sendError'));
      }
    });
  }

  function submit(event: React.FormEvent) {
    event.preventDefault();
    const clean = text.trim();
    if (!clean) return;
    const tempId = `pending-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setText('');
    setError(null);
    setOptimistic((current) => [
      ...current,
      { id: tempId, text: clean, createdAt: new Date().toISOString(), status: 'sending' },
    ]);
    deliver(tempId, clean);
  }

  function retryPending(item: PendingMessage) {
    setError(null);
    setOptimistic((current) =>
      current.map((one) => (one.id === item.id ? { ...one, status: 'sending' } : one)),
    );
    deliver(item.id, item.text);
  }

  function finish(block: boolean) {
    startTransition(async () => {
      const result = await endAction(matchId, block);
      if (result.ok) router.push('/swipe/matches');
      else setError(t('error'));
    });
  }

  async function sendReport(reason: string, details: string) {
    const result = await reportAction({ matchId, reason, details });
    if (result.ok) router.push('/swipe/matches');
    else setError(t('error'));
  }

  const time = (iso: string) =>
    new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' }).format(new Date(iso));

  return (
    <div className={styles.chat} data-tabbar-hidden>
      <div className={styles.chatHeader}>
        <div className={liveId ? styles.chatWho : undefined}>
          {liveId ? (
            // Beside the title's own link to the profile, never inside it.
            <LiveRingLink
              locale={locale}
              liveId={liveId}
              photoId={photoId}
              name={nickname}
              blur={blur}
              label={tl('ringLabel', { name: nickname })}
              tag={tl('liveBadge')}
              size="3rem"
            />
          ) : null}
          <div>
            <h1 className={styles.chatTitle}>
              {nickname ? (
                // A plain link, never prefetched: opening a profile is the person's own act.
                <a href={swipeProfileHref(locale, nickname, ownHost)} className={styles.nameLink}>
                  {nickname}
                </a>
              ) : null}
              {verified ? <VerifiedBadge label={tv('verified')} /> : null}
            </h1>
            {bio ? <p className={styles.hint}>{bio}</p> : null}
          </div>
        </div>
        <div className={styles.matchActions}>
          {canCall ? (
            <CallButton
              href={callPageHref('swipe', locale, matchId, ownHost, { start: true })}
              name={nickname}
            />
          ) : null}
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setMenu(menu === 'end' ? 'none' : 'end')}
          >
            {t('endMenu')}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setMenu(menu === 'report' ? 'none' : 'report')}
          >
            {t('report')}
          </Button>
        </div>
      </div>
      {menu === 'end' ? (
        <div className={styles.confirm}>
          <p>{t('endLead', { nickname })}</p>
          <div className={styles.matchActions}>
            <Button variant="secondary" size="sm" disabled={pending} onClick={() => finish(false)}>
              {t('unmatch')}
            </Button>
            <Button variant="danger" size="sm" disabled={pending} onClick={() => finish(true)}>
              {t('block')}
            </Button>
          </div>
        </div>
      ) : null}
      {menu === 'report' ? (
        <ReportForm
          onSend={sendReport}
          onCancel={() => setMenu('none')}
          reasons={['MINOR', 'HARASSMENT', 'NON_CONSENSUAL', 'ILLEGAL', 'SPAM', 'OTHER']}
        />
      ) : null}
      {gone ? <p className={styles.notice}>{t('gone')}</p> : null}
      {isSafetyActive(safetyUntil) ? (
        <aside className={styles.nowSafety} aria-label={t('nowSafety.title')}>
          <p className={styles.nowSafetyTitle}>{t('nowSafety.title')}</p>
          <p className={styles.nowSafetyBody}>{t('nowSafety.body')}</p>
          {safetyTimerHref ? (
            <p className={styles.nowSafetyLinkRow}>
              <a href={safetyTimerHref} className={styles.nowSafetyLink}>
                {t('nowSafety.timerLink')}
              </a>
            </p>
          ) : null}
        </aside>
      ) : null}
      <ol ref={list} className={styles.messages} aria-live="polite">
        {messages.length === 0 && optimistic.length === 0 ? (
          <li className={styles.hint}>{t('empty', { nickname })}</li>
        ) : null}
        {messages.map((message) => (
          <li key={message.id} className={message.mine ? styles.mine : styles.theirs}>
            {message.flashReply ? (
              <span className={styles.flashReplyTag}>{t('flashReply')}</span>
            ) : null}
            {message.liveShare ? (
              <LiveShareCard locale={locale} card={cards[message.id]} blur={blur} />
            ) : (
              <span className={styles.bubble}>{message.text}</span>
            )}
            <time className={styles.time} dateTime={message.createdAt}>
              {time(message.createdAt)}
            </time>
          </li>
        ))}
        {optimistic.map((item) => (
          <li key={item.id} className={`${styles.mine} ${styles.pendingMessage}`}>
            <span className={styles.bubble}>{item.text}</span>
            <span className={styles.pendingMeta}>
              {item.status === 'sending' ? (
                t('sending')
              ) : (
                <button
                  type="button"
                  className={styles.retryBtn}
                  onClick={() => retryPending(item)}
                >
                  {t('retry')}
                </button>
              )}
            </span>
          </li>
        ))}
      </ol>
      <form className={styles.compose} onSubmit={submit}>
        <label className={styles.srOnly} htmlFor="swipe-message">
          {t('label')}
        </label>
        <input
          id="swipe-message"
          value={text}
          onChange={(event) => setText(event.target.value)}
          maxLength={1000}
          placeholder={t('placeholder')}
          autoComplete="off"
          disabled={gone}
        />
        <Button type="submit" size="sm" disabled={pending || gone || !text.trim()}>
          {t('send')}
        </Button>
      </form>
      {error ? (
        <p className={styles.error} role="alert">
          {error}
        </p>
      ) : null}
      <p className={styles.hint}>{t('safety')}</p>
      <p className={styles.guard}>{t('guard', { count: SAFE_CHAT_MESSAGES })}</p>
    </div>
  );
}
