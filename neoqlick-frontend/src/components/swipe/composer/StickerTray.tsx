'use client';

import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Chip } from '@/components/ui/Chip';
import { EMOJI, EMOJI_CATEGORIES, drawable, type EmojiCategory } from '@/lib/flash-composer/emoji';
import { TIME_STYLES, type TimeStyle } from '@/lib/flash-composer/elements';
import { formatTime } from '@/lib/flash-composer/time';
import styles from './Composer.module.css';

type Tab = EmojiCategory | 'time';

type StickerTrayProps = {
  /** How wide the device draws a string, to leave out the emoji it cannot draw (null: show all). */
  measure: ((text: string) => number) | null;
  onEmoji: (glyph: string) => void;
  onTime: (style: TimeStyle, text: string) => void;
  onClose: () => void;
};

/** The sticker tray: emoji in four categories and the time in three styles. One pick closes it. */
export function StickerTray({ measure, onEmoji, onTime, onClose }: StickerTrayProps) {
  const t = useTranslations('FlashComposer');
  const locale = useLocale();
  const [tab, setTab] = useState<Tab>('faces');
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
        {([...EMOJI_CATEGORIES, 'time'] as const).map((one) => (
          <Chip key={one} onDark pressed={tab === one} onClick={() => setTab(one)}>
            {t(`stickers.tabs.${one}`)}
          </Chip>
        ))}
      </fieldset>
      {tab === 'time' ? (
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
                onClick={() => onTime(style, formatTime(new Date(), locale))}
              >
                <span aria-hidden="true">{text}</span>
              </button>
            );
          })}
        </fieldset>
      ) : emoji[tab].length === 0 ? (
        <p className={styles.trayNote}>{t('stickers.emojiNone')}</p>
      ) : (
        <fieldset className={styles.trayGrid}>
          <legend className="visually-hidden">{t(`stickers.tabs.${tab}`)}</legend>
          {emoji[tab].map((glyph, at) => (
            <button
              key={glyph}
              ref={at === 0 ? first : undefined}
              type="button"
              className={styles.emojiChoice}
              onClick={() => onEmoji(glyph)}
            >
              {glyph}
            </button>
          ))}
        </fieldset>
      )}
    </section>
  );
}
