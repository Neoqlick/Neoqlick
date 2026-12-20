'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useId, useRef, useState, useTransition, type ReactNode } from 'react';
import {
  deleteArchivedAction,
  deleteWholeArchiveAction,
} from '@/app/[locale]/swipe/archive/actions';
import type { AppLocale } from '@/i18n/routing';
import { formatDate } from '@/lib/format';
import {
  ARCHIVE_DELETE_MAX,
  deleteWholeArchive,
  HIGHLIGHT_ITEMS_MAX,
  toggled,
  type ArchiveItem,
} from '@/lib/swipe-highlights';
import { HighlightPicker } from './HighlightPicker';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import styles from './Highlights.module.css';

type ArchiveScreenProps = {
  locale: AppLocale;
  items: ArchiveItem[];
  page: number;
  totalPages: number;
  /** Saving is paused while the capacity is spent: new Flashes are not archived. */
  paused: boolean;
  /** The profile switch: off means new Flashes are not saved (what is kept stays). */
  keepArchive: boolean;
  /** `/<locale>` on the Swipe host, `/<locale>/swipe` elsewhere. */
  base: string;
  /** Start in selection mode (the profile's "New" circle comes here). */
  startSelecting?: boolean;
};

type Ask = 'selected' | 'all' | 'picker' | null;

/** A native modal `<dialog>`: Escape closes it and the browser traps and returns the focus. */
function Modal({
  labelledBy,
  onClose,
  children,
}: {
  labelledBy: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = ref.current;
    if (node && !node.open) node.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      className={styles.editor}
      aria-labelledby={labelledBy}
      onClose={onClose}
      onCancel={onClose}
    >
      {children}
    </dialog>
  );
}

/**
 * The Archive screen: the author's ended Flashes, newest first, 24 a page, in a
 * grid. A tile opens the viewer in the author's mode (a plain `<a>`: a full page load, like every
 * viewer); "Select" turns the tiles into checkboxes for Delete (up to 50) and Highlight (up to 30);
 * "Delete whole archive" asks first and goes on, 200 Flashes a call, while the API says there is
 * more. Nobody but the author sees any of it, and it keeps no views, reactions or answers.
 */
