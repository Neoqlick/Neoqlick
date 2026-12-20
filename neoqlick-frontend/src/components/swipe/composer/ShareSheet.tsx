'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useId, useRef } from 'react';
import { Button } from '@/components/ui/Button';
import { Link } from '@/i18n/navigation';
import {
  FLASH_AUDIENCES,
  FLASH_MODES,
  type FlashAudience,
  type FlashMode,
  type PublishRefusal,
} from '@/lib/swipe-flash';
import { ALT_TEXT_MAX } from '@/lib/flash-composer/limits';
import { codePoints } from '@/lib/flash-composer/upload';
import styles from './Composer.module.css';

/** Where the sheet is: ready, sending, waiting to know, or told something. */
export type SendState =
  | { phase: 'idle' }
  | { phase: 'sending'; fraction: number; sent: boolean }
  | { phase: 'checking' }
  | {
      phase: 'error';
      /** `Swipe.flash.errors.<key>`, or the composer's own words for a Flash that was not found. */
      key:
        | Exclude<PublishRefusal, 'accountIncomplete'>
        | 'sessionEnded'
        | 'uploadFailed'
        | 'notPublished';
      link: 'rules' | 'signIn' | null;
      /** When the Try again button comes back, or null (it is there). */
      waitSeconds: number | null;
      retry: boolean;
      field: 'alt' | null;
    };

type ShareSheetProps = {
  audience: FlashAudience;
  mode: FlashMode;
  alt: string;
  onAudience: (value: FlashAudience) => void;
  onMode: (value: FlashMode) => void;
  onAlt: (value: string) => void;
  state: SendState;
  onShare: () => void;
  onCancel: () => void;
  onBack: () => void;
};

