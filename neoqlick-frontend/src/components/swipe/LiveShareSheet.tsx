'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import {
  shareLiveAction,
  shareTargetsAction,
  type ShareTarget,
} from '@/app/[locale]/swipe/live/actions';
import { Button } from '@/components/ui/Button';
import { PhotoAvatar } from './PhotoAvatar';
import room from './LiveRoom.module.css';
import styles from './LiveShareSheet.module.css';

/** The matches on screen at a time. */
export const SHARE_PAGE = 30;

type RowState = 'sending' | 'sent' | 'error';

/**
 * What goes inside the share sheet of a Live: the person's matches, each with "Send", which turns
 * into "Sent" and stays so while the sheet is open (a failed one says so on its row and can be tried
 * again). The matches come once and are shown 30 at a time. A tap is never sent twice: a match that
 * is being sent or was sent takes no more.
 */
export function LiveShareSheet({
  locale,
  liveId,
  blur,
}: {
  locale: string;
  liveId: string;
  blur: boolean;
}) {
  const t = useTranslations('Swipe.live.share');
  const tc = useTranslations('Common');
  const [targets, setTargets] = useState<ShareTarget[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [shown, setShown] = useState(SHARE_PAGE);
  const [rows, setRows] = useState<Record<string, RowState>>({});
  const taken = useRef(new Set<string>());

  useEffect(() => {
    let current = true;
    shareTargetsAction().then(
      (result) => {
        if (!current) return;
        if (result.ok) setTargets(result.items);
        else setFailed(true);
      },
      () => current && setFailed(true),
    );
    return () => {
      current = false;
    };
  }, []);

  function send(target: ShareTarget) {
    if (taken.current.has(target.id)) return;
    taken.current.add(target.id);
    setRows((current) => ({ ...current, [target.id]: 'sending' }));
    const done = (state: RowState) => {
      if (state === 'error') taken.current.delete(target.id);
      setRows((current) => ({ ...current, [target.id]: state }));
    };
    shareLiveAction(target.id, liveId).then(
      (result) => done(result.ok ? 'sent' : 'error'),
      () => done('error'),
    );
  }

  if (failed) {
    return (
      <p className={room.error} role="alert">
        {t('loadError')}
      </p>
    );
  }
  if (targets === null) return <output className={room.sheetText}>{tc('loading')}</output>;
  if (targets.length === 0) return <p className={room.sheetText}>{t('empty')}</p>;

  return (
    <>
      <ul className={room.viewerList}>
        {targets.slice(0, shown).map((target) => {
          const state = rows[target.id];
          return (
            <li key={target.id} className={`${room.viewerRow} ${styles.row}`}>
              <span className={`${room.viewerName} ${styles.who}`}>
                <PhotoAvatar
                  locale={locale}
                  photoId={target.photoId}
                  blur={blur}
                  name={target.nickname}
                  size="2rem"
                />
                <span className={styles.name}>{target.nickname}</span>
              </span>
              <Button
                variant="secondary"
                size="sm"
                // Never `disabled`: the focus stays on the button that was pressed.
                aria-disabled={state === 'sending' || state === 'sent' || undefined}
                aria-label={
                  state === 'sent'
                    ? t('sentTo', { nickname: target.nickname })
                    : t('sendTo', { nickname: target.nickname })
                }
                onClick={() => send(target)}
              >
                {state === 'sent' ? t('sent') : t('send')}
              </Button>
              {state === 'error' ? (
                <p className={`${room.error} ${styles.problem}`} role="alert">
                  {t('sendError')}
                </p>
              ) : null}
            </li>
          );
        })}
      </ul>
      {targets.length > shown ? (
        <div className={room.sheetActions}>
          <Button variant="secondary" size="sm" onClick={() => setShown(shown + SHARE_PAGE)}>
            {t('showMore')}
          </Button>
        </div>
      ) : null}
    </>
  );
}
