'use client';

import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useRef, useState, useTransition } from 'react';
import {
  blockViewerFromSheetAction,
  listAnswersAction,
  reportAnswerAction,
} from '@/app/[locale]/swipe/flash/[id]/actions';
import { Button } from '@/components/ui/Button';
import { ChoiceRow } from '@/components/ui/ChoiceRow';
import { Icon } from '@/components/ui/Icon';
import {
  appendPage,
  choiceLabel,
  emptyAnswers,
  addsNobody,
  hasMorePages,
  mergePages,
  nextPage,
  pagesHeld,
  restartBlock,
  readFailed,
  removePerson,
  type AnswerBlock,
  type ApiBlock,
  type AnswersState,
} from '@/lib/flash-answers';
import { refreshDelay } from '@/lib/flash-viewers';
import { REFRESH_EVERY_MS } from '@/lib/swipe-flash';
import { ReportForm, type ReportReason } from './ReportForm';
import styles from './Answers.module.css';

/** The reasons a question's text can be reported for. */
const REASONS: readonly ReportReason[] = ['MINOR', 'HARASSMENT', 'ILLEGAL', 'SPAM', 'OTHER'];

type Step = { key: string; kind: 'menu' | 'block' | 'report' };

type AnswersSectionProps = {
  locale: string;
  flashId: string;
  /** The tab is hidden: nothing is read again until it shows. */
  hidden: boolean;
  /** A person was blocked from here: the people's list above reads again. */
  onBlocked: () => void;
  /** What the live region says (a person blocked, a report sent). */
  announce: (text: string) => void;
};

/**
 * The Answers of the activity sheet of one's own live Flash: the tally of each poll, question and
 * slider and the people by name with what they answered. Read when the sheet opens and again every
 * 15 seconds while it shows (page 1 only); a Flash with none of them has no section at all.
 */
