'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useId, useRef, useState, useTransition } from 'react';
import {
  deleteHighlightAction,
  editHighlightAction,
  readHighlightAction,
  type CoverCrop,
} from '@/app/[locale]/swipe/highlight/actions';
import type { SiteLocale } from '@/i18n/routing';
import { HIGHLIGHT_TITLE_MAX, type HighlightCircle } from '@/lib/swipe-highlights';
import { HighlightCoverStep } from './HighlightCoverStep';
import styles from './Highlights.module.css';

type HighlightEditorProps = {
  locale: SiteLocale;
  highlight: HighlightCircle;
  /** `/<locale>` on the Swipe host, `/<locale>/swipe` elsewhere. */
  base: string;
  onClose: () => void;
};

type Mode = 'main' | 'cover' | 'delete';

/**
 * The editor of one of the author's Destacados, from its circle's "…" (6.2.1.20 item 7): rename it,
 * change its cover, take Flashes out of it, delete it. Deleting a Destacado deletes no Flash (they
 * fall back to the archive rules), and taking out its last Flash deletes it (the API says so). A
 * native modal `<dialog>`: Escape closes it and the focus is trapped and returned by the browser.
 */
export function HighlightEditor({ locale, highlight, base, onClose }: HighlightEditorProps) {
  const t = useTranslations('Swipe.highlights');
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [mode, setMode] = useState<Mode>('main');
  const [name, setName] = useState(highlight.title);
  const [items, setItems] = useState<string[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const fileHref = (flashId: string) =>
    `${base}/highlight-file/${encodeURIComponent(highlight.id)}/${encodeURIComponent(flashId)}`;

  useEffect(() => {
    const node = dialog.current;
    if (node && !node.open) node.showModal();
  }, []);

  useEffect(() => {
    let current = true;
    void readHighlightAction(locale, highlight.id).then((result) => {
      if (!current) return;
      if (result.ok) setItems(result.items.map((item) => item.id));
      else setFailed(true);
    });
    return () => {
      current = false;
    };
  }, [locale, highlight.id]);

  function finish(message: string) {
    setNote(message);
    setError(null);
    router.refresh();
  }

  function rename(event: React.FormEvent) {
    event.preventDefault();
    if (pending || name.trim() === '') return;
    setError(null);
    startTransition(async () => {
      const result = await editHighlightAction(locale, highlight.id, { title: name });
      if (result.ok) finish(t('renamed'));
      else setError(result.message);
    });
  }

  function remove(flashId: string, index: number) {
    if (pending) return;
    setError(null);
    startTransition(async () => {
      const result = await editHighlightAction(locale, highlight.id, { remove: [flashId] });
      if (!result.ok) return setError(result.message);
      if (result.deleted) {
        // The last Flash went and the Destacado with it.
        router.refresh();
        onClose();
        return;
      }
      setItems((previous) => previous?.filter((id) => id !== flashId) ?? previous);
      finish(t('removed', { number: index + 1 }));
    });
  }

  function setCover(coverFlashId: string, crop: CoverCrop | undefined) {
    if (pending) return;
    setError(null);
    startTransition(async () => {
      const result = await editHighlightAction(locale, highlight.id, { coverFlashId, crop });
      if (result.ok) {
        setMode('main');
        finish(t('coverSaved'));
      } else {
        setError(result.message);
      }
    });
  }

  function destroy() {
    if (pending) return;
    setError(null);
    startTransition(async () => {
      const result = await deleteHighlightAction(locale, highlight.id);
      if (result.ok) {
        router.refresh();
        onClose();
      } else {
        setError(result.message);
      }
    });
  }

  return (
    <dialog
      ref={dialog}
      className={styles.editor}
      aria-labelledby={titleId}
      onClose={onClose}
      onCancel={onClose}
    >
      <h2 id={titleId} className={styles.pickerTitle}>
        {t('editTitle', { title: highlight.title })}
      </h2>

      {mode === 'main' ? (
        <>
          <form className={styles.pickerForm} onSubmit={rename}>
            <label className={styles.pickerLabel} htmlFor={`${titleId}-name`}>
              {t('titleLabel')}
            </label>
            <input
              id={`${titleId}-name`}
              type="text"
              className={styles.pickerInput}
              value={name}
              maxLength={HIGHLIGHT_TITLE_MAX}
              autoComplete="off"
              onChange={(event) => setName(event.target.value)}
            />
            <div className={styles.pickerActions}>
              <button
                type="submit"
                className={styles.primary}
                disabled={pending || name.trim() === '' || name.trim() === highlight.title}
              >
                {t('saveName')}
              </button>
              <button
                type="button"
                className={styles.ghost}
                disabled={pending || !items || items.length === 0}
                onClick={() => setMode('cover')}
              >
                {t('changeCover')}
              </button>
            </div>
          </form>

          <h3 className={styles.pickerSubtitle}>{t('itemsTitle')}</h3>
          {items === null && !failed ? <output>{t('loading')}</output> : null}
          {failed ? (
            <p role="alert" className={styles.pickerError}>
              {t('errors.load')}
            </p>
          ) : null}
          {items && items.length === 0 ? (
            <p className={styles.pickerLead}>{t('itemsEmpty')}</p>
          ) : null}
          {items && items.length > 0 ? (
            <ul className={styles.itemGrid}>
              {items.map((id, index) => (
                <li key={id} className={styles.item}>
                  {/* oxlint-disable-next-line nextjs/no-img-element -- a private picture through the BFF route */}
                  <img
                    src={fileHref(id)}
                    alt={t('itemAlt', { number: index + 1 })}
                    className={styles.itemImage}
                    loading="lazy"
                    draggable={false}
                  />
                  <button
                    type="button"
                    className={styles.ghost}
                    disabled={pending}
                    aria-label={t('removeLabel', { number: index + 1 })}
                    onClick={() => remove(id, index)}
                  >
                    {t('remove')}
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          <p className={styles.pickerLead}>{t('itemsNote')}</p>

          {note ? <output>{note}</output> : null}
          {error ? (
            <p role="alert" className={styles.pickerError}>
              {error}
            </p>
          ) : null}
          <div className={styles.pickerActions}>
            <button
              type="button"
              className={styles.danger}
              disabled={pending}
              onClick={() => setMode('delete')}
            >
              {t('delete')}
            </button>
            <button type="button" className={styles.ghost} onClick={onClose}>
              {t('done')}
            </button>
          </div>
        </>
      ) : null}

      {mode === 'cover' && items && items.length > 0 ? (
        <HighlightCoverStep
          flashIds={items}
          fileHref={fileHref}
          groupId={titleId}
          busy={pending}
          error={error}
          submitLabel={t('saveCover')}
          onSubmit={setCover}
          onBack={() => setMode('main')}
        />
      ) : null}

      {mode === 'delete' ? (
        <>
          <p>{t('deleteConfirm', { title: highlight.title })}</p>
          {error ? (
            <p role="alert" className={styles.pickerError}>
              {error}
            </p>
          ) : null}
          <div className={styles.pickerActions}>
            <button type="button" className={styles.danger} disabled={pending} onClick={destroy}>
              {t('deleteYes')}
            </button>
            <button
              type="button"
              className={styles.ghost}
              disabled={pending}
              onClick={() => setMode('main')}
            >
              {t('keep')}
            </button>
          </div>
        </>
      ) : null}
    </dialog>
  );
}
