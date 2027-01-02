'use client';

import { useTranslations } from 'next-intl';
import { useId, type CSSProperties, type KeyboardEvent } from 'react';
import { Icon } from '@/components/ui/Icon';
import { placementStyle } from '@/components/swipe/stickers/placement';
import { StickerFace } from '@/components/swipe/stickers/StickerFace';
import { blockOf, type Block, type Measurer } from '@/lib/flash-composer/blocks';
import { isBaked, type BakedElement, type FlashElement } from '@/lib/flash-composer/elements';
import { OVERLAY_WIDTH, PROMPT_MAX } from '@/lib/flash-composer/limits';
import { trimmedStickerText } from '@/lib/flash-composer/stickers';
import { lineStart } from '@/lib/flash-composer/overlay-canvas';
import { keyAction, coalesceKey, type KeyAction } from '@/lib/flash-composer/transform';
import styles from './Composer.module.css';

/** A length of the overlay's 1080 px frame, as a length of the frame on the screen. */
export const unit = (px: number): string => `${((px / OVERLAY_WIDTH) * 100).toFixed(4)}cqw`;

/** `#rrggbb` and an alpha as a CSS colour. */
export function withAlpha(hex: string, alpha: number): string {
  return `color-mix(in srgb, ${hex} ${Math.round(alpha * 100)}%, transparent)`;
}

/** Where an element sits in the frame, and how it is scaled, turned and filled. */
export function elementStyle(element: BakedElement, block: Block): CSSProperties {
  return {
    left: `${element.x * 100}%`,
    top: `${element.y * 100}%`,
    width: unit(block.width),
    height: unit(block.height),
    transform: `translate(-50%, -50%) rotate(${element.rotation}turn) scale(${element.scale})`,
    '--inverse-scale': String(1 / element.scale),
    ...(block.background
      ? {
          background: withAlpha(block.background.color, block.background.alpha),
          borderRadius: unit(block.background.radius),
        }
      : {}),
  } as CSSProperties;
}

/** Where an interactive sticker or a mention sits: its card sizes itself, the frame places it. */
export const stickerStyle = (element: FlashElement): CSSProperties => placementStyle(element);

/** Where one line sits in its box: the left edge and the top the overlay draws it at. */
export function lineStyle(block: Block, line: { width: number }, at: number): CSSProperties {
  return {
    left: unit(lineStart(block, line.width) + block.width / 2),
    top: unit(block.padY + at * block.lineHeight),
    height: unit(block.lineHeight),
    font: `${block.font.weight} ${unit(block.font.px)}/${unit(block.lineHeight)} var(--font-family-${block.font.role})`,
    color: block.color,
  };
}

/** The lines of an element, positioned as the overlay draws them: the same left edge and baseline. */
function ElementLines({ block }: { block: Block }) {
  return block.lines.map((line, at) => (
    <span
      key={`${at}:${line.text}`}
      className={styles.elementLine}
      style={lineStyle(block, line, at)}
    >
      {line.text}
    </span>
  ));
}

/** The elements as they will be published, to look at: nothing to select, move or reach by Tab. */
export function StillElements({
  elements,
  measure,
  fontsVersion,
}: Pick<ElementsLayerProps, 'elements' | 'measure' | 'fontsVersion'>) {
  void fontsVersion;
  return (
    <div className={styles.elements}>
      {elements.map((element) => {
        if (!isBaked(element)) {
          return (
            <span key={element.id} className={styles.stillElement} style={stickerStyle(element)}>
              <StickerFace element={element} />
            </span>
          );
        }
        const block = blockOf(element, measure);
        return (
          <span
            key={element.id}
            className={styles.stillElement}
            style={elementStyle(element, block)}
          >
            <ElementLines block={block} />
          </span>
        );
      })}
    </div>
  );
}

type ElementViewProps = {
  element: FlashElement;
  block: Block | null;
  selected: boolean;
  helpId: string;
  onSelect: (id: string) => void;
  onKey: (id: string, action: KeyAction, key: string) => void;
};

/** One element in the frame: the same lines the overlay draws, set where it will be. */
function ElementView({ element, block, selected, helpId, onSelect, onKey }: ElementViewProps) {
  const t = useTranslations('FlashComposer.editor.element');
  const name =
    element.kind === 'text'
      ? t('text', { text: element.text })
      : element.kind === 'emoji'
        ? t('emoji', { emoji: element.glyph })
        : element.kind === 'time'
          ? t('time', { time: element.text })
          : element.kind === 'place'
            ? t('place', { name: element.name })
            : element.kind === 'mention'
              ? t('mention', { name: element.nickname })
              : t(element.kind, { prompt: trimmedStickerText(element.prompt, PROMPT_MAX) });

  function keydown(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const action = keyAction(event.key, event.shiftKey);
    if (!action) return;
    event.preventDefault();
    onKey(element.id, action, coalesceKey(element.id, action));
  }

  return (
    <button
      type="button"
      data-element-id={element.id}
      data-kind={element.kind}
      data-selected={selected ? 'true' : undefined}
      aria-label={name}
      aria-describedby={helpId}
      className={styles.element}
      style={block && isBaked(element) ? elementStyle(element, block) : stickerStyle(element)}
      onFocus={() => onSelect(element.id)}
      onKeyDown={keydown}
    >
      {block ? (
        <ElementLines block={block} />
      ) : !isBaked(element) ? (
        <StickerFace element={element} />
      ) : null}
    </button>
  );
}

type ElementsLayerProps = {
  elements: readonly FlashElement[];
  measure: Measurer;
  selectedId: string | null;
  /** Bumped when fonts finish loading: the lines are measured again. */
  fontsVersion: number;
  onSelect: (id: string) => void;
  onKey: (id: string, action: KeyAction, key: string) => void;
  /** The trash target: shown while an element is dragged, lit when it is over it. */
  trash: { over: boolean } | null;
  /** Drawing mode: the elements can be neither selected nor moved. */
  inert?: boolean;
};

/** The text, emoji and time of the Flash over the frame, and the trash target. */
export function ElementsLayer({
  elements,
  measure,
  selectedId,
  fontsVersion,
  onSelect,
  onKey,
  trash,
  inert,
}: ElementsLayerProps) {
  const t = useTranslations('FlashComposer.editor');
  const helpId = useId();
  void fontsVersion;
  return (
    <section className={styles.elements} aria-label={t('elements')} inert={inert}>
      <p id={helpId} className="visually-hidden">
        {t('elementKeys')}
      </p>
      {elements.map((element) => (
        <ElementView
          key={element.id}
          element={element}
          block={isBaked(element) ? blockOf(element, measure) : null}
          selected={element.id === selectedId}
          helpId={helpId}
          onSelect={onSelect}
          onKey={onKey}
        />
      ))}
      {trash ? (
        <div className={styles.trash} data-over={trash.over ? 'true' : 'false'} aria-hidden="true">
          <Icon name="trash" size="lg" />
        </div>
      ) : null}
    </section>
  );
}
