'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import type { ScheduleResult } from '@/app/[locale]/swipe/live/actions';
import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import type { LiveSchedule, SchedulePage } from '@/lib/api/swipe-social';
import {
  formatCardTime,
  formatStored,
  instantOfInput,
  localInputValue,
  timeProblem,
} from '@/lib/live-schedule';
import { LIVE_TITLE_MAX } from '@/lib/swipe-live';
import { LiveSheet } from './LiveRoomParts';
import room from './LiveRoom.module.css';

/** What the sheet needs of the API: the page gives it the server actions. */
export type ScheduleApi = {
  mine: (
    after?: string | null,
  ) => Promise<({ ok: true } & SchedulePage<LiveSchedule>) | { ok: false }>;
  create: (locale: string, input: { title?: string; startsAt: string }) => Promise<ScheduleResult>;
  update: (
    locale: string,
    id: string,
    input: { title: string; startsAt: string },
  ) => Promise<ScheduleResult>;
  remove: (id: string) => Promise<{ ok: boolean }>;
};

const byTime = (a: LiveSchedule, b: LiveSchedule) =>
  a.startsAt < b.startsAt ? -1 : a.startsAt > b.startsAt ? 1 : a.id < b.id ? -1 : 1;

/**
 * "Schedule a Live": the host's own upcoming Lives first, soonest first, each with one "…" that
 * opens "Change" and "Cancel"; then a title, a date and time, and one button. The time under the
 * picker is the one that will be stored, in the host's own zone, so an hour that does not exist or
 * that happens twice is seen before it is saved.
 */
