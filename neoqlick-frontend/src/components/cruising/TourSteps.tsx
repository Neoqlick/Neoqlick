'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { ActionForm, type FormAction } from '@/components/app/ActionForm';
import { Button } from '@/components/ui/Button';
import { SubmitButton } from '@/components/ui/SubmitButton';
import styles from './CruisingTour.module.css';

/**
 * A phone too short for the sheet and a quarter of the map above it: the tour opens folded to its
 * header, and the chevron opens it.
 */
const SHORT_PHONE = '(max-width: 40rem) and (max-height: 44rem)';
const watchShortPhone = (notify: () => void) => {
  const query = window.matchMedia(SHORT_PHONE);
  query.addEventListener('change', notify);
  return () => query.removeEventListener('change', notify);
};
const isShortPhone = () => window.matchMedia(SHORT_PHONE).matches;
const notShortOnServer = () => false;

export type TourStepContent = {
  id: string;
  title: string;
  content: ReactNode;
};

/**
 * The onboarding tour's frame: a compact panel floating over the map (a bottom sheet
 * on phones) that leaves the map in view. One step at a time with Back and one primary action
 * (Next, or Done on the last); "Skip" in its header ends
 * it for good, and the chevron folds it down to its header. Each step's content is rendered on the
 * server.
 */
export function TourSteps({
  steps,
  finishAction,
  start = 0,
}: {
  steps: TourStepContent[];
  finishAction: FormAction;
  /** The step it opens on (a member who already has a name starts after the name step). */
  start?: number;
}) {
  const t = useTranslations('Cruising.tour');
  const [index, setIndex] = useState(start);
  const shortPhone = useSyncExternalStore(watchShortPhone, isShortPhone, notShortOnServer);
  // What the member chose with the chevron; until then, folded on a short phone, open elsewhere.
  const [chosen, setChosen] = useState<boolean | null>(null);
  const open = chosen ?? !shortPhone;
  const moved = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const step = steps[Math.min(index, steps.length - 1)];
  const last = index >= steps.length - 1;

  // After Back or Next, focus goes to the new step's title (not on the first render).
  useEffect(() => {
    if (moved.current) heading.current?.focus();
  }, [index]);

  if (!step) return null;
  const go = (to: number) => {
    moved.current = true;
    setIndex(Math.max(0, Math.min(steps.length - 1, to)));
  };

  return (
    <section
      className={open ? styles.tour : `${styles.tour} ${styles.tourFolded}`}
      aria-labelledby="cruising-tour-title"
    >
      <div className={styles.head}>
        <h2 id="cruising-tour-title" className={styles.title}>
          {t('title')}
        </h2>
        <p className={styles.progress} aria-live="polite">
          <span aria-hidden="true">
            {index + 1}/{steps.length}
          </span>
          <span className={styles.srOnly}>
            {t('progress', { step: index + 1, total: steps.length })}
          </span>
        </p>
        {last ? null : (
          <ActionForm action={finishAction} className={styles.skip}>
            <SubmitButton variant="ghost" size="sm" pendingLabel={t('saving')}>
              {t('skip')}
            </SubmitButton>
          </ActionForm>
        )}
        <button
          type="button"
          className={styles.fold}
          aria-expanded={open}
          aria-controls="cruising-tour-step"
          aria-label={t('toggle')}
          onClick={() => setChosen(!open)}
        >
          <svg
            viewBox="0 0 24 24"
            width="20"
            height="20"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d={open ? 'M6 9l6 6 6-6' : 'M6 15l6-6 6 6'} />
          </svg>
        </button>
      </div>
      <div id="cruising-tour-step" className={styles.step} hidden={!open}>
        <h3 ref={heading} tabIndex={-1} className={styles.stepTitle}>
          {step.title}
        </h3>
        <div className={styles.body}>{step.content}</div>
        <div className={styles.nav}>
          {index > 0 ? (
            <Button variant="ghost" size="sm" onClick={() => go(index - 1)}>
              {t('back')}
            </Button>
          ) : null}
          {last ? (
            <ActionForm action={finishAction}>
              <SubmitButton size="sm" pendingLabel={t('saving')}>
                {t('done')}
              </SubmitButton>
            </ActionForm>
          ) : (
            <Button size="sm" onClick={() => go(index + 1)}>
              {t('next')}
            </Button>
          )}
        </div>
      </div>
    </section>
  );
}
