'use client';

import { useTranslations } from 'next-intl';
import { useId, useRef, useEffect } from 'react';
import { Button } from '@/components/ui/Button';
import { Chip } from '@/components/ui/Chip';
import { Icon } from '@/components/ui/Icon';
import { PALETTE, type ColorKey } from '@/lib/flash-composer/elements';
import {
  addsInk,
  DRAW_SIZES,
  DRAW_TOOLS,
  type Brush,
  type DrawSize,
  type DrawTool,
} from '@/lib/flash-composer/strokes';
import styles from './Composer.module.css';

type DrawPanelProps = {
  brush: Brush;
  onBrush: (brush: Brush) => void;
  canUndo: boolean;
  onUndo: () => void;
  onDone: () => void;
};

/** The drawing tools in the dock: tool, colour, size, Undo and Done. Pointer drawing has no keyboard version, and this says so. */
export function DrawPanel({ brush, onBrush, canUndo, onUndo, onDone }: DrawPanelProps) {
  const t = useTranslations('FlashComposer');
  const statementId = useId();
  const first = useRef<HTMLButtonElement>(null);

  // Opened from a tap or a key on the Draw button: the focus goes to the first tool.
  useEffect(() => {
    first.current?.focus({ preventScroll: true });
  }, []);

  return (
    <section className={styles.drawTools} aria-label={t('draw.title')}>
      <p className={styles.drawHint}>{t('draw.hint')}</p>
      <p id={statementId} className="visually-hidden">
        {t('draw.statement')}
      </p>
      <fieldset className={styles.toolRow} data-scroll="x" aria-describedby={statementId}>
        <legend className="visually-hidden">{t('draw.tool')}</legend>
        {DRAW_TOOLS.map((tool: DrawTool, at) => (
          <Chip
            key={tool}
            ref={at === 0 ? first : undefined}
            onDark
            pressed={brush.tool === tool}
            onClick={() => onBrush({ ...brush, tool })}
          >
            {t(`draw.tools.${tool}`)}
          </Chip>
        ))}
      </fieldset>
      {addsInk(brush.tool) ? (
        <fieldset className={styles.toolRow} data-scroll="x">
          <legend className="visually-hidden">{t('text.color')}</legend>
          {PALETTE.map((color) => (
            <button
              key={color.key}
              type="button"
              className={styles.swatch}
              aria-pressed={brush.color === color.key}
              aria-label={t(`colors.${color.key as ColorKey}`)}
              onClick={() => onBrush({ ...brush, color: color.key })}
            >
              <span className={styles.swatchDot} style={{ background: color.value }} />
            </button>
          ))}
        </fieldset>
      ) : null}
      <div className={styles.toolsBar}>
        <fieldset className={styles.toolRow}>
          <legend className="visually-hidden">{t('draw.size')}</legend>
          {DRAW_SIZES.map((size: DrawSize, at) => (
            <button
              key={size}
              type="button"
              className={styles.sizeChoice}
              data-size={size}
              aria-pressed={brush.size === size}
              aria-label={t(`draw.sizes.${size}`)}
              onClick={() => onBrush({ ...brush, size })}
            >
              <span className={styles.sizeDot} aria-hidden="true" data-step={at} />
            </button>
          ))}
        </fieldset>
        <span className={styles.spacer} />
        <Button
          variant="ghost"
          onDark
          iconOnly
          onClick={onUndo}
          disabled={!canUndo}
          aria-label={t('editor.undo')}
        >
          <Icon name="undo" />
        </Button>
        <Button variant="secondary" size="sm" onDark onClick={onDone}>
          {t('draw.done')}
        </Button>
      </div>
    </section>
  );
}
