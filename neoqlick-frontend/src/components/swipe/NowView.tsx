'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useState, useTransition } from 'react';
import { Link } from '@/i18n/navigation';
import type { NowInterestActionResult, StartNowResult } from '@/app/[locale]/swipe/now/actions';
import { VerifiedBadge } from '@/components/ui/VerifiedBadge';
import type { NowCard, NowCity, NowList } from '@/lib/api/swipe-social';
import {
  minutesLeft,
  NOW_INTENTIONS,
  NOW_LINE_MAX,
  NOW_MINUTES,
  NOW_POLL_MS,
  type NowDuration,
  type NowIntention,
} from '@/lib/swipe-now';
import { swipeProfileHref } from '@/lib/swipe-profile';
import { ReportForm } from './ReportForm';
import styles from './Now.module.css';
import { Page } from '@/components/ui/Page';

type NowViewProps = {
  locale: string;
  cities: NowCity[];
  initial: NowList;
  hasLivePhoto: boolean;
  blur: boolean;
  startAction: (
    locale: string,
    input: { cityId: string; intention: string; line: string; minutes: number },
  ) => Promise<StartNowResult>;
  stopAction: (locale: string) => Promise<{ ok: boolean }>;
  refreshAction: () => Promise<{ ok: true; list: NowList } | { ok: false; closed: boolean }>;
  interestAction: (
    locale: string,
    availabilityId: string,
    interested: boolean,
  ) => Promise<NowInterestActionResult>;
  reportAction: (
    locale: string,
    input: { availabilityId: string; reason: string; details?: string; block?: boolean },
  ) => Promise<{ ok: boolean }>;
};

const NOW_REPORT_REASONS = [
  'MINOR',
  'NON_CONSENSUAL',
  'ILLEGAL',
  'HARASSMENT',
  'SPAM',
  'OTHER',
] as const;