export function AnswersSection({
  locale,
  flashId,
  hidden,
  onBlocked,
  announce,
}: AnswersSectionProps) {
  const t = useTranslations('Swipe.flash.answers');
  const tw = useTranslations('Swipe.flash.viewers');
  const [state, setState] = useState<AnswersState>(emptyAnswers);
  const [step, setStep] = useState<Step | null>(null);
  const [busy, setBusy] = useState(false);
  const [alsoBlock, setAlsoBlock] = useState(false);
  // What went wrong with one row's step (a block, a report), shown by that row, beside its form.
  const [rowError, setRowError] = useState<{ key: string; message: string } | null>(null);
  // The rows whose answer was reported from here: they say so.
  const [reported, setReported] = useState<ReadonlySet<string>>(new Set());
  // The control a row's step replaces hands its focus to the one that replaces it (never to the page).
  const wanted = useRef<string[] | null>(null);
  const top = useRef<HTMLElement>(null);
  const [, startTransition] = useTransition();
  const current = useRef(flashId);
  useEffect(() => {
    current.current = flashId;
  });

  // How many pages the author has open: a refresh reads them all again.
  const pages = useRef(1);
  const openPages = pagesHeld(state);
  useEffect(() => {
    pages.current = openPages;
  });
  useEffect(() => {
    const keys = wanted.current;
    if (!keys) return;
    // Never pull the focus from somebody who is writing (a report's details, say).
    const at = document.activeElement;
    if (
      at instanceof HTMLTextAreaElement ||
      (at instanceof HTMLInputElement && at.type === 'text')
    ) {
      wanted.current = null;
      return;
    }
    for (const key of keys) {
      const target = top.current?.querySelector<HTMLElement>(`[data-focus="${key}"]`);
      if (target) {
        wanted.current = null;
        target.focus();
        return;
      }
    }
  });
  const moveFocusTo = (...keys: string[]) => {
    wanted.current = keys;
  };

  // Each read of the list is numbered: only the latest counts, so a refresh begun before a block
  // or a "See more" never puts back what they changed.
  const reads = useRef(0);
  const readFirst = useCallback(async (): Promise<boolean> => {
    const mine = ++reads.current;
    const upTo = pages.current;
    const read: ApiBlock[][] = [];
    let ok = true;
    for (let at = 1; ok && at <= upTo; at += 1) {
      // A rejected call (offline, a page from before a deploy) is a failed read like any other.
      const result = await listAnswersAction(flashId, at).catch(() => null);
      if (result?.ok) read.push(result.stickers);
      else ok = false;
    }
    if (current.current !== flashId || reads.current !== mine) return true;
    setState((now) => (ok ? mergePages(read) : readFailed(now)));
    return ok;
  }, [flashId]);

  // The sheet opening is the first read; then the pages held again every 15 seconds per page while
  // the tab shows (so never many reads a minute), waiting longer after each failure.
  useEffect(() => {
    void readFirst();
  }, [readFirst]);
  useEffect(() => {
    if (hidden) return undefined;
    const run: { failures: number; timer?: ReturnType<typeof setTimeout>; stopped: boolean } = {
      failures: 0,
      stopped: false,
    };
    const every = () => REFRESH_EVERY_MS * Math.max(1, pages.current);
    const tick = async () => {
      const ok = await readFirst();
      if (run.stopped) return;
      run.failures = ok ? 0 : run.failures + 1;
      run.timer = setTimeout(tick, refreshDelay(every(), run.failures));
    };
    run.timer = setTimeout(tick, every());
    return () => {
      run.stopped = true;
      if (run.timer) clearTimeout(run.timer);
    };
  }, [hidden, readFirst, openPages]);

  async function more(block: AnswerBlock) {
    const page = nextPage(block);
    const result = await listAnswersAction(flashId, page).catch(() => null);
    if (current.current !== flashId) return;
    reads.current += 1;
    if (result?.ok && addsNobody(block, result.stickers) && hasMorePages(block)) {
      // The page held nobody new while people are missing: the order shifted under the reading.
      // Read that block's first page alone and start again from it, instead of asking for the same
      // page for ever (nor reading again every page held).
      const first = await listAnswersAction(flashId, 1).catch(() => null);
      if (current.current !== flashId) return;
      setState((now) =>
        first?.ok ? restartBlock(now, block.id, first.stickers) : readFailed(now),
      );
      return;
    }
    setState((now) => (result?.ok ? appendPage(now, block.id, result.stickers) : readFailed(now)));
    moveFocusTo(`${block.id}:more`, `${block.id}:prompt`);
  }

  /** A person is gone from the list: their rows leave, the count is read again, the focus goes up. */
  function gone(ref: string) {
    setState((now) => removePerson(now, ref));
    onBlocked();
    void readFirst();
    moveFocusTo('title');
  }

  function block(key: string, ref: string, nickname: string) {
    if (busy) return;
    setBusy(true);
    setRowError(null);
    startTransition(async () => {
      const result = await blockViewerFromSheetAction(locale as never, flashId, ref).catch(
        () => null,
      );
      setBusy(false);
      if (result?.ok) {
        setStep(null);
        announce(tw('blocked', { name: nickname }));
        gone(ref);
      } else setRowError({ key, message: result?.message ?? tw('blockError') });
    });
  }

  async function report(key: string, ref: string, reason: string, details: string) {
    setRowError(null);
    const result = await reportAnswerAction(flashId, ref, {
      reason,
      details,
      block: alsoBlock,
    }).catch(() => null);
    if (result?.ok) {
      setStep(null);
      announce(t('reported'));
      if (alsoBlock) {
        setAlsoBlock(false);
        gone(ref);
      } else {
        setAlsoBlock(false);
        setReported((now) => new Set(now).add(key));
        moveFocusTo(`${key}:more`);
      }
      return;
    }
    setRowError({
      key,
      message:
        result && !result.ok && result.why === 'tooMany' ? t('reportTooMany') : t('reportError'),
    });
  }

  // Nothing at all for a Flash with no poll, question or slider (and nothing while the first read is out).
  if (!state.loaded) return null;
  if (state.failed) {
    return (
      <section ref={top} className={styles.section} aria-labelledby="flash-answers-title">
        <h3 id="flash-answers-title" className={styles.title} tabIndex={-1} data-focus="title">
          {t('title')}
        </h3>
        <p className={styles.error} role="alert">
          {t('loadError')}
        </p>
      </section>
    );
  }
  if (state.blocks.length === 0) return null;

  return (
    <section ref={top} className={styles.section} aria-labelledby="flash-answers-title">
      <h3 id="flash-answers-title" className={styles.title} tabIndex={-1} data-focus="title">
        {t('title')}
      </h3>
      {state.refreshFailed ? <output className={styles.note}>{t('loadError')}</output> : null}
      {state.blocks.map((one) => (
        <fieldset key={one.id} className={styles.block}>
          <legend className="visually-hidden">{one.prompt}</legend>
          <p className={styles.prompt} tabIndex={-1} data-focus={`${one.id}:prompt`}>
            {one.type === 'SLIDER' && one.emoji ? (
              <span aria-hidden="true">{one.emoji} </span>
            ) : null}
            {one.prompt}
          </p>
          <p className={styles.tally}>{tallyText(one, t)}</p>
          {one.items.length === 0 ? <p className={styles.note}>{t('empty')}</p> : null}
          <ul className={styles.people}>
            {one.items.map((item) => {
              const key = `${one.id}:${item.ref}`;
              const said =
                one.type === 'QUESTION'
                  ? (item.text ?? '')
                  : one.type === 'SLIDER'
                    ? t('value', { value: item.choice ?? 0 })
                    : choiceLabel(one, item.choice);
              return (
                <li key={key} className={styles.person}>
                  <div className={styles.who}>
                    <span className={styles.name}>@{item.nickname}</span>
                    <span className={styles.said}>{said}</span>
                    {reported.has(key) ? (
                      <span className={styles.note}>{t('reported')}</span>
                    ) : null}
                  </div>
                  {step?.key === key ? null : (
                    <Button
                      variant="ghost"
                      iconOnly
                      onDark
                      aria-label={t('rowMore', { name: item.nickname })}
                      aria-expanded="false"
                      data-focus={`${key}:more`}
                      onClick={() => {
                        setRowError(null);
                        setStep({ key, kind: 'menu' });
                        moveFocusTo(`${key}:block`);
                      }}
                    >
                      <Icon name="more" size="lg" />
                    </Button>
                  )}
                  {step?.key === key && step.kind === 'menu' ? (
                    <div className={styles.actions}>
                      <Button
                        variant="secondary"
                        size="sm"
                        onDark
                        aria-label={tw('blockLabel', { name: item.nickname })}
                        data-focus={`${key}:block`}
                        onClick={() => {
                          setStep({ key, kind: 'block' });
                          moveFocusTo(`${key}:yes`);
                        }}
                      >
                        {tw('block')}
                      </Button>
                      {one.type === 'QUESTION' && !reported.has(key) ? (
                        <Button
                          variant="secondary"
                          size="sm"
                          onDark
                          aria-label={t('reportLabel', { name: item.nickname })}
                          onClick={() => {
                            setAlsoBlock(false);
                            setStep({ key, kind: 'report' });
                            moveFocusTo(`${key}:alsoBlock`);
                          }}
                        >
                          {t('report')}
                        </Button>
                      ) : null}
                      <Button
                        variant="secondary"
                        size="sm"
                        onDark
                        onClick={() => {
                          setStep(null);
                          moveFocusTo(`${key}:more`);
                        }}
                      >
                        {tw('cancel')}
                      </Button>
                    </div>
                  ) : null}
                  {step?.key === key && step.kind === 'block' ? (
                    <div className={styles.step}>
                      <p className={styles.note}>{tw('blockQuestion', { name: item.nickname })}</p>
                      <div className={styles.actions}>
                        <Button
                          variant="danger"
                          disabled={busy}
                          data-focus={`${key}:yes`}
                          onClick={() => block(key, item.ref, item.nickname)}
                        >
                          {busy ? tw('blocking') : tw('blockYes')}
                        </Button>
                        <Button
                          variant="secondary"
                          size="sm"
                          onDark
                          disabled={busy}
                          onClick={() => {
                            setStep(null);
                            moveFocusTo(`${key}:more`);
                          }}
                        >
                          {tw('cancel')}
                        </Button>
                      </div>
                      {rowError?.key === key ? (
                        <p className={styles.error} role="alert">
                          {rowError.message}
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                  {step?.key === key && step.kind === 'report' ? (
                    <div className={`${styles.step} ${styles.light}`}>
                      <ChoiceRow
                        kind="checkbox"
                        name="alsoBlock"
                        data-focus={`${key}:alsoBlock`}
                        checked={alsoBlock}
                        onChange={(event) => setAlsoBlock(event.target.checked)}
                        label={t('alsoBlock', { name: item.nickname })}
                      />
                      <ReportForm
                        reasons={REASONS}
                        onSend={(reason, details) => report(key, item.ref, reason, details)}
                        onCancel={() => {
                          setStep(null);
                          moveFocusTo(`${key}:more`);
                        }}
                      />
                      {rowError?.key === key ? (
                        <p className={styles.stepError} role="alert">
                          {rowError.message}
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
          {hasMorePages(one) ? (
            <div>
              <Button
                variant="secondary"
                size="sm"
                onDark
                aria-label={t('moreLabel', { prompt: one.prompt })}
                data-focus={`${one.id}:more`}
                onClick={() => void more(one)}
              >
                {t('more')}
              </Button>
            </div>
          ) : null}
        </fieldset>
      ))}
    </section>
  );
}

/** The tally the API gave, in words: a poll's options with their counts, a slider's average, a count. */
function tallyText(block: AnswerBlock, t: ReturnType<typeof useTranslations>): string {
  const tally = block.tally;
  if ('options' in tally && block.options) {
    return block.options
      .map((option, at) => t('optionCount', { option, count: tally.options[at] ?? 0 }))
      .join(' · ');
  }
  if ('options' in tally) {
    return t('count', { count: tally.options[0] + tally.options[1] });
  }
  if ('average' in tally) return t('average', { average: tally.average, count: tally.count });
  return t('count', { count: tally.count });
}
