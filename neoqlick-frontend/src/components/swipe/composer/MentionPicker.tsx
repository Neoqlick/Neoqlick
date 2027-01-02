'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useId, useRef, useState, type Ref } from 'react';
import { Button } from '@/components/ui/Button';
import look from '@/components/swipe/stickers/Sticker.module.css';
import { mentionName } from '@/lib/flash-composer/stickers';
import styles from './Composer.module.css';

/** More people than this and a search box shows above them. */
export const SEARCH_ABOVE = 8;

type MentionPickerProps = {
  /** The people the author has a match with, by name (null: could not be read). */
  load: () => Promise<string[] | null>;
  /** Nicknames already mentioned in this Flash: they are not offered again. */
  taken: readonly string[];
  onPick: (nickname: string) => void;
  onClose: () => void;
};

type Loaded = { state: 'loading' } | { state: 'failed' } | { state: 'ready'; names: string[] };

/**
 * The people a Flash can mention: only those the author has matched with, read when the picker
 * opens and kept in this component alone. Only the person mentioned and the author ever see it.
 */
export function MentionPicker({ load, taken, onPick, onClose }: MentionPickerProps) {
  const t = useTranslations('FlashComposer');
  // What a read came to, and which attempt it was: a newer attempt is loading until it answers.
  const [result, setResult] = useState<{ attempt: number; names: string[] | null } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const loaded: Loaded =
    result?.attempt !== attempt
      ? { state: 'loading' }
      : result.names
        ? { state: 'ready', names: result.names }
        : { state: 'failed' };
  const [search, setSearch] = useState('');
  const first = useRef<HTMLElement>(null);
  const searchId = useId();

  useEffect(() => {
    let stale = false;
    load()
      .then((names) => {
        if (!stale) setResult({ attempt, names });
      })
      .catch(() => {
        if (!stale) setResult({ attempt, names: null });
      });
    return () => {
      stale = true;
    };
  }, [load, attempt]);

  const used = new Set(taken.map(mentionName));
  const names =
    loaded.state === 'ready' ? loaded.names.filter((name) => !used.has(mentionName(name))) : [];
  const query = search.trim().toLowerCase();
  const shown = query ? names.filter((name) => name.toLowerCase().includes(query)) : names;

  // The focus goes to the first thing that can be pressed once the list is in.
  useEffect(() => {
    if (loaded.state !== 'loading') first.current?.focus({ preventScroll: true });
  }, [loaded.state]);

  return (
    <section className={styles.tray} aria-label={t('mention.title')}>
      <div className={styles.trayHeader}>
        <h2 className={styles.trayTitle}>{t('mention.title')}</h2>
        <Button variant="secondary" size="sm" onDark onClick={onClose}>
          {t('stickers.close')}
        </Button>
      </div>
      <p className={look.hint}>{t('mention.onlyThem')}</p>
      {loaded.state === 'loading' ? <output>{t('mention.loading')}</output> : null}
      {loaded.state === 'failed' ? (
        <>
          <p role="alert">{t('mention.error')}</p>
          <Button
            ref={first as Ref<HTMLButtonElement>}
            variant="secondary"
            size="sm"
            onDark
            onClick={() => setAttempt(attempt + 1)}
          >
            {t('mention.retry')}
          </Button>
        </>
      ) : null}
      {loaded.state === 'ready' && loaded.names.length === 0 ? <p>{t('mention.empty')}</p> : null}
      {loaded.state === 'ready' && loaded.names.length > 0 && names.length === 0 ? (
        <p>{t('mention.allMentioned')}</p>
      ) : null}
      {loaded.state === 'ready' && names.length > SEARCH_ABOVE ? (
        <div>
          <label htmlFor={searchId} className="visually-hidden">
            {t('mention.search')}
          </label>
          <input
            id={searchId}
            ref={first as Ref<HTMLInputElement>}
            type="search"
            className={look.search}
            value={search}
            placeholder={t('mention.search')}
            autoComplete="off"
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>
      ) : null}
      {loaded.state === 'ready' && names.length > 0 ? (
        shown.length === 0 ? (
          <p>{t('mention.noResults')}</p>
        ) : (
          <ul className={look.people}>
            {shown.map((name, at) => (
              <li key={name}>
                <button
                  ref={
                    at === 0 && names.length <= SEARCH_ABOVE
                      ? (first as Ref<HTMLButtonElement>)
                      : undefined
                  }
                  type="button"
                  className={look.person}
                  onClick={() => onPick(name)}
                >
                  @{name}
                </button>
              </li>
            ))}
          </ul>
        )
      ) : null}
    </section>
  );
}
