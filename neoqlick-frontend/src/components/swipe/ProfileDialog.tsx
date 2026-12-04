'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useRef, type ReactNode } from 'react';
import styles from './ProfileDialog.module.css';

type ProfileDialogProps = {
  /** The id of the heading that names it. */
  labelledBy: string;
  /** Escape, the Close button and a click on the backdrop ask for this; the owner closes it. */
  onClose: () => void;
  children: ReactNode;
};

/**
 * A native modal `<dialog>`: the browser keeps the focus inside it, makes the rest inert and
 * closes it on Escape. It is mounted only while it is open, so a closed profile has no content,
 * no image and no request.
 */
export function ProfileDialog({ labelledBy, onClose, children }: ProfileDialogProps) {
  const t = useTranslations('Swipe.profileView');
  const dialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
    // Opened by a touch, some browsers leave the focus on the dialog itself.
    closeButton.current?.focus();
    return () => {
      if (element?.open) element.close();
    };
  }, []);

  // A click on the backdrop lands on the dialog itself, never on its content. The backdrop is no
  // control (Escape and Close are the keyboard's ways out), so the listener is not a JSX handler.
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  useEffect(() => {
    const element = dialog.current;
    // Only a press that also began on the backdrop closes it: a drag that starts in the content
    // (the photo cropper) and ends over the backdrop must not.
    const press = { onBackdrop: false };
    function onDown(event: PointerEvent) {
      press.onBackdrop = event.target === element;
    }
    function onClick(event: MouseEvent) {
      const began = press.onBackdrop;
      press.onBackdrop = false;
      if (event.target === element && began) close.current();
    }
    element?.addEventListener('pointerdown', onDown);
    element?.addEventListener('click', onClick);
    return () => {
      element?.removeEventListener('pointerdown', onDown);
      element?.removeEventListener('click', onClick);
    };
  }, []);

  return (
    <dialog
      ref={dialog}
      className={styles.dialog}
      aria-labelledby={labelledBy}
      // Escape: the owner decides (it may have to take the history entry back first).
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <div className={styles.body}>
        {/* First in the order, so the focus goes to it. */}
        <button ref={closeButton} type="button" className={styles.close} onClick={onClose}>
          {t('close')}
        </button>
        {children}
      </div>
    </dialog>
  );
}
