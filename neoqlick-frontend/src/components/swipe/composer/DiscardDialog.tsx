'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useRef } from 'react';
import styles from './Composer.module.css';

type DiscardDialogProps = {
  open: boolean;
  onKeep: () => void;
  onDiscard: () => void;
};

/**
 * "Discard this Flash?" in a native `<dialog>`: Keep editing has the focus, Escape means Keep
 * editing, and the person who keeps editing gets the focus back where it was.
 */
export function DiscardDialog({ open, onKeep, onDiscard }: DiscardDialogProps) {
  const t = useTranslations('FlashComposer.discard');
  const dialog = useRef<HTMLDialogElement>(null);
  const keep = useRef<HTMLButtonElement>(null);
  const before = useRef<Element | null>(null);

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open && !element.open) {
      before.current = document.activeElement;
      element.showModal();
      keep.current?.focus();
    } else if (!open) {
      if (element.open) element.close();
      if (before.current instanceof HTMLElement) before.current.focus();
      before.current = null;
    }
  }, [open]);

  return (
    <dialog
      ref={dialog}
      className={styles.dialog}
      aria-labelledby="flash-discard-title"
      onClose={() => {
        // Closed by the browser (a repeated Escape the page could not cancel): Keep editing.
        if (open) onKeep();
      }}
      onCancel={(event) => {
        event.preventDefault();
        onKeep();
      }}
    >
      <h2 id="flash-discard-title" className={styles.dialogTitle}>
        {t('title')}
      </h2>
      <p>{t('body')}</p>
      <div className={styles.dialogActions}>
        <button ref={keep} type="button" className={styles.primary} onClick={onKeep}>
          {t('keep')}
        </button>
        <button type="button" className={styles.secondary} onClick={onDiscard}>
          {t('discard')}
        </button>
      </div>
    </dialog>
  );
}
