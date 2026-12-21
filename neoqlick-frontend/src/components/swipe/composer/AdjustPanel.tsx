'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useRef } from 'react';
import { Button } from '@/components/ui/Button';
import {
  MOVE_STEP_BIG,
  ROTATE_STEP,
  SCALE_STEP,
  type KeyAction,
} from '@/lib/flash-composer/transform';
import styles from './Composer.module.css';

type AdjustPanelProps = {
  /** The selected element is a text: it can be edited. */
  canEdit: boolean;
  onAction: (action: KeyAction) => void;
  onClose: () => void;
};

/**
 * The same actions as the keys, as buttons: for a screen reader on a touch screen, which has no
 * arrow keys, and for anyone who cannot drag. Moves go 5 % of the frame at a time.
 */
export function AdjustPanel({ canEdit, onAction, onClose }: AdjustPanelProps) {
  const t = useTranslations('FlashComposer.adjust');
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    first.current?.focus({ preventScroll: true });
  }, []);
  const actions: {
    key: 'left' | 'right' | 'up' | 'down' | 'smaller' | 'larger' | 'rotateLeft' | 'rotateRight';
    action: KeyAction;
  }[] = [
    { key: 'left', action: { kind: 'move', dx: -MOVE_STEP_BIG, dy: 0 } },
    { key: 'right', action: { kind: 'move', dx: MOVE_STEP_BIG, dy: 0 } },
    { key: 'up', action: { kind: 'move', dx: 0, dy: -MOVE_STEP_BIG } },
    { key: 'down', action: { kind: 'move', dx: 0, dy: MOVE_STEP_BIG } },
    { key: 'smaller', action: { kind: 'scale', by: 1 / SCALE_STEP } },
    { key: 'larger', action: { kind: 'scale', by: SCALE_STEP } },
    { key: 'rotateLeft', action: { kind: 'rotate', by: -ROTATE_STEP } },
    { key: 'rotateRight', action: { kind: 'rotate', by: ROTATE_STEP } },
  ];
  return (
    <section className={styles.tray} aria-label={t('title')}>
      <div className={styles.trayHeader}>
        <h2 className={styles.trayTitle}>{t('title')}</h2>
        <Button variant="secondary" size="sm" onDark onClick={onClose}>
          {t('done')}
        </Button>
      </div>
      <div className={styles.adjustGrid}>
        {actions.map(({ key, action }, at) => (
          <Button
            key={key}
            ref={at === 0 ? first : undefined}
            variant="secondary"
            size="sm"
            onDark
            onClick={() => onAction(action)}
          >
            {t(key)}
          </Button>
        ))}
        {canEdit ? (
          <Button variant="secondary" size="sm" onDark onClick={() => onAction({ kind: 'edit' })}>
            {t('edit')}
          </Button>
        ) : null}
        <Button variant="danger" size="sm" onDark onClick={() => onAction({ kind: 'remove' })}>
          {t('delete')}
        </Button>
      </div>
    </section>
  );
}
