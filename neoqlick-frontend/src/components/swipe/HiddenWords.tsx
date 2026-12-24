'use client';

import { useTranslations } from 'next-intl';
import { useActionState, useEffect, useId, useRef, useState, useTransition } from 'react';
import {
  addHiddenWordAction,
  moreHiddenWordsAction,
  removeHiddenWordAction,
  removeHiddenWordFormAction,
} from '@/app/[locale]/swipe/me/privacy/actions';
import { Button } from '@/components/ui/Button';
import fieldStyles from '@/components/ui/Field.module.css';
import { Icon } from '@/components/ui/Icon';
import { SubmitButton } from '@/components/ui/SubmitButton';
import type { AppLocale } from '@/i18n/routing';
import type { HiddenWord, HiddenWordsPage } from '@/lib/api/swipe';
import {
  appendWords,
  focusAfterRemoval,
  initialHiddenWordsState,
  prependWords,
  putBack,
} from '@/lib/swipe-hidden-words';
import styles from './HiddenWords.module.css';

/**
 * The member's hidden words, in the privacy page of Swipe's settings. The section saves by itself:
 * a word is added with the line and its button (or Enter) and removed with the cross of its chip,
 * each at once, with no Save. The words come 50 at a time; "Show more" asks for the next page by
 * the id of the last word seen, so words added or removed meanwhile never skip or repeat one. Both
 * the line and the crosses are forms of server actions, so they also work before the page is ready.
 * `initial` is null when the words could not be read: the section says so until a read works, and a
 * read that fails later never takes away what is on screen.
 */
