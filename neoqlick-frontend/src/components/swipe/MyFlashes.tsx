'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { blockViewerAction, deleteFlashAction } from '@/app/[locale]/swipe/my-flashes/actions';
import type { FlashViewers, MyFlash } from '@/lib/api/swipe-social';
import { CONTACT_EMAIL } from '@/lib/brand';
import { formatDateTime } from '@/lib/format';
import type { AppLocale } from '@/i18n/routing';
import {
  canDelete,
  REFRESH_EVERY_MS,
  VIEWERS_MAX_PAGES,
  VIEWERS_PAGE_SIZE,
} from '@/lib/swipe-flash';
import { FlashConfirm } from './FlashConfirm';
import { FlashRefresh } from './FlashRefresh';
import styles from './Flash.module.css';

/** One of my Flashes as the page hands it over: live is judged by the server, at the moment it read. */
export type FlashRow = MyFlash & {
  live: boolean;
  /** Whether the person opened this Flash's list: only then is it read. */
  open: boolean;
  /** The list of the open one (the pages of it the page read), or null when it could not be read. */
  viewers: FlashViewers | null;
};

type MyFlashesProps = {
  locale: AppLocale;
  flashes: FlashRow[];
  endsAt: number | null;
  /**
   * Whether the lists of people are part of the page: not while the person cannot publish (Flash
   * closed to them, a suspension, rules to accept), when only the states and the delete are left.
   */
  withViewers?: boolean;
  /** Where a Flash opens: `/{locale}/flash` on the Swipe host, `/{locale}/swipe/flash` elsewhere. */
  viewBaseHref?: string;
};

/**
 * My Flashes: each one named by when it ends, with its state and, while it
 * is live, how many people opened it and, when the person opens the list of one, who by name with
 * their reaction and a Block button. Ending one asks first. The page asks the server again every 15
 * seconds while a Flash is live and the page is visible (it reads the list of the open one only),
 * once more when the nearest one ends, and not at all after that: an ended Flash shows no list and
 * no number.
 */
export function MyFlashes({
  locale,
  flashes,
  endsAt,
  withViewers = true,
  viewBaseHref,
}: MyFlashesProps) {
  const [announcement, setAnnouncement] = useState('');
  // Space out auto-refresh when the open list is past page 1 so polling stays well under the API's 30/min limit.
  const maxPages = Math.max(1, ...flashes.map((flash) => flash.viewers?.pages ?? 1));
  return (
    <>
      <FlashRefresh
        active={withViewers && flashes.some((flash) => flash.live)}
        endsAt={endsAt}
        everyMs={REFRESH_EVERY_MS * maxPages}
      />
      <ul className={styles.list}>
        {flashes.map((flash) => (
          <li key={flash.id}>
            <FlashItem
              locale={locale}
              flash={flash}
              withViewers={withViewers}
              viewBaseHref={viewBaseHref ?? `/${locale}/swipe/flash`}
              announce={setAnnouncement}
            />
          </li>
        ))}
      </ul>
      <output aria-live="polite" className="visually-hidden">
        {announcement}
      </output>
    </>
  );
}

function FlashItem({
  locale,
  flash,
  withViewers,
  viewBaseHref,
  announce,
}: {
  locale: AppLocale;
  flash: FlashRow;
  withViewers: boolean;
  viewBaseHref: string;
  announce: (text: string) => void;
}) {
  const t = useTranslations('Swipe.flash.mine');
  const status = flash.live ? 'LIVE' : flash.status === 'LIVE' ? 'EXPIRED' : flash.status;
  const heading = useRef<HTMLHeadingElement>(null);
  const ending = useRef(false);
  const endable = canDelete(status);
  // A Flash is called by when it ends (the time it was given, whatever happened to it since); its
  // reference is what the person quotes to the team.
  const when = formatDateTime(flash.expiresAt, locale);

  // Ending a Flash takes its button away: the focus goes to its heading and the outcome is said.
  useEffect(() => {
    if (!ending.current || endable) return;
    ending.current = false;
    heading.current?.focus();
    announce(t('deleted'));
  }, [endable, announce, t]);

  return (
    <article className={styles.item} aria-labelledby={`flash-${flash.id}`}>
      <h2 id={`flash-${flash.id}`} ref={heading} tabIndex={-1} className={styles.itemTitle}>
        <span>
          {t.rich('item', {
            when,
            time: (chunks) => <time dateTime={flash.expiresAt}>{chunks}</time>,
          })}
        </span>
        <span className={`${styles.status} ${styles[`status${status}`]}`}>
          {t(`status.${status}`)}
        </span>
      </h2>
      <dl className={styles.facts2}>
        <div>
          <dt>{t('audienceLabel')}</dt>
          <dd>{t(`audience.${flash.audience}`)}</dd>
        </div>
        <div>
          <dt>{t('modeLabel')}</dt>
          <dd>{t(`mode.${flash.viewMode}`)}</dd>
        </div>
        <div>
          <dt>{t('refLabel')}</dt>
          <dd className={styles.ref}>{flash.ref}</dd>
        </div>
      </dl>
      <p className={styles.state}>{t(`stateText.${status}`, { email: CONTACT_EMAIL })}</p>
      {flash.live && withViewers ? (
        // A plain link to the viewer (author mode there): it needs no script and is never prefetched.
        <p className={styles.viewOwn}>
          <a
            href={`${viewBaseHref}/${encodeURIComponent(flash.id)}`}
            className={styles.moreLink}
            aria-label={t('viewLabel', { when })}
          >
            {t('view')}
          </a>
        </p>
      ) : null}
      {flash.live && withViewers ? (
        <Viewers locale={locale} flash={flash} announce={announce} />
      ) : null}
      {endable ? (
        <FlashConfirm
          trigger={t('delete')}
          triggerLabel={t('deleteLabel', { when })}
          question={t(flash.live ? 'deleteQuestionLive' : 'deleteQuestion')}
          confirm={t('deleteYes')}
          pending={t('deleting')}
          cancel={t('cancel')}
          action={deleteFlashAction.bind(null, locale, flash.id)}
          onSubmit={() => {
            ending.current = true;
          }}
          onError={() => {
            ending.current = false;
          }}
        />
      ) : null}
    </article>
  );
}