/** Swipe Now: city-level availability without geolocation, single-tap stop and mutual interest cards. */
export function NowView({
  locale,
  cities,
  initial,
  hasLivePhoto,
  blur,
  startAction,
  stopAction,
  refreshAction,
  interestAction,
  reportAction,
}: NowViewProps) {
  const t = useTranslations('Swipe.now');
  const tv = useTranslations('Swipe');
  const tg = useTranslations('Swipe.genders');

  const [list, setList] = useState<NowList>(initial);
  const [cityId, setCityId] = useState<string>(initial.mine?.cityId ?? cities[0]?.id ?? '');
  const [intention, setIntention] = useState<NowIntention>(initial.mine?.intention ?? 'CHAT');
  const [line, setLine] = useState<string>(initial.mine?.line ?? '');
  const [minutes, setMinutes] = useState<NowDuration>(60);
  const [error, setError] = useState<string | null>(null);
  const [match, setMatch] = useState<{ id: string; nickname: string } | null>(null);
  const [reportingId, setReportingId] = useState<string | null>(null);
  const [reportBlock, setReportBlock] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [busyCardId, setBusyCardId] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);
  const [pending, startTransition] = useTransition();

  const mine = list.mine;
  const mineId = mine?.id ?? null;
  const activeCity = cities.find((city) => city.id === mine?.cityId);
  const remaining = mine ? minutesLeft(mine.expiresAt, nowMs) : 0;

  // Update the countdown every 30 s while ON without touching focus.
  useEffect(() => {
    if (!mineId) return undefined;
    const tick = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(tick);
  }, [mineId]);

  // Visibility-aware 60 s refresh while ON.
  useEffect(() => {
    if (!mineId) return undefined;
    const timer = setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      void refreshAction().then((result) => {
        if (result.ok) {
          setList(result.list);
          setNowMs(Date.now());
        }
      });
    }, NOW_POLL_MS);
    return () => clearInterval(timer);
  }, [mineId, refreshAction]);

  function handleStart(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    startTransition(async () => {
      const result = await startAction(locale, { cityId, intention, line, minutes });
      if (result.ok) {
        setList(result.list);
        setNowMs(Date.now());
        setMatch(null);
      } else {
        setError(result.message);
      }
    });
  }

  function handleStop() {
    setError(null);
    setStopping(true);
    startTransition(async () => {
      try {
        const result = await stopAction(locale);
        if (result.ok) {
          setList({ mine: null, waiting: false, items: [] });
          setReportingId(null);
          setMatch(null);
        } else {
          setError(t('errors.generic'));
        }
      } finally {
        setStopping(false);
      }
    });
  }

  function handleRefresh() {
    setError(null);
    startTransition(async () => {
      const result = await refreshAction();
      if (result.ok) {
        setList(result.list);
        setNowMs(Date.now());
      } else {
        setError(t('errors.generic'));
      }
    });
  }

  function handleInterest(card: NowCard, interested: boolean) {
    setError(null);
    setBusyCardId(card.id);
    startTransition(async () => {
      const result = await interestAction(locale, card.id, interested);
      setBusyCardId(null);
      if (result.ok) {
        setList((current) => ({
          ...current,
          items: current.items.filter((item) => item.id !== card.id),
        }));
        if (result.match) setMatch(result.match);
      } else {
        if (result.gone) {
          setList((current) => ({
            ...current,
            items: current.items.filter((item) => item.id !== card.id),
          }));
        }
        setError(result.message);
      }
    });
  }

  async function handleReport(card: NowCard, reason: string, details: string) {
    setError(null);
    const result = await reportAction(locale, {
      availabilityId: card.id,
      reason,
      details,
      block: reportBlock,
    });
    if (result.ok) {
      setReportingId(null);
      setReportBlock(false);
      setList((current) => ({
        ...current,
        items: current.items.filter((item) => item.id !== card.id),
      }));
    } else {
      setError(t('errors.generic'));
    }
  }

  return (
    <Page width="default" className={styles.page}>
      <header className={styles.header}>
        <h1 className={styles.title}>{t('title')}</h1>
        <p className={styles.lead}>{t('lead')}</p>
      </header>

      {error ? (
        <p className={styles.error} role="alert">
          {error}
        </p>
      ) : null}

      {match ? (
        <section className={styles.matchBanner} aria-live="polite">
          <p>{t('matched', { nickname: match.nickname })}</p>
          <Link href={`/swipe/matches/${match.id}`} className={styles.primary}>
            {t('openChat')}
          </Link>
        </section>
      ) : null}

      {!mine ? (
        !hasLivePhoto ? (
          <section className={styles.notice}>
            <p>{t('needsPhoto')}</p>
            <div>
              <Link href="/swipe/me" className={styles.primary}>
                {t('goToProfile')}
              </Link>
            </div>
          </section>
        ) : cities.length === 0 ? (
          <section className={styles.notice}>
            <p>{t('noCities')}</p>
          </section>
        ) : (
          <div className={styles.layout}>
            <form className={styles.form} onSubmit={handleStart}>
              <div className={styles.field}>
                <label className={styles.label} htmlFor="now-city">
                  {t('form.city')}
                </label>
                <select
                  id="now-city"
                  className={styles.select}
                  value={cityId}
                  onChange={(event) => setCityId(event.target.value)}
                  required
                >
                  {cities.map((city) => (
                    <option key={city.id} value={city.id}>
                      {city.name} ({city.countryCode})
                    </option>
                  ))}
                </select>
                <p className={styles.hint}>{t('form.cityHint')}</p>
              </div>

              <fieldset className={styles.field}>
                <legend className={styles.label}>{t('form.intention')}</legend>
                <div className={styles.choices}>
                  {NOW_INTENTIONS.map((value) => (
                    <label key={value} className={styles.choice}>
                      <input
                        type="radio"
                        name="intention"
                        value={value}
                        checked={intention === value}
                        onChange={() => setIntention(value)}
                      />
                      <span>{t(`intentions.${value}`)}</span>
                    </label>
                  ))}
                </div>
              </fieldset>

              <div className={styles.field}>
                <label className={styles.label} htmlFor="now-line">
                  {t('form.line')}
                </label>
                <input
                  id="now-line"
                  className={styles.input}
                  value={line}
                  onChange={(event) => setLine(event.target.value)}
                  maxLength={NOW_LINE_MAX}
                  placeholder={t('form.linePlaceholder')}
                  autoComplete="off"
                />
                <p className={styles.hint}>
                  {t('form.lineHint')} ({line.length}/{NOW_LINE_MAX})
                </p>
              </div>

              <fieldset className={styles.field}>
                <legend className={styles.label}>{t('form.duration')}</legend>
                <div className={styles.choices}>
                  {NOW_MINUTES.map((value) => (
                    <label key={value} className={styles.choice}>
                      <input
                        type="radio"
                        name="minutes"
                        value={value}
                        checked={minutes === value}
                        onChange={() => setMinutes(value)}
                      />
                      <span>{t('form.minutes', { count: value })}</span>
                    </label>
                  ))}
                </div>
              </fieldset>

              <div>
                <button type="submit" className={styles.primary} disabled={pending || !cityId}>
                  {pending ? t('form.starting') : t('form.start')}
                </button>
              </div>
            </form>

            <aside className={styles.explain}>
              <h2 className={styles.explainTitle}>{t('how.title')}</h2>
              <ul className={styles.facts}>
                <li>{t('how.cityOnly')}</li>
                <li>{t('how.autoOff')}</li>
                <li>{t('how.mutual')}</li>
                <li>{t('how.filtersLocked')}</li>
              </ul>
            </aside>
          </div>
        )
      ) : (
        <>
          <section className={styles.activeBar}>
            <div className={styles.activeMeta}>
              <h2 className={styles.activeTitle}>
                {activeCity ? `${activeCity.name} (${activeCity.countryCode})` : mine.cityId} ·{' '}
                {t(`intentions.${mine.intention}`)}
              </h2>
              {mine.line ? <p className={styles.activeLine}>{mine.line}</p> : null}
              <p className={styles.hint}>{t('active.remaining', { minutes: remaining })}</p>
            </div>
            <div className={styles.activeActions}>
              <button
                type="button"
                className={styles.ghost}
                disabled={pending || stopping}
                onClick={handleRefresh}
              >
                {t('active.refresh')}
              </button>
              <button
                type="button"
                className={styles.danger}
                disabled={stopping}
                onClick={handleStop}
              >
                {stopping ? t('active.stopping') : t('active.stop')}
              </button>
            </div>
          </section>

          {list.waiting ? (
            <section className={styles.notice}>
              <p>{t('waiting')}</p>
            </section>
          ) : list.items.length === 0 ? (
            <section className={styles.notice}>
              <p>{t('empty')}</p>
            </section>
          ) : (
            <ul className={styles.grid}>
              {list.items.map((card) => (
                <li key={card.id} className={styles.card}>
                  {/* oxlint-disable-next-line nextjs/no-img-element -- private Swipe photo through BFF route */}
                  <img
                    src={`/${locale}/swipe/img/${card.photoId}`}
                    alt={card.nickname}
                    className={`${styles.photo} ${blur ? styles.blurred : ''}`}
                    loading="lazy"
                  />
                  <div className={styles.cardBody}>
                    <div>
                      <div className={styles.cardHead}>
                        <h3 className={styles.name}>
                          <a
                            href={swipeProfileHref(locale, card.nickname)}
                            className={styles.nameLink}
                          >
                            {card.nickname}
                          </a>
                          {card.verified ? <VerifiedBadge label={tv('verified')} /> : null}
                        </h3>
                        <span className={styles.badge}>{t(`intentions.${card.intention}`)}</span>
                      </div>
                      {card.gender ? (
                        <p className={styles.hint}>
                          {tg(card.gender as 'WOMAN' | 'MAN' | 'NONBINARY')}
                        </p>
                      ) : null}
                      {card.line ? <p className={styles.cardLine}>{card.line}</p> : null}
                    </div>

                    <div className={styles.cardActions}>
                      <button
                        type="button"
                        className={styles.primary}
                        disabled={pending || busyCardId === card.id}
                        onClick={() => handleInterest(card, true)}
                      >
                        {t('card.interested')}
                      </button>
                      <button
                        type="button"
                        className={styles.ghost}
                        disabled={pending || busyCardId === card.id}
                        onClick={() => handleInterest(card, false)}
                      >
                        {t('card.pass')}
                      </button>
                      <button
                        type="button"
                        className={styles.ghost}
                        disabled={pending}
                        onClick={() => {
                          setReportingId((current) => (current === card.id ? null : card.id));
                          setReportBlock(false);
                        }}
                      >
                        {t('card.report')}
                      </button>
                    </div>

                    {reportingId === card.id ? (
                      <div className={styles.reportBlock}>
                        <label className={styles.blockToggle}>
                          <input
                            type="checkbox"
                            checked={reportBlock}
                            onChange={(event) => setReportBlock(event.target.checked)}
                          />
                          <span>{t('card.alsoBlock')}</span>
                        </label>
                        <ReportForm
                          reasons={NOW_REPORT_REASONS}
                          onSend={(reason, details) => handleReport(card, reason, details)}
                          onCancel={() => {
                            setReportingId(null);
                            setReportBlock(false);
                          }}
                        />
                      </div>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </Page>
  );
}
