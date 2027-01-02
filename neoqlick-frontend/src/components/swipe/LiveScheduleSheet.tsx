'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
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
    input: { title: string; startsAt?: string },
  ) => Promise<ScheduleResult>;
  remove: (id: string) => Promise<{ ok: boolean }>;
};

/** The list and more of it, joined by id: a repeated one stays as it is in the list. */
const join = (base: LiveSchedule[], more: LiveSchedule[]) =>
  [...base, ...more.filter((one) => !base.some((have) => have.id === one.id))].sort(byTime);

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
  /** The row to look at once the list is drawn again: after a change or a new Live. */
  const reveal = useRef<{ id: string; focus: boolean } | null>(null);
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
        // What was made while it was coming stays: the answer is joined to it, not put over it.
        setItems((now) => join(now ?? [], page.ok ? page.items : []));
        if (page.ok) setNext(page.next);
        else setError(genericRef.current);
      })
      .catch(() => {
        if (gone.current) return;
        setItems((now) => now ?? []);
        setError(genericRef.current);
      });
    return () => {
      gone.current = true;
    };
  }, [api]);

  // A new Live is seen where it is without the host scrolling for it; coming back from a change,
  // the focus is on that row's "…". The list has a height of its own, so that the lines and the
  // button below it are always within reach, also with the keyboard open and 50 rows.
  useLayoutEffect(() => {
    const wanted = reveal.current;
    if (!wanted || editing) return;
    const row = document.getElementById(`schedule-row-${wanted.id}`);
    if (!row) return;
    row.scrollIntoView?.({ block: 'nearest' });
    if (wanted.focus) document.getElementById(`schedule-options-${wanted.id}`)?.focus();
    reveal.current = null;
  }, [editing, items]);

  const instant = instantOfInput(when);
  // Changing only the title leaves the time as it is: it is not asked for, so it can be saved with
  // less than five minutes to go, and once the time has passed.
  const timeChanged = !editing || when !== localInputValue(new Date(editing.startsAt));
  const problem = when && timeChanged ? timeProblem(instant) : null;
  const ready = instant !== null && problem === null;
  // An untouched time is kept as it is, also when it is the second of two repeated hours, which the
  // field cannot tell from the first.
  const kept = editing && !timeChanged ? new Date(editing.startsAt) : instant;

  async function more() {
    if (!next || busy) return;
    setBusy(true);
    try {
      const page = await api.mine(next);
      if (gone.current) return;
      if (page.ok) {
        setItems((now) => join(now ?? [], page.items));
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

  function stopEditing(show?: string) {
    if (show) reveal.current = { id: show, focus: true };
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
        ? await api.update(locale, editing.id, {
            title: title.trim(),
            ...(timeChanged ? { startsAt } : {}),
          })
        : await api.create(locale, { ...(title.trim() ? { title: title.trim() } : {}), startsAt });
      if (gone.current) return;
      if (result.ok) {
        const saved = result.item;
        setItems((now) =>
          join(
            (now ?? []).filter((one) => one.id !== saved.id),
            [saved],
          ),
        );
        // The new one is seen, the changed one gets the focus back.
        if (editing) stopEditing(saved.id);
        else {
          stopEditing();
          reveal.current = { id: saved.id, focus: false };
        }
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
    if (editing) {
      stopEditing(editing.id);
      return;
    }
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
    <LiveSheet
      title={editing ? t('schedule.changeTitle') : t('schedule.title')}
      onClose={onClose}
      onEscape={escape}
    >
      {!editing && items !== null && items.length > 0 ? (
        <ul className={`${room.viewerList} ${room.scheduleList}`}>
          {items.map((item) => {
            const time = formatCardTime(item.startsAt, locale);
            const open = optionsOf === item.id;
            return (
              <li key={item.id} id={`schedule-row-${item.id}`} className={room.scheduleRow}>
                <span className={room.scheduleText}>
                  {item.title ? <span className={room.scheduleName}>{item.title}</span> : null}
                  <time className={room.scheduleTime} dateTime={item.startsAt}>
                    {time}
                  </time>
                </span>
                <Button
                  id={`schedule-options-${item.id}`}
                  variant="secondary"
                  size="sm"
                  iconOnly
                  className={room.scheduleMore}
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
                      {t('schedule.cancelLive')}
                    </Button>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      {!editing && next ? (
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
          {kept && !problem
            ? t('schedule.storedAs', { time: formatStored(kept, locale) })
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
            <Button variant="secondary" disabled={busy} onClick={() => stopEditing(editing.id)}>
              {t('schedule.back')}
            </Button>
          ) : null}
        </div>
      </form>
    </LiveSheet>
  );
}
