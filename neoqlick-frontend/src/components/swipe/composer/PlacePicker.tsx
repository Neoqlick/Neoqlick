'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import look from '@/components/swipe/stickers/Sticker.module.css';
import {
  cleanPlaceText,
  knownKind,
  PLACE_LABEL_MAX,
  PLACE_QUERY_MAX,
  placeLabel,
  searchBody,
  SEARCH_PAUSE_MS,
  type PlaceItem,
  type Position,
} from '@/lib/swipe-places';
import styles from './Composer.module.css';
import place from './PlacePicker.module.css';
import type { PlacePosition } from './usePlacePosition';

export type PlaceLookups = {
  nearby: (position: Position) => Promise<PlacesAnswer>;
  search: (text: string, position: Position | null) => Promise<PlacesAnswer>;
};
/** What a lookup comes to; the same shape as the Server Action's answer. */
export type PlacesAnswer =
  { ok: true; items: PlaceItem[] } | { ok: false; why: 'unavailable' | 'gate' };

type PlacePickerProps = {
  position: PlacePosition;
  lookups: PlaceLookups;
  onPick: (item: PlaceItem) => void;
  onLabel: (text: string) => void;
  onClose: () => void;
};

type List =
  | { state: 'idle' }
  | { state: 'loading' }
  | { state: 'done'; items: PlaceItem[] }
  | { state: 'failed' };

/**
 * The sheet of the Location sticker: the places near the person (when the browser gave a position),
 * a search by name and, with what was typed, a plain label. One tap on a place, or on the label,
 * puts it on the photo. It is the only reader of the lookups; what it holds (the list, the text) is
 * dropped when it closes, and the position is the hook's and is rounded already.
 */
export function PlacePicker({ position, lookups, onPick, onLabel, onClose }: PlacePickerProps) {
  const t = useTranslations('FlashComposer');
  const tp = useTranslations('FlashComposer.place');
  const [text, setText] = useState('');
  // What each lookup came to, with the question it answered: a list for an older question is not shown.
  const [nearbyNow, setNearbyNow] = useState<{ at: string; list: List } | null>(null);
  const [foundNow, setFoundNow] = useState<{ at: string; list: List } | null>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const searchId = useId();
  const ready = position.phase === 'ready' ? position.position : null;
  const lat = ready?.lat;
  const lon = ready?.lon;
  const bias: Position | null = lat !== undefined && lon !== undefined ? { lat, lon } : null;

  useEffect(() => {
    // The focus goes to the sheet's title: a phone's keyboard stays shut until the person taps search.
    title.current?.focus({ preventScroll: true });
  }, []);

  // The places near the position, asked once it arrives.
  const nearbyAt = bias ? `${bias.lat},${bias.lon}` : null;
  useEffect(() => {
    if (lat === undefined || lon === undefined || nearbyAt === null) return undefined;
    const run = new AbortController();
    lookups.nearby({ lat, lon }).then(
      (answer) => {
        if (run.signal.aborted) return;
        setNearbyNow({
          at: nearbyAt,
          list: answer.ok ? { state: 'done', items: answer.items } : { state: 'failed' },
        });
      },
      () => {
        if (!run.signal.aborted) setNearbyNow({ at: nearbyAt, list: { state: 'failed' } });
      },
    );
    return () => run.abort();
  }, [lat, lon, nearbyAt, lookups]);

  // The search: after a pause, and only the newest answer counts.
  const asking = searchBody(text, bias)?.q ?? null;
  useEffect(() => {
    if (asking === null) return undefined;
    const run = new AbortController();
    const timer = setTimeout(() => {
      lookups.search(asking, lat !== undefined && lon !== undefined ? { lat, lon } : null).then(
        (answer) => {
          if (run.signal.aborted) return;
          setFoundNow({
            at: asking,
            list: answer.ok ? { state: 'done', items: answer.items } : { state: 'failed' },
          });
        },
        () => {
          if (!run.signal.aborted) setFoundNow({ at: asking, list: { state: 'failed' } });
        },
      );
    }, SEARCH_PAUSE_MS);
    return () => {
      run.abort();
      clearTimeout(timer);
    };
  }, [asking, lat, lon, lookups]);

  // Until the answer to the current question is in, the list is loading (or, with nothing asked, idle).
  const nearby: List =
    nearbyAt === null
      ? { state: 'idle' }
      : nearbyNow?.at === nearbyAt
        ? nearbyNow.list
        : { state: 'loading' };
  const found: List =
    asking !== null && foundNow?.at === asking ? foundNow.list : { state: 'loading' };

  const label = placeLabel(text);
  const searching = asking !== null;
  const shown = searching ? found : nearby;
  const kindName = (kind: string | null) => {
    const known = knownKind(kind);
    return known ? tp(`kinds.${known}`) : null;
  };

  return (
    <section className={styles.tray} aria-labelledby={`${searchId}-title`}>
      <div className={styles.trayHeader}>
        <h2 id={`${searchId}-title`} ref={title} tabIndex={-1} className={styles.trayTitle}>
          {tp('title')}
        </h2>
        <Button variant="secondary" size="sm" onDark onClick={onClose}>
          {t('stickers.close')}
        </Button>
      </div>
      <div>
        <label htmlFor={searchId} className="visually-hidden">
          {tp('search')}
        </label>
        <input
          id={searchId}
          type="search"
          className={look.search}
          value={text}
          maxLength={PLACE_QUERY_MAX}
          placeholder={tp('search')}
          autoComplete="off"
          enterKeyHint="search"
          onChange={(event) => setText(cleanPlaceText(event.target.value, PLACE_QUERY_MAX))}
        />
      </div>
      <output className={place.status}>
        {position.phase === 'asking' ? tp('looking') : null}
        {position.phase === 'off' ? tp('off') : null}
      </output>
      {shown.state === 'loading' ? (
        <output className="visually-hidden">{tp('looking')}</output>
      ) : null}
      {shown.state === 'failed' ? <p role="alert">{tp('unavailable')}</p> : null}
      {shown.state === 'done' && shown.items.length === 0 && (searching || ready) ? (
        <p>{tp('empty')}</p>
      ) : null}
      {shown.state === 'done' && shown.items.length > 0 ? (
        <>
          <h3 className={place.heading}>{searching ? tp('results') : tp('nearby')}</h3>
          <output className="visually-hidden">{tp('found', { count: shown.items.length })}</output>
          <ul className={place.list}>
            {shown.items.map((item) => {
              const kind = kindName(item.kind);
              const small = [kind, item.area].filter(Boolean).join(' · ');
              return (
                <li key={item.token}>
                  <button type="button" className={place.item} onClick={() => onPick(item)}>
                    <span className={place.name} dir="auto">
                      {item.name}
                    </span>
                    {small ? (
                      <span className={place.small} dir="auto">
                        {small}
                      </span>
                    ) : null}
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      ) : null}
      {label ? (
        <div>
          <Button variant="secondary" size="sm" onDark onClick={() => onLabel(label)}>
            {tp('useLabel', { text: Array.from(label).slice(0, PLACE_LABEL_MAX).join('') })}
          </Button>
        </div>
      ) : null}
      <p className={place.attribution}>
        {tp.rich('attribution', {
          link: (chunks) => (
            <a
              href="https://www.openstreetmap.org/copyright"
              target="_blank"
              rel="noopener noreferrer"
            >
              {chunks}
            </a>
          ),
        })}
      </p>
    </section>
  );
}
