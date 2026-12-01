'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { blockViewerAction, deleteFlashAction } from '@/app/[locale]/swipe/create/actions';
import type { FlashViewer, MyFlash } from '@/lib/api/swipe-social';
import { CONTACT_EMAIL } from '@/lib/brand';
import { formatDateTime } from '@/lib/format';
import type { SiteLocale } from '@/i18n/routing';
import { canDelete } from '@/lib/swipe-flash';
import { FlashConfirm } from './FlashConfirm';
import { FlashRefresh } from './FlashRefresh';
import styles from './Flash.module.css';

/** One of my Flashes as the page hands it over: live is judged by the server, at the moment it read. */
export type FlashRow = MyFlash & {
  live: boolean;
  /** The list of a live one, or null when it could not be read. */
  viewers: { items: FlashViewer[]; total: number } | null;
};

type MyFlashesProps = { locale: SiteLocale; flashes: FlashRow[]; endsAt: number | null };

/**
 * My Flashes (architecture 6.2.1.13): each one with its state and, while it is live, who has
 * opened it by name with their reaction and a Block button. Ending one asks first. The page asks the
 * server again every 15 seconds while a Flash is live and the page is visible, and not at all
 * after the end: an ended Flash shows no list and no number.
 */
export function MyFlashes({ locale, flashes, endsAt }: MyFlashesProps) {
  const [announcement, setAnnouncement] = useState('');
  return (
    <>
      <FlashRefresh active={flashes.some((flash) => flash.live)} endsAt={endsAt} />
      <ul className={styles.list}>
        {flashes.map((flash) => (
          <li key={flash.id}>
            <FlashItem locale={locale} flash={flash} announce={setAnnouncement} />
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
  announce,
}: {
  locale: SiteLocale;
  flash: FlashRow;
  announce: (text: string) => void;
}) {
  const t = useTranslations('Swipe.flash.mine');
  const status = flash.live ? 'LIVE' : flash.status === 'LIVE' ? 'EXPIRED' : flash.status;
  const heading = useRef<HTMLHeadingElement>(null);
  const ending = useRef(false);
  const endable = canDelete(status);

  // Ending a Flash takes its button away: the focus goes to its heading and the outcome is said.
  useEffect(() => {
    if (!ending.current || endable) return;
    ending.current = false;
    heading.current?.focus();
    announce(t('deleted'));
  }, [endable, announce, t]);

  return (
    <article className={styles.item} aria-labelledby={`flash-${flash.id}`}>
      <h3 id={`flash-${flash.id}`} ref={heading} tabIndex={-1} className={styles.itemTitle}>
        {t('item', { ref: flash.ref })}
        <span className={`${styles.status} ${styles[`status${status}`]}`}>
          {t(`status.${status}`)}
        </span>
      </h3>
      <dl className={styles.facts2}>
        <div>
          <dt>{t('audienceLabel')}</dt>
          <dd>{t(`audience.${flash.audience}`)}</dd>
        </div>
        <div>
          <dt>{t('modeLabel')}</dt>
          <dd>{t(`mode.${flash.viewMode}`)}</dd>
        </div>
        {flash.live ? (
          <div>
            <dt>{t('endsLabel')}</dt>
            <dd>
              <time dateTime={flash.expiresAt}>{formatDateTime(flash.expiresAt, locale)}</time>
            </dd>
          </div>
        ) : null}
      </dl>
      <p className={styles.state}>{t(`stateText.${status}`, { email: CONTACT_EMAIL })}</p>
      {flash.live ? <Viewers locale={locale} flash={flash} announce={announce} /> : null}
      {endable ? (
        <FlashConfirm
          trigger={t('delete')}
          triggerLabel={t('deleteLabel', { ref: flash.ref })}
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

/** Who has opened a live Flash, by the name they opened it with, and what they reacted. */
function Viewers({
  locale,
  flash,
  announce,
}: {
  locale: SiteLocale;
  flash: FlashRow;
  announce: (text: string) => void;
}) {
  const t = useTranslations('Swipe.flash.viewers');
  const heading = useRef<HTMLHeadingElement>(null);
  const items = flash.viewers?.items ?? [];
  // The person being blocked, until the list no longer has them.
  const [blocking, setBlocking] = useState<string | null>(null);
  const count = useRef(items.length);

  useEffect(() => {
    const was = count.current;
    count.current = items.length;
    if (blocking === null || items.length >= was) return;
    // The row went with the block: the focus has nowhere to be, so it goes to the heading.
    setBlocking(null);
    heading.current?.focus();
    announce(t('blocked', { name: blocking }));
  }, [items.length, blocking, announce, t]);

  return (
    <section aria-labelledby={`viewers-${flash.id}`} className={styles.viewers}>
      <h4 id={`viewers-${flash.id}`} ref={heading} tabIndex={-1} className={styles.viewersTitle}>
        {t('title')}
      </h4>
      <p className={styles.hint}>{t('lead')}</p>
      {flash.viewers === null ? (
        <p className={styles.hint}>{t('loadError')}</p>
      ) : items.length === 0 ? (
        <p className={styles.hint}>{t('empty')}</p>
      ) : (
        <>
          <p className={styles.count}>
            {t('count', { count: flash.views ?? flash.viewers.total })}
          </p>
          <ul className={styles.people}>
            {items.map((viewer) => (
              <li key={viewer.ref} className={styles.person}>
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
                  onSubmit={() => setBlocking(viewer.nickname)}
                  onError={() => setBlocking(null)}
                />
              </li>
            ))}
          </ul>
        </>
      )}
      {flash.viewers && flash.viewers.total > items.length ? (
        <p className={styles.hint}>
          {t('more', { shown: items.length, total: flash.viewers.total })}
        </p>
      ) : null}
    </section>
  );
}
