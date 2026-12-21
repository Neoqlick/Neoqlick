'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { Button } from '@/components/ui/Button';
import { Chip } from '@/components/ui/Chip';
import {
  PALETTE,
  TEXT_ALIGNS,
  TEXT_BACKGROUNDS,
  TEXT_FONTS,
  colorValue,
  type ColorKey,
  type TextStyle,
} from '@/lib/flash-composer/elements';
import {
  contrastOn,
  fontOf,
  shadeFor,
  TEXT_PX,
  TRANSLUCENT_ALPHA,
} from '@/lib/flash-composer/blocks';
import { TEXT_MAX } from '@/lib/flash-composer/limits';
import { cleanTextInput } from '@/lib/flash-composer/texts';
import { useVisibleBox } from './useVisibleBox';
import { unit, withAlpha } from './ElementsLayer';
import styles from './Composer.module.css';

type TextLayerProps = {
  /** The text the box starts with ('' for a new one) and its style. */
  initial: { text: string; style: TextStyle };
  /** Done, Escape and Ctrl or Cmd with Enter all end here with what was typed. */
  onDone: (result: { text: string; style: TextStyle }) => void;
  /** Called with a function that ends the layer as Escape does, for the composer's own Escape. */
  registerEscape: (end: (() => void) | null) => void;
};

/**
 * The layer that opens over the editor to type a text: the box, as it will look in the frame, and
 * the style controls docked above the keyboard. It follows the visual viewport, since phone
 * browsers leave the page's own height alone when the keyboard opens.
 */
export function TextLayer({ initial, onDone, registerEscape }: TextLayerProps) {
  const t = useTranslations('FlashComposer');
  const [text, setText] = useState(initial.text);
  const [style, setStyle] = useState<TextStyle>(initial.style);
  const field = useRef<HTMLTextAreaElement>(null);
  const box = useVisibleBox();

  const done = () => onDone({ text: cleanTextInput(text), style });

  // The focus is made as the layer mounts inside the tap that opened it (iOS only opens the keyboard
  // for a focus that comes from a tap), and it must not scroll the page.
  useEffect(() => {
    const element = field.current;
    element?.focus({ preventScroll: true });
    element?.setSelectionRange(element.value.length, element.value.length);
  }, []);

  // The composer's Escape ends the layer with what is typed now.
  useEffect(() => {
    registerEscape(() => onDone({ text: cleanTextInput(text), style }));
    return () => registerEscape(null);
  }, [registerEscape, onDone, text, style]);

  function keydown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Escape') {
      // Escape ends the layer; it never closes the composer from here.
      event.preventDefault();
      event.stopPropagation();
      done();
    } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      done();
    }
  }

  const font = fontOf(style.font, TEXT_PX);
  const chosen = colorValue(style.color);
  const boxed = style.background !== 'none';
  const look: CSSProperties = {
    font: `${font.weight} max(16px, ${unit(font.px)})/1.25 var(--font-family-${font.role})`,
    color: style.background === 'solid' ? contrastOn(chosen) : chosen,
    textAlign: style.align,
    ...(style.background === 'solid'
      ? { background: chosen }
      : style.background === 'translucent'
        ? {
            background: withAlpha(shadeFor(chosen), TRANSLUCENT_ALPHA),
          }
        : {}),
    ...(boxed
      ? {
          padding: `${unit(font.px * 0.25)} ${unit(font.px * 0.45)}`,
          borderRadius: unit(font.px * 0.35),
        }
      : {}),
  };

  return (
    <section
      className={styles.textLayer}
      aria-label={t('text.layer')}
      style={box ? { top: box.top, height: box.height, bottom: 'auto' } : undefined}
    >
      <div className={styles.textStage}>
        <div className={styles.textGrow} data-replicated={`${text}\n`} style={look}>
          <textarea
            ref={field}
            className={styles.textField}
            style={{ font: 'inherit', color: 'inherit', textAlign: style.align }}
            value={text}
            aria-label={t('text.label')}
            placeholder={t('text.placeholder')}
            maxLength={TEXT_MAX}
            rows={1}
            autoCapitalize="sentences"
            autoComplete="off"
            enterKeyHint="enter"
            onChange={(event) => setText(cleanTextInput(event.target.value))}
            onKeyDown={keydown}
          />
        </div>
      </div>

      <div className={styles.textTools}>
        <fieldset className={styles.toolRow} data-scroll="x">
          <legend className="visually-hidden">{t('text.font')}</legend>
          {TEXT_FONTS.map((value) => (
            <Chip
              key={value}
              onDark
              pressed={style.font === value}
              onClick={() => setStyle({ ...style, font: value })}
            >
              <span
                style={{
                  fontFamily: `var(--font-family-${fontOf(value).role})`,
                  fontWeight: fontOf(value).weight,
                }}
              >
                {t(`fonts.${value}`)}
              </span>
            </Chip>
          ))}
        </fieldset>
        <fieldset className={styles.toolRow} data-scroll="x">
          <legend className="visually-hidden">{t('text.color')}</legend>
          {PALETTE.map((color) => (
            <button
              key={color.key}
              type="button"
              className={styles.swatch}
              aria-pressed={style.color === color.key}
              aria-label={t(`colors.${color.key as ColorKey}`)}
              onClick={() => setStyle({ ...style, color: color.key })}
            >
              <span className={styles.swatchDot} style={{ background: color.value }} />
            </button>
          ))}
        </fieldset>
        <div className={styles.toolRowSplit}>
          <fieldset className={styles.toolRow}>
            <legend className="visually-hidden">{t('text.background')}</legend>
            {TEXT_BACKGROUNDS.map((value) => (
              <Chip
                key={value}
                onDark
                pressed={style.background === value}
                onClick={() => setStyle({ ...style, background: value })}
              >
                {t(`backgrounds.${value}`)}
              </Chip>
            ))}
          </fieldset>
          <fieldset className={styles.toolRow}>
            <legend className="visually-hidden">{t('text.align')}</legend>
            {TEXT_ALIGNS.map((value) => (
              <Chip
                key={value}
                onDark
                pressed={style.align === value}
                onClick={() => setStyle({ ...style, align: value })}
              >
                {t(`aligns.${value}`)}
              </Chip>
            ))}
          </fieldset>
        </div>
        <div className={styles.nextBar}>
          <Button onDark onClick={done}>
            {t('text.done')}
          </Button>
        </div>
      </div>
    </section>
  );
}
