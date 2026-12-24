'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Button } from '@/components/ui/Button';
import { VerifiedBadge } from '@/components/ui/VerifiedBadge';
import { useOwnHost } from '@/i18n/webapp-context';
import type { LiveScheduleCard, SchedulePage } from '@/lib/api/swipe-social';
import { formatCardTime, nextChangeIn } from '@/lib/live-schedule';
import { swipeProfileHref } from '@/lib/swipe-profile';
import styles from './Live.module.css';

type LiveComingUpProps = {
  locale: string;
  initial: SchedulePage<LiveScheduleCard>;
  /** The next page of cards. */
  moreAction: (
    after: string,
  ) => Promise<({ ok: true } & SchedulePage<LiveScheduleCard>) | { ok: false }>;
  /** Asks for the reminder of a card, or takes it back. */
  reminderAction: (id: string, on: boolean) => Promise<{ ok: true } | { ok: false; gone: boolean }>;
};

const subscribe = () => () => undefined;
/** More pages tried in a row when a page comes with nothing for this person. */
const EMPTY_PAGES_MAX = 5;

/**
 * "Coming up": one card for each host, their next scheduled Live, under the Lives that are on air.
 * Not there at all when there is none. The cards are not polled: a time that passes turns into
 * "Starting soon" here, by a timer of its own. Times are written only in the browser, in the
 * reader's own zone, so that the server never writes an hour.
 */
export function LiveComingUp({ locale, initial, moreAction, reminderAction }: LiveComingUpProps) {
  const t = useTranslations('Swipe.live');
  const tv = useTranslations('Swipe');
  const ownHost = useOwnHost();
  const inBrowser = useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  );
  const [cards, setCards] = useState(initial.items);
  const [next, setNext] = useState(initial.next);
  const [now, setNow] = useState(() => Date.now());
  const [announce, setAnnounce] = useState('');
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  /** A reminder the server refused or that never arrived: said, and heard by a screen reader. */
  const [refused, setRefused] = useState(false);
  /** Cards whose reminder is being asked for: one answer at a time for each. */
  const asking = useRef(new Set<string>());
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
    };
  }, []);

  // The time of the next card to pass: one timer, set again each time it fires.
  const times = cards.map((card) => card.startsAt).join('|');
  useEffect(() => {
    const wait = nextChangeIn(times ? times.split('|') : [], now);
    if (wait === null) return undefined;
    const timer = setTimeout(() => setNow(Date.now()), wait);
    return () => clearTimeout(timer);
  }, [times, now]);
  // A tab that slept wakes up with the right words.
  useEffect(() => {
    const wake = () => {
      if (document.visibilityState === 'visible') setNow(Date.now());
    };
    document.addEventListener('visibilitychange', wake);
    return () => document.removeEventListener('visibilitychange', wake);
  }, []);

  function remind(card: LiveScheduleCard) {
    if (asking.current.has(card.id)) return;
    const was = card.reminded;
    asking.current.add(card.id);
    setRefused(false);
    const set = (reminded: boolean) =>
      setCards((all) => all.map((one) => (one.id === card.id ? { ...one, reminded } : one)));
    // At once; it goes back if the server refuses.
    set(!was);
    setAnnounce(was ? '' : t('schedule.reminderOn'));
    void (async () => {
      let answer: Awaited<ReturnType<typeof reminderAction>> = { ok: false, gone: false };
      try {
        answer = await reminderAction(card.id, !was);
      } catch {
        // The network: the card goes back to what it was.
      }
      asking.current.delete(card.id);
      if (gone.current || answer.ok) return;
      if (answer.gone) setCards((all) => all.filter((one) => one.id !== card.id));
      else {
        set(was);
        setAnnounce('');
        setRefused(true);
      }
    })();
  }

  async function more() {
    let after = next;
    if (!after || loading) return;
    setLoading(true);
    setFailed(false);
    try {
      // A page can come short, or empty, and still have a next one: look on, but not for ever.
      for (let tries = 0; after && tries < EMPTY_PAGES_MAX; tries += 1) {
        const page = await moreAction(after);
        if (gone.current) return;
        if (!page.ok) {
          setFailed(true);
          return;
        }
        after = page.next;
        setNext(page.next);
        const fresh = page.items.filter((card) => !cards.some((one) => one.id === card.id));
        if (fresh.length > 0) {
          setCards((all) => [...all, ...fresh]);
          return;
        }
      }
    } catch {
      if (!gone.current) setFailed(true);
    } finally {
      if (!gone.current) setLoading(false);
    }
  }

  // Nothing for this person (yet): nothing is drawn, not an empty box.
  if (cards.length === 0) return null;

  return (
    <section className={styles.coming} aria-labelledby="live-coming-title">
      <h2 id="live-coming-title" className={styles.comingTitle}>
        {t('schedule.comingUp')}
      </h2>
      <output className={styles.srOnly}>{announce}</output>
      <ul className={styles.comingList}>
        {cards.map((card) => {
          const passed = inBrowser && Date.parse(card.startsAt) <= now;
          const time = !inBrowser
            ? ''
            : passed
              ? t('schedule.startingSoon')
              : formatCardTime(card.startsAt, locale);
          return (
            <li key={card.id} className={styles.comingCard}>
              <div className={styles.comingText}>
                <span className={styles.cardHost}>
                  <a
                    className={styles.cardHostName}
                    href={swipeProfileHref(locale, card.host.nickname, ownHost)}
                  >
                    {card.host.nickname}
                  </a>
                  {card.host.verified ? <VerifiedBadge label={tv('verified')} /> : null}
                </span>
                {card.title ? <p className={styles.cardTitle}>{card.title}</p> : null}
                <time className={styles.comingTime} dateTime={card.startsAt}>
                  {time}
                </time>
              </div>
              <Button
                variant="secondary"
                size="sm"
                className={styles.comingButton}
                aria-pressed={card.reminded}
                aria-label={t('schedule.remindNamed', { name: card.host.nickname, time })}
                onClick={() => remind(card)}
              >
                {card.reminded ? t('schedule.reminderOn') : t('schedule.remindMe')}
              </Button>
            </li>
          );
        })}
      </ul>
      {refused ? (
        <p className={styles.comingError} role="alert">
          {t('errors.generic')}
        </p>
      ) : null}
      {failed ? <p className={styles.comingError}>{t('errors.generic')}</p> : null}
      {next ? (
        <div>
          <Button variant="secondary" size="sm" disabled={loading} onClick={() => void more()}>
            {t('share.showMore')}
          </Button>
        </div>
      ) : null}
    </section>
  );
}