export function ArchiveScreen({
  locale,
  items,
  page,
  totalPages,
  paused,
  keepArchive,
  base,
  startSelecting = false,
}: ArchiveScreenProps) {
  const t = useTranslations('Swipe.archive');
  const th = useTranslations('Swipe.highlights');
  const router = useRouter();
  const [selecting, setSelecting] = useState(startSelecting);
  const [selected, setSelected] = useState<string[]>([]);
  const [ask, setAsk] = useState<Ask>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [termsNeeded, setTermsNeeded] = useState(false);
  const id = useId();

  const pageHref = (n: number) => `${base}/archive${n > 1 ? `?page=${n}` : ''}`;

  function toggle(flashId: string) {
    setSelected((previous) => toggled(previous, flashId, ARCHIVE_DELETE_MAX));
  }

  function closeAsk() {
    setAsk(null);
  }

  function deleteSelected() {
    if (pending || selected.length === 0) return;
    setError(null);
    startTransition(async () => {
      const result = await deleteArchivedAction(locale, selected);
      if (result.ok) {
        setMessage(t('deleted', { count: result.deleted }));
        setSelected([]);
        setSelecting(false);
        setAsk(null);
        router.refresh();
      } else {
        setError(result.message);
        setAsk(null);
      }
    });
  }

  function deleteAll() {
    if (pending) return;
    setError(null);
    setMessage(null);
    startTransition(async () => {
      const outcome = await deleteWholeArchive(
        async () => {
          const result = await deleteWholeArchiveAction(locale);
          return result.ok ? { deleted: result.deleted, more: result.more } : null;
        },
        (deleted) => setMessage(t('deletingAll', { count: deleted })),
      );
      setAsk(null);
      setSelected([]);
      setSelecting(false);
      if (outcome.failed) setError(t('deleteAllStopped', { count: outcome.deleted }));
      else if (!outcome.done) setMessage(t('deleteAllMore', { count: outcome.deleted }));
      else setMessage(t('deletedAll', { count: outcome.deleted }));
      router.refresh();
    });
  }

  const tooManyToHighlight = selected.length > HIGHLIGHT_ITEMS_MAX;
  // An old row that can be opened once cannot be in a Destacado (the API answers 409).
  const hasOnce = items.some((item) => item.viewMode === 'ONCE' && selected.includes(item.id));

  return (
    <div className={styles.archive}>
      {paused ? <output className={styles.notice}>{t('paused')}</output> : null}
      {!keepArchive ? (
        <p className={styles.notice} role="note">
          {t('off')}
        </p>
      ) : null}
      {termsNeeded ? (
        <p className={styles.pickerError} role="alert">
          {th('errors.terms')}
        </p>
      ) : null}

      {/* The spec's order: the primary, the secondary, the ghost, and the danger last and apart. */}
      <div className={styles.toolbar}>
        <div className={styles.toolbarMain}>
          {selecting ? (
            <output className={styles.count}>{t('selected', { count: selected.length })}</output>
          ) : null}
          {selecting && !termsNeeded ? (
            <Button
              type="button"
              disabled={selected.length === 0 || tooManyToHighlight || hasOnce || pending}
              onClick={() => setAsk('picker')}
            >
              {th('button')}
            </Button>
          ) : null}
          {items.length > 0 || page > 1 ? (
            <Button
              type="button"
              variant="secondary"
              disabled={pending}
              onClick={() => setAsk('all')}
            >
              {t('deleteAll')}
            </Button>
          ) : null}
          {items.length > 0 ? (
            <Button
              type="button"
              variant="ghost"
              aria-pressed={selecting}
              onClick={() => {
                setSelecting((on) => !on);
                setSelected([]);
                setMessage(null);
              }}
            >
              {selecting ? t('cancelSelect') : t('select')}
            </Button>
          ) : null}
        </div>
        {selecting ? (
          <Button
            type="button"
            variant="danger"
            disabled={selected.length === 0 || pending}
            onClick={() => setAsk('selected')}
          >
            {t('delete')}
          </Button>
        ) : null}
      </div>
      {selecting && tooManyToHighlight ? (
        <p className={styles.pickerLead}>{t('highlightMax', { max: HIGHLIGHT_ITEMS_MAX })}</p>
      ) : null}

      {selecting && hasOnce ? <p className={styles.pickerLead}>{t('onceNoHighlight')}</p> : null}

      {message ? <output>{message}</output> : null}
      {error ? (
        <p role="alert" className={styles.pickerError}>
          {error}
        </p>
      ) : null}

      {items.length === 0 ? (
        <EmptyState
          title={t('emptyTitle')}
          body={t('empty')}
          action={
            page > 1 ? (
              <Button href={pageHref(1)} external>
                {t('firstPage')}
              </Button>
            ) : (
              <Button href="/swipe/create">{t('emptyAction')}</Button>
            )
          }
        />
      ) : (
        <ul className={styles.grid}>
          {items.map((item) => {
            const date = formatDate(item.endedAt, locale);
            const picture = (
              // A private picture through the BFF route: next/image cannot optimise it.
              // oxlint-disable-next-line nextjs/no-img-element
              <img
                src={`${base}/archive-file/${encodeURIComponent(item.id)}`}
                alt=""
                className={styles.tileImage}
                loading="lazy"
                draggable={false}
              />
            );
            const badge = item.highlighted ? (
              <span className={styles.tileBadge}>{t('inHighlight')}</span>
            ) : null;
            return (
              <li key={item.id} className={styles.tile}>
                {selecting ? (
                  <label className={styles.tileLabel}>
                    <input
                      type="checkbox"
                      className={styles.tileCheck}
                      checked={selected.includes(item.id)}
                      onChange={() => toggle(item.id)}
                    />
                    {picture}
                    <span className={styles.tileDate}>{date}</span>
                    {badge}
                    <span className="visually-hidden">{t('selectLabel', { date })}</span>
                  </label>
                ) : (
                  <a
                    href={`${base}/archive/${encodeURIComponent(item.id)}${page > 1 ? `?page=${page}` : ''}`}
                    className={styles.tileLabel}
                    aria-label={t('openLabel', { date })}
                  >
                    {picture}
                    <span className={styles.tileDate} aria-hidden="true">
                      {date}
                    </span>
                    {badge}
                  </a>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {totalPages > 1 ? (
        <nav className={styles.pages} aria-label={t('pagesLabel')}>
          {page > 1 ? <a href={pageHref(page - 1)}>{t('previous')}</a> : <span />}
          <span>{t('page', { page, total: totalPages })}</span>
          {page < totalPages ? <a href={pageHref(page + 1)}>{t('next')}</a> : <span />}
        </nav>
      ) : null}

      {ask === 'selected' ? (
        <Modal labelledBy={`${id}-delete`} onClose={closeAsk}>
          <h2 id={`${id}-delete`} className={styles.pickerTitle}>
            {t('deleteTitle', { count: selected.length })}
          </h2>
          <p>{t('deleteText')}</p>
          <div className={styles.pickerActions}>
            <Button type="button" variant="danger" disabled={pending} onClick={deleteSelected}>
              {pending ? t('deleting') : t('deleteYes', { count: selected.length })}
            </Button>
            <Button type="button" variant="ghost" disabled={pending} onClick={closeAsk}>
              {t('keep')}
            </Button>
          </div>
        </Modal>
      ) : null}

      {ask === 'all' ? (
        <Modal labelledBy={`${id}-all`} onClose={closeAsk}>
          <h2 id={`${id}-all`} className={styles.pickerTitle}>
            {t('deleteAllTitle')}
          </h2>
          <p>{t('deleteAllText')}</p>
          {message ? <output>{message}</output> : null}
          <div className={styles.pickerActions}>
            <Button type="button" variant="danger" disabled={pending} onClick={deleteAll}>
              {pending ? t('deleting') : t('deleteAllYes')}
            </Button>
            <Button type="button" variant="ghost" disabled={pending} onClick={closeAsk}>
              {t('keep')}
            </Button>
          </div>
        </Modal>
      ) : null}

      {ask === 'picker' ? (
        <Modal labelledBy={`${id}-picker`} onClose={closeAsk}>
          <HighlightPicker
            locale={locale}
            flashIds={selected}
            fileHref={(flashId) => `${base}/archive-file/${encodeURIComponent(flashId)}`}
            coverHref={(highlightId) =>
              `${base}/highlight-cover/${encodeURIComponent(highlightId)}`
            }
            headingId={`${id}-picker`}
            onClose={closeAsk}
            onTermsNeeded={() => {
              setTermsNeeded(true);
              setAsk(null);
            }}
            onDone={(text) => {
              setMessage(text);
              setSelected([]);
              setSelecting(false);
              setAsk(null);
              router.refresh();
            }}
          />
        </Modal>
      ) : null}
    </div>
  );
}