export function HiddenWords({
  locale,
  initial,
}: {
  locale: AppLocale;
  initial: HiddenWordsPage | null;
}) {
  const t = useTranslations('Swipe.me.hiddenWords');
  const fieldId = useId();
  const errorId = `${fieldId}-error`;
  const [state, formAction, adding] = useActionState(addHiddenWordAction, initialHiddenWordsState);
  // What is typed. It empties as the word leaves, so the next one can be typed while it is saved.
  const [typed, setTyped] = useState(state.status === 'error' ? (state.value ?? '') : '');
  const [unread, setUnread] = useState(initial === null);
  const [items, setItems] = useState(initial?.items ?? []);
  const [cursor, setCursor] = useState(initial?.next ?? null);
  const [problem, setProblem] = useState<'remove' | 'more' | null>(null);
  // What the polite line says, kept as the event and its word so it reads in the page's language.
  const [heard, setHeard] = useState<{ kind: 'added' | 'removed'; word: string; n: number } | null>(
    null,
  );
  const [loadingMore, startMore] = useTransition();
  const field = useRef<HTMLInputElement>(null);
  const crosses = useRef(new Map<string, HTMLButtonElement>());
  const removing = useRef(new Set<string>());
  const fetching = useRef(false);
  const sending = useRef(false);
  // Where the focus goes once the list has changed: a chip's id, or null for the line.
  const focusTo = useRef<string | null | undefined>(undefined);

  const say = (kind: 'added' | 'removed', word: string) =>
    setHeard((last) => ({ kind, word, n: (last?.n ?? 0) + 1 }));

  if (unread && initial !== null) {
    setUnread(false);
    setItems(initial.items);
    setCursor(initial.next);
  }

  // An answer to the line that saved a word brings the word as the API keeps it (taken in while
  // rendering, not in an effect, so the list and the answer are never on screen apart).
  const [answered, setAnswered] = useState(0);
  if (state.stamp !== answered) {
    setAnswered(state.stamp);
    // A refused word comes back to the line, unless another one is being typed there.
    if (state.status === 'error' && typed === '') setTyped(state.value ?? '');
    if (state.status === 'success') {
      setItems((shown) => prependWords(shown, state.items ?? []));
      setProblem(null);
      setHeard((last) => ({ kind: 'added', word: state.added ?? '', n: (last?.n ?? 0) + 1 }));
    }
  }

  // After an answer the focus is in the line (the button that sent it is disabled meanwhile), unless
  // the person has gone on to something else.
  useEffect(() => {
    if (state.stamp === 0) return;
    sending.current = false;
    const active = document.activeElement;
    if (!active || active === document.body || field.current?.form?.contains(active)) {
      field.current?.focus();
    }
  }, [state]);

  useEffect(() => {
    const target = focusTo.current;
    if (target === undefined) return;
    focusTo.current = undefined;
    if (target === null) field.current?.focus();
    else crosses.current.get(target)?.focus();
  }, [items]);

  function remove(item: HiddenWord) {
    if (removing.current.has(item.id)) return;
    removing.current.add(item.id);
    const index = items.findIndex((other) => other.id === item.id);
    focusTo.current = focusAfterRemoval(items, item.id);
    setProblem(null);
    setItems((shown) => shown.filter((other) => other.id !== item.id));
    const failed = () => {
      removing.current.delete(item.id);
      focusTo.current = item.id;
      setItems((shown) => putBack(shown, item, index));
      setProblem('remove');
    };
    void removeHiddenWordAction(item.id, locale).then((ok) => {
      if (!ok) return failed();
      removing.current.delete(item.id);
      say('removed', item.word);
    }, failed);
  }

  function showMore() {
    if (cursor === null || fetching.current) return;
    fetching.current = true;
    setProblem(null);
    startMore(async () => {
      try {
        const page = await moreHiddenWordsAction(cursor);
        if (page === null) {
          setProblem('more');
          return;
        }
        const known = new Set(items.map((other) => other.id));
        focusTo.current = page.items.find((other) => !known.has(other.id))?.id;
        setItems((shown) => appendWords(shown, page.items));
        setCursor(page.next);
      } catch {
        setProblem('more');
      } finally {
        fetching.current = false;
      }
    });
  }

  const lineError = state.status === 'error' ? state.error : undefined;

  if (unread) return <p role="alert">{t('loadError')}</p>;

  return (
    <div className={styles.root}>
      <form
        action={formAction}
        className={styles.addForm}
        onSubmit={(event) => {
          // One at a time: a second tap or Enter while a word is being saved sends nothing.
          if (adding || sending.current) event.preventDefault();
          else {
            sending.current = true;
            // The form reads the line as it is now; the empty one is drawn after.
            setTyped('');
          }
        }}
      >
        <input type="hidden" name="locale" value={locale} />
        <div className={styles.addField}>
          <label htmlFor={fieldId} className="visually-hidden">
            {t('fieldLabel')}
          </label>
          <input
            ref={field}
            id={fieldId}
            name="word"
            type="text"
            maxLength={200}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            className={fieldStyles.control}
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
            aria-invalid={lineError ? true : undefined}
            aria-describedby={lineError ? errorId : undefined}
          />
        </div>
        <SubmitButton size="sm">{t('add')}</SubmitButton>
        {lineError ? (
          <p id={errorId} role="alert" className={`${fieldStyles.error} ${styles.lineError}`}>
            {lineError}
          </p>
        ) : null}
      </form>
      {items.length > 0 ? (
        <ul className={styles.chips}>
          {items.map((item) => (
            <li key={item.id} className={styles.chip}>
              <form
                action={removeHiddenWordFormAction}
                className={styles.chipForm}
                onSubmit={(event) => {
                  event.preventDefault();
                  remove(item);
                }}
              >
                <input type="hidden" name="locale" value={locale} />
                <input type="hidden" name="id" value={item.id} />
                <span className={styles.word}>{item.word}</span>
                <button
                  type="submit"
                  className={styles.cross}
                  aria-label={t('remove', { word: item.word })}
                  ref={(node) => {
                    if (node) crosses.current.set(item.id, node);
                    else crosses.current.delete(item.id);
                  }}
                >
                  <Icon name="close" size="sm" />
                </button>
              </form>
            </li>
          ))}
        </ul>
      ) : null}
      {problem ? (
        <p role="alert" className={fieldStyles.error}>
          {t(problem === 'remove' ? 'removeError' : 'moreError')}
        </p>
      ) : null}
      {cursor !== null ? (
        <Button
          variant="secondary"
          size="sm"
          className={styles.more}
          onClick={showMore}
          disabled={loadingMore}
        >
          {t('more')}
        </Button>
      ) : null}
      <p className={styles.note}>{t('note')}</p>
      <output aria-live="polite" className="visually-hidden">
        {heard ? t(heard.kind, { word: heard.word }) : ''}
        {heard && heard.n % 2 === 0 ? '\u00a0' : ''}
      </output>
    </div>
  );
}
