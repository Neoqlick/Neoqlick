'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState, useTransition } from 'react';
import {
  addToHighlightAction,
  createHighlightAction,
  listMyHighlightsAction,
  type CoverCrop,
} from '@/app/[locale]/swipe/highlight/actions';
import type { AppLocale } from '@/i18n/routing';
import {
  HIGHLIGHT_TITLE_MAX,
  titleOf,
  type HighlightRefusal,
  type MyHighlight,
} from '@/lib/swipe-highlights';
import { HighlightCover } from './HighlightCover';
import { HighlightCoverStep } from './HighlightCoverStep';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import styles from './Highlights.module.css';

type HighlightPickerProps = {
  locale: AppLocale;
  /** The Flashes to put in a Destacado: one in the viewer, the chosen ones on the Archive screen. */
  flashIds: string[];
  /** The picture of one of those Flashes (the cover is cut from it). */
  fileHref: (flashId: string) => string;
  coverHref: (highlightId: string) => string;
  /** The id of the heading, for the dialog's `aria-labelledby`. */
  headingId: string;
  onClose: () => void;
  /** The result toast: "Added to X." or "Created X.". */
  onDone: (message: string, created: { id: string; title: string } | null) => void;
  /** 409 `ARCHIVE_TERMS`: the new rules are not accepted yet. */
  onTermsNeeded: () => void;
};

type Step = 'list' | 'title' | 'cover';

/**
 * The picker of Destacados: the author's Destacados as circles to add the Flash
 * (or the chosen Flashes) to, and "+ New": its name, then the cover (one of the Flashes, cut to a
 * square with the existing cropper, or the whole picture). The result is told by `onDone`.
 */
export function HighlightPicker({
  locale,
  flashIds,
  fileHref,
  coverHref,
  headingId,
  onClose,
  onDone,
  onTermsNeeded,
}: HighlightPickerProps) {
  const t = useTranslations('Swipe.highlights');
  const [step, setStep] = useState<Step>('list');
  const [mine, setMine] = useState<MyHighlight[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [reload, setReload] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [title, setTitle] = useState(() => t('defaultTitle'));
  const headingRef = useRef<HTMLHeadingElement>(null);

  // The author's Destacados: read once the picker opens (and again on a retry).
  useEffect(() => {
    let current = true;
    void listMyHighlightsAction(locale).then((result) => {
      if (!current) return;
      if (result.ok) setMine(result.items);
      else setLoadFailed(true);
    });
    return () => {
      current = false;
    };
  }, [locale, reload]);

  // Each step takes the focus on its heading (keyboards and screen readers start there).
  useEffect(() => {
    headingRef.current?.focus();
  }, [step]);

  function refused(refusal: HighlightRefusal, message: string) {
    if (refusal === 'terms') onTermsNeeded();
    else setError(message);
  }

  function addTo(highlight: MyHighlight) {
    if (pending) return;
    setError(null);
    startTransition(async () => {
      const result = await addToHighlightAction(locale, highlight.id, flashIds);
      if (result.ok) onDone(t('added', { title: highlight.title }), null);
      else refused(result.refusal, result.message);
    });
  }

  function create(coverFlashId: string, crop: CoverCrop | undefined) {
    if (pending) return;
    setError(null);
    startTransition(async () => {
      const result = await createHighlightAction(locale, {
        title: titleOf(title),
        flashIds,
        coverFlashId,
        crop,
      });
      if (result.ok) {
        onDone(t('created', { title: result.title }), { id: result.id, title: result.title });
      } else if (result.partial) {
        // It exists with the first Flashes: the rest is added to it, never to a second one.
        onDone(t('createdPartly', { title: result.partial.title }), result.partial);
      } else {
        refused(result.refusal, result.message);
      }
    });
  }

  const heading = (text: string) => (
    <h2 id={headingId} ref={headingRef} tabIndex={-1} className={styles.pickerTitle}>
      {text}
    </h2>
  );

  return (
    <div className={styles.picker}>
      {step === 'list' ? (
        <>
          {heading(t('pickerTitle'))}
          <p className={styles.pickerLead}>{t('pickerLead', { count: flashIds.length })}</p>
          {mine === null && !loadFailed ? <output>{t('loading')}</output> : null}
          {loadFailed ? (
            <div role="alert" className={styles.pickerError}>
              <p>{t('errors.load')}</p>
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  setLoadFailed(false);
                  setReload((n) => n + 1);
                }}
              >
                {t('retry')}
              </Button>
            </div>
          ) : null}
          {mine ? (
            <ul className={styles.pickerList}>
              {mine.map((highlight) => (
                <li key={highlight.id}>
                  <button
                    type="button"
                    className={styles.circleButton}
                    disabled={pending}
                    aria-label={t('addTo', { title: highlight.title })}
                    onClick={() => addTo(highlight)}
                  >
                    <HighlightCover src={coverHref(highlight.id)} title={highlight.title} />
                    <span className={styles.circleTitle} aria-hidden="true">
                      {highlight.title}
                    </span>
                  </button>
                </li>
              ))}
              <li>
                <button
                  type="button"
                  className={styles.circleButton}
                  disabled={pending}
                  aria-label={t('newLabel')}
                  onClick={() => {
                    setError(null);
                    setStep('title');
                  }}
                >
                  <span className={styles.newCircle} aria-hidden="true">
                    +
                  </span>
                  <span className={styles.circleTitle} aria-hidden="true">
                    {t('new')}
                  </span>
                </button>
              </li>
            </ul>
          ) : null}
          {mine && mine.length === 0 ? (
            <EmptyState compact headingLevel={3} title={t('noneTitle')} body={t('none')} />
          ) : null}
          {error ? (
            <p role="alert" className={styles.pickerError}>
              {error}
            </p>
          ) : null}
          <div className={styles.pickerActions}>
            <Button type="button" variant="ghost" onClick={onClose}>
              {t('cancel')}
            </Button>
          </div>
        </>
      ) : null}

      {step === 'title' ? (
        <form
          className={styles.pickerForm}
          onSubmit={(event) => {
            event.preventDefault();
            setError(null);
            setStep('cover');
          }}
        >
          {heading(t('newTitle'))}
          <label className={styles.pickerLabel} htmlFor={`${headingId}-name`}>
            {t('titleLabel')}
          </label>
          <input
            id={`${headingId}-name`}
            type="text"
            className={styles.pickerInput}
            value={title}
            maxLength={HIGHLIGHT_TITLE_MAX}
            autoComplete="off"
            aria-describedby={`${headingId}-hint`}
            onChange={(event) => setTitle(event.target.value)}
          />
          <p id={`${headingId}-hint`} className={styles.pickerLead}>
            {t('titleHint', { max: HIGHLIGHT_TITLE_MAX })}
          </p>
          <div className={styles.pickerActions}>
            <Button type="submit">{t('next')}</Button>
            <Button type="button" variant="ghost" onClick={() => setStep('list')}>
              {t('back')}
            </Button>
          </div>
        </form>
      ) : null}

      {step === 'cover' ? (
        <>
          {heading(t('coverTitle'))}
          <HighlightCoverStep
            flashIds={flashIds}
            fileHref={fileHref}
            groupId={headingId}
            busy={pending}
            error={error}
            submitLabel={t('create')}
            onSubmit={create}
            onBack={() => setStep('title')}
          />
        </>
      ) : null}
    </div>
  );
}
