'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState, useTransition } from 'react';
import { useRouter } from '@/i18n/navigation';
import type { SwipeMessage } from '@/lib/api/swipe';
import { isSafetyActive } from '@/lib/swipe-now';
import { swipeProfileHref } from '@/lib/swipe-profile';
import { mergeMessages, POLL_MS, SAFE_CHAT_MESSAGES } from './logic';
import { ReportForm } from './ReportForm';
import { VerifiedBadge } from '@/components/ui/VerifiedBadge';
import styles from './Swipe.module.css';

type SwipeChatProps = {
  locale: string;
  matchId: string;
  nickname: string;
  /** The partner's sentence, under their name. */
  bio: string | null;
  /** The partner's verification photo was approved. */
  verified: boolean;
  /** Shown as a static safety card while in the future (48 hours on Now matches). */
  safetyUntil?: string | null;
  /** Same-tab link to Cruising's "Check on me" timer. */
  safetyTimerHref?: string;
  initial: SwipeMessage[];
  loadAction: (
    matchId: string,
    after?: string,
  ) => Promise<{ ok: true; items: SwipeMessage[] } | { ok: false; gone: boolean }>;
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

/** A text chat between two matches. New messages arrive by asking every few seconds. */
export function SwipeChat({
  locale,
  matchId,
  nickname,
  bio,
  verified,
  safetyUntil,
  safetyTimerHref,
  initial,
  loadAction,
  sendAction,
  endAction,
  reportAction,
}: SwipeChatProps) {
  const t = useTranslations('Swipe.chat');
  const tv = useTranslations('Swipe');
  const router = useRouter();
  const [messages, setMessages] = useState(initial);
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [gone, setGone] = useState(false);
  const [menu, setMenu] = useState<'none' | 'end' | 'report'>('none');
  const [pending, startTransition] = useTransition();
  const list = useRef<HTMLOListElement>(null);
  const last = messages.at(-1)?.createdAt;

  useEffect(() => {
    if (gone) return undefined;
    const timer = setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      void loadAction(matchId, last).then((result) => {
        if (result.ok) {
          if (result.items.length > 0)
            setMessages((current) => mergeMessages(current, result.items));
        } else if (result.gone) {
          setGone(true);
        }
      });
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [loadAction, matchId, last, gone]);

  useEffect(() => {
    list.current?.lastElementChild?.scrollIntoView({ block: 'end' });
  }, [messages.length]);

  function submit(event: React.FormEvent) {
    event.preventDefault();
    const clean = text.trim();
    if (!clean) return;
    startTransition(async () => {
      const result = await sendAction(matchId, clean);
      if (result.ok) {
        setText('');
        setError(null);
        setMessages((current) => mergeMessages(current, [result.message]));
      } else {
        setError(
          result.contactBlocked
            ? t('contactBlocked', { count: SAFE_CHAT_MESSAGES })
            : t('sendError'),
        );
      }
    });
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
        <div>
          <h1 className={styles.chatTitle}>
            {nickname ? (
              // A plain link, never prefetched: opening a profile is the person's own act.
              <a href={swipeProfileHref(locale, nickname)} className={styles.nameLink}>
                {nickname}
              </a>
            ) : null}
            {verified ? <VerifiedBadge label={tv('verified')} /> : null}
          </h1>
          {bio ? <p className={styles.hint}>{bio}</p> : null}
        </div>
        <div className={styles.matchActions}>
          <button
            type="button"
            className={styles.ghost}
            onClick={() => setMenu(menu === 'end' ? 'none' : 'end')}
          >
            {t('endMenu')}
          </button>
          <button
            type="button"
            className={styles.reportLink}
            onClick={() => setMenu(menu === 'report' ? 'none' : 'report')}
          >
            {t('report')}
          </button>
        </div>
      </div>
      {menu === 'end' ? (
        <div className={styles.confirm}>
          <p>{t('endLead', { nickname })}</p>
          <div className={styles.matchActions}>
            <button
              type="button"
              className={styles.ghost}
              disabled={pending}
              onClick={() => finish(false)}
            >
              {t('unmatch')}
            </button>
            <button
              type="button"
              className={styles.danger}
              disabled={pending}
              onClick={() => finish(true)}
            >
              {t('block')}
            </button>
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
        {messages.length === 0 ? <li className={styles.hint}>{t('empty', { nickname })}</li> : null}
        {messages.map((message) => (
          <li key={message.id} className={message.mine ? styles.mine : styles.theirs}>
            {message.flashReply ? (
              <span className={styles.flashReplyTag}>{t('flashReply')}</span>
            ) : null}
            <span className={styles.bubble}>{message.text}</span>
            <time className={styles.time} dateTime={message.createdAt}>
              {time(message.createdAt)}
            </time>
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
        <button type="submit" className={styles.primary} disabled={pending || gone || !text.trim()}>
          {t('send')}
        </button>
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