export function LiveScheduleSheet({
  locale,
  api,
  onClose,
}: {
  locale: string;
  api: ScheduleApi;
  onClose: () => void;
}) {
  const t = useTranslations('Swipe.live');
  const [items, setItems] = useState<LiveSchedule[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [when, setWhen] = useState('');
  const [editing, setEditing] = useState<LiveSchedule | null>(null);
  const [optionsOf, setOptionsOf] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** The sheet is gone: nothing that was asked is drawn after it. */
  const gone = useRef(false);
  const genericRef = useRef(t('errors.generic'));
  useEffect(() => {
    genericRef.current = t('errors.generic');
  });

  useEffect(() => {
    gone.current = false;
    api
      .mine()
      .then((page) => {
        if (gone.current) return;
        if (page.ok) {
          setItems([...page.items].sort(byTime));
          setNext(page.next);
        } else setItems([]);
      })
      .catch(() => {
        if (!gone.current) setItems([]);
      });
    return () => {
      gone.current = true;
    };
  }, [api]);

  const instant = instantOfInput(when);
  const problem = when ? timeProblem(instant) : null;
  const ready = instant !== null && problem === null;

  async function more() {
    if (!next || busy) return;
    setBusy(true);
    try {
      const page = await api.mine(next);
      if (gone.current) return;
      if (page.ok) {
        setItems((now) => [...(now ?? []), ...page.items].sort(byTime));
        setNext(page.next);
      } else setError(genericRef.current);
    } catch {
      if (!gone.current) setError(genericRef.current);
    } finally {
      if (!gone.current) setBusy(false);
    }
  }

  function startEditing(item: LiveSchedule) {
    setEditing(item);
    setTitle(item.title);
    setWhen(localInputValue(new Date(item.startsAt)));
    setOptionsOf(null);
    setError(null);
  }

  function stopEditing() {
    setEditing(null);
    setTitle('');
    setWhen('');
    setError(null);
  }

  async function cancel(item: LiveSchedule) {
    setOptionsOf(null);
    setError(null);
    try {
      const result = await api.remove(item.id);
      if (gone.current) return;
      if (!result.ok) {
        setError(genericRef.current);
        return;
      }
      setItems((now) => (now ?? []).filter((one) => one.id !== item.id));
      if (editing?.id === item.id) stopEditing();
    } catch {
      if (!gone.current) setError(genericRef.current);
    }
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!ready || busy || !instant) return;
    setBusy(true);
    setError(null);
    const startsAt = instant.toISOString();
    try {
      const result = editing
        ? await api.update(locale, editing.id, { title: title.trim(), startsAt })
        : await api.create(locale, { ...(title.trim() ? { title: title.trim() } : {}), startsAt });
      if (gone.current) return;
      if (result.ok) {
        const saved = result.item;
        setItems((now) =>
          [...(now ?? []).filter((one) => one.id !== saved.id), saved].sort(byTime),
        );
        stopEditing();
      } else if (result.gone && editing) {
        // Already started or cancelled: it is not in the list any more.
        setItems((now) => (now ?? []).filter((one) => one.id !== editing.id));
        stopEditing();
        setError(result.message);
      } else setError(result.message);
    } catch {
      if (!gone.current) setError(genericRef.current);
    } finally {
      if (!gone.current) setBusy(false);
    }
  }

  /** Escape closes the options of a row before it closes the sheet. */
  const escape = () => {
    if (optionsOf === null) {
      onClose();
      return;
    }
    const from = optionsOf;
    setOptionsOf(null);
    document.getElementById(`schedule-options-${from}`)?.focus();
  };

  // The options go with their row.
  if (optionsOf !== null && !(items ?? []).some((one) => one.id === optionsOf)) {
    setOptionsOf(null);
  }

  return (
    <LiveSheet title={t('schedule.title')} onClose={onClose} onEscape={escape}>
      {items !== null && items.length > 0 ? (
        <ul className={room.viewerList}>
          {items.map((item) => {
            const time = formatCardTime(item.startsAt, locale);
            const open = optionsOf === item.id;
            return (
              <li key={item.id} className={room.viewerRow}>
                <span className={room.viewerName}>
                  {item.title ? `${item.title} · ` : ''}
                  <time dateTime={item.startsAt}>{time}</time>
                </span>
                <Button
                  id={`schedule-options-${item.id}`}
                  variant="secondary"
                  size="sm"
                  iconOnly
                  aria-expanded={open}
                  aria-controls={`schedule-options-list-${item.id}`}
                  aria-label={t('schedule.optionsNamed', { time })}
                  title={t('schedule.optionsNamed', { time })}
                  onClick={() => setOptionsOf(open ? null : item.id)}
                >
                  <Icon name="more" />
                </Button>
                {open ? (
                  <div
                    id={`schedule-options-list-${item.id}`}
                    className={`${room.sheetActions} ${room.options}`}
                  >
                    <Button
                      variant="secondary"
                      size="sm"
                      aria-label={t('schedule.changeNamed', { time })}
                      onClick={() => startEditing(item)}
                    >
                      {t('schedule.change')}
                    </Button>
                    <Button
                      variant="danger"
                      size="sm"
                      aria-label={t('schedule.cancelNamed', { time })}
                      onClick={() => void cancel(item)}
                    >
                      {t('schedule.cancel')}
                    </Button>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      {next ? (
        <div className={room.sheetActions}>
          <Button variant="secondary" size="sm" disabled={busy} onClick={() => void more()}>
            {t('share.showMore')}
          </Button>
        </div>
      ) : null}

      <form className={room.scheduleForm} onSubmit={submit}>
        <input
          className={room.input}
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          maxLength={LIVE_TITLE_MAX}
          placeholder={t('studio.titleOptional')}
          aria-label={t('studio.titleOptional')}
          enterKeyHint="next"
        />
        <label className={room.scheduleWhen}>
          <span className={room.hint}>{t('schedule.when')}</span>
          <input
            type="datetime-local"
            className={room.input}
            value={when}
            onChange={(event) => setWhen(event.target.value)}
            aria-describedby="schedule-stored"
            required
          />
        </label>
        {/* What will be stored, in the host's own zone: said politely when it changes. */}
        <output id="schedule-stored" className={room.hint}>
          {instant && !problem
            ? t('schedule.storedAs', { time: formatStored(instant, locale) })
            : problem
              ? t('schedule.timeRange')
              : ''}
        </output>
        {error ? (
          <p className={room.sheetError} role="alert">
            {error}
          </p>
        ) : null}
        <div className={room.sheetActions}>
          <Button type="submit" variant="primary" disabled={!ready || busy} aria-busy={busy}>
            {editing ? t('schedule.save') : t('schedule.schedule')}
          </Button>
          {editing ? (
            <Button variant="secondary" disabled={busy} onClick={stopEditing}>
              {t('schedule.cancel')}
            </Button>
          ) : null}
        </div>
      </form>
    </LiveSheet>
  );
}