/** The anchor of the first person a "See more" brought: the browser goes there, with or without script. */
const moreAnchor = (flashId: string) => `more-${flashId}`;

/** Who has opened a live Flash, by the name they opened it with, and what they reacted. */
function Viewers({
  locale,
  flash,
  announce,
}: {
  locale: AppLocale;
  flash: FlashRow;
  announce: (text: string) => void;
}) {
  const t = useTranslations('Swipe.flash.viewers');
  const heading = useRef<HTMLHeadingElement>(null);
  const viewerItems = flash.viewers?.items;
  const items = viewerItems ?? [];
  const pages = flash.viewers?.pages ?? 1;
  // The person being blocked, until their ref leaves the list (works even when page 1 refills to 100).
  const blocking = useRef<{ ref: string; nickname: string } | null>(null);
  // Where the people of the last page asked for start (the first of them takes the anchor).
  const firstOfLast = pages > 1 ? Math.min((pages - 1) * VIEWERS_PAGE_SIZE, items.length - 1) : -1;

  useEffect(() => {
    const target = blocking.current;
    if (!target || viewerItems?.some((viewer) => viewer.ref === target.ref)) return;
    // The row went with the block: the focus has nowhere to be, so it goes to the heading.
    blocking.current = null;
    heading.current?.focus();
    announce(t('blocked', { name: target.nickname }));
  }, [viewerItems, announce, t]);

  const total = flash.viewers?.total ?? 0;
  const itemAnchor = `flash-${flash.id}`;

  if (!flash.open) {
    // The number comes with the list of Flashes; the people are read when the person asks.
    return (
      <section aria-labelledby={`viewers-${flash.id}`} className={styles.viewers}>
        <h3 id={`viewers-${flash.id}`} ref={heading} tabIndex={-1} className={styles.viewersTitle}>
          {t('title')}
        </h3>
        {flash.views === null ? null : (
          <p className={styles.count}>{t('count', { count: flash.views })}</p>
        )}
        {flash.views === 0 ? (
          <p className={styles.hint}>{t('empty')}</p>
        ) : (
          <p className={styles.more}>
            <a
              href={`?more=${encodeURIComponent(flash.id)}#viewers-${flash.id}`}
              className={styles.moreLink}
              aria-label={t('showLabel')}
            >
              {t('show')}
            </a>
          </p>
        )}
      </section>
    );
  }

  const moreHref = `?more=${encodeURIComponent(flash.id)}&pages=${pages + 1}#${moreAnchor(flash.id)}`;

  return (
    <section aria-labelledby={`viewers-${flash.id}`} className={styles.viewers}>
      <h3 id={`viewers-${flash.id}`} ref={heading} tabIndex={-1} className={styles.viewersTitle}>
        {t('title')}
      </h3>
      <p className={styles.hint}>{t('lead')}</p>
      {flash.viewers === null ? (
        <p className={styles.hint}>{t('loadError')}</p>
      ) : items.length === 0 ? (
        <p className={styles.hint}>{t('empty')}</p>
      ) : (
        <>
          <p className={styles.count}>{t('count', { count: flash.views ?? total })}</p>
          <ul className={styles.people}>
            {items.map((viewer, index) => (
              <li
                key={viewer.ref}
                className={styles.person}
                id={index === firstOfLast ? moreAnchor(flash.id) : undefined}
                tabIndex={index === firstOfLast ? -1 : undefined}
              >
                <div className={styles.personName}>
                  <span className={styles.nickname}>@{viewer.nickname}</span>
                  {viewer.reaction ? (
                    <span className={styles.reaction}>
                      {t('reaction', { kind: t(`reactions.${viewer.reaction}`) })}
                    </span>
                  ) : null}
                </div>
                <FlashConfirm
                  trigger={t('block')}
                  triggerLabel={t('blockLabel', { name: viewer.nickname })}
                  question={t('blockQuestion', { name: viewer.nickname })}
                  confirm={t('blockYes')}
                  pending={t('blocking')}
                  cancel={t('cancel')}
                  action={blockViewerAction.bind(null, locale, flash.id, viewer.ref)}
                  onSubmit={() => {
                    blocking.current = { ref: viewer.ref, nickname: viewer.nickname };
                  }}
                  onError={() => {
                    blocking.current = null;
                  }}
                />
              </li>
            ))}
          </ul>
        </>
      )}
      <p className={styles.more}>
        <a href={`?#${itemAnchor}`} className={styles.moreLink} aria-label={t('hideLabel')}>
          {t('hide')}
        </a>
      </p>
      {flash.viewers && total > items.length ? (
        <p className={styles.more}>
          <span className={styles.hint}>{t('shown', { shown: items.length, total })}</span>
          {pages < VIEWERS_MAX_PAGES ? (
            // A plain link to this page with the next page of people: it needs no script, and the
            // browser lands on the first person it brought.
            <a href={moreHref} className={styles.moreLink} aria-label={t('moreLabel')}>
              {t('more')}
            </a>
          ) : null}
        </p>
      ) : null}
    </section>
  );
}
