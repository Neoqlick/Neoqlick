'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useId, useRef, type ReactNode, type RefObject } from 'react';
import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { visibleArea } from '@/lib/live-layer';
import styles from './Composer.module.css';

type ComposerSheetProps = {
  title: string;
  /** Escape, a press outside and the close button. */
  onClose: () => void;
  /** Takes the focus instead of the title (a field to correct). */
  focusRef?: RefObject<HTMLElement | null>;
  /** The button that opens the sheet: the focus goes back to it. */
  returnRef: RefObject<HTMLElement | null>;
  children: ReactNode;
};

/**
 * A sheet over the composer: a native modal dialog, so what is behind is out of reach. Mounted is
 * open. The focus goes in and back to its button, and the sheet stays above the phone's keyboard.
 */
export function ComposerSheet({
  title,
  onClose,
  focusRef,
  returnRef,
  children,
}: ComposerSheetProps) {
  const t = useTranslations('FlashComposer');
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    const element = dialog.current;
    const back = returnRef.current;
    if (element && !element.open) element.showModal();
    (focusRef?.current ?? heading.current)?.focus();
    return () => {
      element?.close();
      if (back?.isConnected) back.focus();
    };
  }, [focusRef, returnRef]);

  // Phone browsers leave the page's height alone when the keyboard opens: the sheet goes above it.
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return undefined;
    const follow = () => {
      const area = visibleArea(window.innerHeight, viewport);
      dialog.current?.style.setProperty('--kb', area.keyboard ? `${area.bottom}px` : '0px');
    };
    follow();
    viewport.addEventListener('resize', follow);
    viewport.addEventListener('scroll', follow);
    return () => {
      viewport.removeEventListener('resize', follow);
      viewport.removeEventListener('scroll', follow);
    };
  }, []);

  return (
    // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions -- a press outside closes it; Escape and the button do the same
    <dialog
      ref={dialog}
      className={styles.sheet}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClose={(event) => {
        // Closed by the browser (a repeated Escape cannot be prevented): the same as closing it.
        if (!event.currentTarget.open) onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className={styles.sheetBody}>
        <div className={styles.sheetHead}>
          <h2 id={titleId} ref={heading} tabIndex={-1} className={styles.sheetTitle}>
            {title}
          </h2>
          <Button variant="ghost" iconOnly aria-label={t('close')} onClick={onClose}>
            <Icon name="close" size="lg" />
          </Button>
        </div>
        {children}
      </div>
    </dialog>
  );
}
