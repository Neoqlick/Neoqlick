'use client';

import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Chip } from '@/components/ui/Chip';
import { EMOJI, EMOJI_CATEGORIES, drawable, type EmojiCategory } from '@/lib/flash-composer/emoji';
import { TIME_STYLES, type TimeStyle } from '@/lib/flash-composer/elements';
import { MAX_INTERACTIVE, MAX_MENTIONS } from '@/lib/flash-composer/limits';
import { formatTime } from '@/lib/flash-composer/time';
import styles from './Composer.module.css';

type Tab = EmojiCategory | 'time' | 'ask';

/** The four things a sticker can ask or point at; a mention has its own picker. */
export type AskKind = 'poll' | 'question' | 'slider' | 'mention';
const ASK_KINDS: readonly AskKind[] = ['poll', 'question', 'slider', 'mention'];

type StickerTrayProps = {
  /** How wide the device draws a string, to leave out the emoji it cannot draw (null: show all). */
  measure: ((text: string) => number) | null;
  onEmoji: (glyph: string) => void;
  onTime: (style: TimeStyle, text: string) => void;
  /** A poll, question, slider or mention was picked. */
  onAsk: (kind: AskKind) => void;
  /** Location was tapped: the sheet of places opens (and the position is asked, once). */
  onPlace: () => void;
  /** Why a kind cannot be added now ('asking': the four are there, 'mentions': the three are). */
  askBlocked: Partial<Record<AskKind, 'asking' | 'mentions'>>;
  /** No room left in the overlay, or no canvas: the emoji and the time cannot be added. */
  bakedStopped: boolean;
  /** Why Location cannot add a place now (never when one is on the photo: it is replaced). */
  placeBlocked?: 'room' | null;
  onClose: () => void;
};

/** The sticker tray: emoji in four categories and the time in three styles. One pick closes it. */
export function StickerTray({
  measure,
  onEmoji,
  onTime,
  onAsk,
  onPlace,
  askBlocked,
  bakedStopped,
  placeBlocked = null,
  onClose,
}: StickerTrayProps) {
  const t = useTranslations('FlashComposer');
  const locale = useLocale();
  const [tab, setTab] = useState<Tab>(bakedStopped ? 'ask' : 'faces');
  const first = useRef<HTMLButtonElement>(null);
  // The time is read when the tray opens and again at the pick: the sticker keeps what the clock said.
  const [opened] = useState(() => new Date());
  const emoji = useMemo(
    () =>
      Object.fromEntries(
        EMOJI_CATEGORIES.map((category) => [category, drawable(EMOJI[category], measure)]),
      ) as Record<EmojiCategory, string[]>,
    [measure],
  );

  useEffect(() => {
    first.current?.focus({ preventScroll: true });
  }, []);

  return (
    <section className={styles.tray} aria-label={t('stickers.title')}>
      <div className={styles.trayHeader}>
        <h2 className={styles.trayTitle}>{t('stickers.title')}</h2>
        <Button variant="secondary" size="sm" onDark onClick={onClose}>
          {t('stickers.close')}
        </Button>
      </div>
      <fieldset className={styles.toolRow} data-scroll="x">
        <legend className="visually-hidden">{t('stickers.categories')}</legend>
        <Button
          variant="secondary"
          size="sm"
          onDark
          aria-disabled={placeBlocked ? true : undefined}
          aria-describedby={placeBlocked ? 'place-blocked' : undefined}
          onClick={() => {
            if (!placeBlocked) onPlace();
          }}
        >
          {t('stickers.tabs.place')}
        </Button>
        {([...EMOJI_CATEGORIES, 'time', 'ask'] as const).map((one) => (
          <Chip key={one} onDark pressed={tab === one} onClick={() => setTab(one)}>
            {t(`stickers.tabs.${one}`)}
          </Chip>
        ))}
      </fieldset>
      {placeBlocked ? (
        <p id="place-blocked" className={styles.trayNote}>
          {t('stickers.noRoom')}
        </p>
      ) : null}
      {bakedStopped && tab !== 'ask' && placeBlocked !== 'room' ? (
        <p className={styles.trayNote}>{t('stickers.noRoom')}</p>
      ) : null}
      {tab === 'ask' ? (
        <fieldset className={styles.trayGrid}>
          <legend className="visually-hidden">{t('stickers.tabs.ask')}</legend>
          {ASK_KINDS.map((kind, at) => {
            const blocked = askBlocked[kind];
            return (
              <Button
                key={kind}
                ref={at === 0 ? first : undefined}
                variant="secondary"
                size="sm"
                onDark
                className={styles.askChoice}
                aria-disabled={blocked ? true : undefined}
                aria-describedby={blocked ? `ask-${blocked}` : undefined}
                onClick={() => {
                  if (!blocked) onAsk(kind);
                }}
              >
                {t(`stickers.ask.${kind}`)}
              </Button>
            );
          })}
          {askBlocked.poll ? (
            <p id="ask-asking" className={styles.trayNote}>
              {t('stickers.askingFull', { max: MAX_INTERACTIVE })}
            </p>
          ) : null}
          {askBlocked.mention ? (
            <p id="ask-mentions" className={styles.trayNote}>
              {t('stickers.mentionsFull', { max: MAX_MENTIONS })}
            </p>
          ) : null}
        </fieldset>
      ) : tab === 'time' ? (
        <fieldset className={styles.trayGrid}>
          <legend className="visually-hidden">{t('stickers.tabs.time')}</legend>
          {TIME_STYLES.map((style, at) => {
            const text = formatTime(opened, locale);
            return (
              <button
                key={style}
                ref={at === 0 ? first : undefined}
                type="button"
                className={styles.timeChoice}
                data-style={style}
                aria-label={t('stickers.timeChoice', {
                  style: t(`timeStyles.${style}`),
                  time: text,
                })}
                aria-disabled={bakedStopped ? true : undefined}
                onClick={() => {
                  if (!bakedStopped) onTime(style, formatTime(new Date(), locale));
                }}
              >
                <span aria-hidden="true">{text}</span>
              </button>
            );
          })}
        </fieldset>
      ) : (
        <fieldset className={styles.trayGrid}>
          <legend className="visually-hidden">{t(`stickers.tabs.${tab}`)}</legend>
          {emoji[tab].map((glyph, at) => (
            <button
              key={glyph}
              ref={at === 0 ? first : undefined}
              type="button"
              className={styles.emojiChoice}
              aria-disabled={bakedStopped ? true : undefined}
              onClick={() => {
                if (!bakedStopped) onEmoji(glyph);
              }}
            >
              {glyph}
            </button>
          ))}
        </fieldset>
      )}
    </section>
  );
}