/** The share sheet: who, how, the description, and Share, with the sentences the person must read. */
export function ShareSheet({
  audience,
  mode,
  alt,
  onAudience,
  onMode,
  onAlt,
  state,
  onShare,
  onCancel,
  onBack,
}: ShareSheetProps) {
  const t = useTranslations('FlashComposer');
  const tf = useTranslations('Swipe.flash.form');
  const te = useTranslations('Swipe.flash.errors');
  const tu = useTranslations('Swipe.upload');
  const id = useId();
  // Over the limit nothing is cut for the person: they are told, and Share waits.
  const altTooLong = codePoints(alt) > ALT_TEXT_MAX;
  const altField = useRef<HTMLTextAreaElement>(null);
  const busy = state.phase === 'sending' || state.phase === 'checking';
  const shownError = state.phase === 'error' ? state : null;

  // A refusal about the description puts the focus on it.
  useEffect(() => {
    if (shownError?.field === 'alt') altField.current?.focus();
  }, [shownError]);

  return (
    <section className={styles.sheet} aria-labelledby={`${id}-title`}>
      <div className={styles.sheetHeader}>
        <Button variant="secondary" size="sm" onDark onClick={onBack} disabled={busy}>
          {t('share.back')}
        </Button>
        <h2 id={`${id}-title`} className={styles.sheetTitle}>
          {t('share.title')}
        </h2>
      </div>

      <div className={styles.sheetBody}>
        <fieldset className={styles.choice} disabled={busy}>
          <legend>{tf('audience.legend')}</legend>
          {FLASH_AUDIENCES.map((value) => (
            <div key={value} className={styles.option}>
              <input
                id={`${id}-audience-${value}`}
                aria-describedby={`${id}-audience-${value}-hint`}
                type="radio"
                name={`${id}-audience`}
                checked={audience === value}
                onChange={() => onAudience(value)}
              />
              <label htmlFor={`${id}-audience-${value}`}>
                <strong>{tf(`audience.${value}.label`)}</strong>
                <span id={`${id}-audience-${value}-hint`} className={styles.hint}>
                  {tf(`audience.${value}.hint`)}
                </span>
              </label>
            </div>
          ))}
        </fieldset>

        <fieldset className={styles.choice} disabled={busy}>
          <legend>{tf('mode.legend')}</legend>
          {FLASH_MODES.map((value) => (
            <div key={value} className={styles.option}>
              <input
                id={`${id}-mode-${value}`}
                aria-describedby={`${id}-mode-${value}-hint`}
                type="radio"
                name={`${id}-mode`}
                checked={mode === value}
                onChange={() => onMode(value)}
              />
              <label htmlFor={`${id}-mode-${value}`}>
                <strong>{tf(`mode.${value}.label`)}</strong>
                <span id={`${id}-mode-${value}-hint`} className={styles.hint}>
                  {tf(`mode.${value}.hint`)}
                </span>
              </label>
            </div>
          ))}
        </fieldset>

        <div className={styles.field}>
          <label htmlFor={`${id}-alt`}>{t('share.altLabel')}</label>
          <textarea
            id={`${id}-alt`}
            ref={altField}
            className={styles.textarea}
            rows={3}
            value={alt}
            disabled={busy}
            aria-describedby={`${id}-alt-hint`}
            aria-invalid={shownError?.field === 'alt' || altTooLong ? true : undefined}
            onChange={(event) => onAlt(event.target.value)}
          />
          <p id={`${id}-alt-hint`} className={styles.hint}>
            {t('share.altHint', { max: ALT_TEXT_MAX })}{' '}
            <span aria-hidden="true" className={altTooLong ? styles.over : undefined}>
              {t('share.altCount', { count: codePoints(alt), max: ALT_TEXT_MAX })}
            </span>
          </p>
          {altTooLong ? (
            <output className={styles.fieldError}>
              {t('share.altTooLong', { max: ALT_TEXT_MAX })}
            </output>
          ) : null}
        </div>

        <section aria-labelledby={`${id}-facts`} className={styles.facts}>
          <h3 id={`${id}-facts`} className={styles.factsTitle}>
            {t('share.facts')}
          </h3>
          <ul>
            {(['ends', 'audience', 'unseen', 'capture', 'names'] as const).map((key) => (
              <li key={key}>{tf(`facts.${key}`)}</li>
            ))}
          </ul>
          <p>{tf('teamNote')}</p>
          <p>{tf('archiveNote')}</p>
          <p>
            {tu.rich('declaration', {
              link: (chunks) => (
                <Link href="/swipe/terms-of-use" target="_blank">
                  {chunks}
                </Link>
              ),
            })}
          </p>
        </section>
      </div>

      <div className={styles.sheetFooter}>
        {shownError ? (
          <div className={styles.error} role="alert">
            <p>
              {shownError.key === 'notPublished' ? t('share.notPublished') : te(shownError.key)}
              {shownError.link === 'rules' ? (
                <>
                  {' '}
                  <Link href="/swipe/deck" target="_blank">
                    {t('share.acceptRules')}
                  </Link>
                </>
              ) : null}
              {shownError.link === 'signIn' ? (
                <>
                  {' '}
                  <Link href="/login" target="_blank">
                    {t('share.signIn')}
                  </Link>
                </>
              ) : null}
            </p>
          </div>
        ) : null}

        {state.phase === 'sending' ? (
          <div className={styles.progress}>
            {state.sent ? (
              <output>{t('share.processing')}</output>
            ) : (
              <>
                <progress
                  max={100}
                  value={Math.round(state.fraction * 100)}
                  aria-label={t('share.uploading', { percent: Math.round(state.fraction * 100) })}
                />
                <p aria-hidden="true">
                  {t('share.uploading', { percent: Math.round(state.fraction * 100) })}
                </p>
              </>
            )}
            {!state.sent ? (
              <Button variant="secondary" size="sm" onDark onClick={onCancel}>
                {t('share.cancel')}
              </Button>
            ) : null}
          </div>
        ) : null}
        {state.phase === 'checking' ? <output>{t('share.checking')}</output> : null}
        <Button
          variant="publish"
          className={styles.publishButton}
          onClick={onShare}
          disabled={
            busy ||
            altTooLong ||
            (shownError !== null &&
              ((shownError.waitSeconds ?? 0) > 0 ||
                (!shownError.retry && shownError.field === null)))
          }
          aria-disabled={busy || undefined}
          aria-busy={busy || undefined}
        >
          {shownError?.retry
            ? shownError.waitSeconds
              ? t('share.retryIn', { seconds: shownError.waitSeconds })
              : t('share.retry')
            : t('share.submit')}
        </Button>
      </div>
    </section>
  );
}
