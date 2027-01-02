import { useTranslations } from 'next-intl';
import type { StickerElement } from '@/lib/flash-composer/elements';
import { trimmedStickerText } from '@/lib/flash-composer/stickers';
import { OPTION_MAX, PROMPT_MAX } from '@/lib/flash-composer/limits';
import styles from './Sticker.module.css';

/**
 * What a poll, a question, a slider or a mention looks like in the editor and the preview: the same
 * card the viewer draws, with nothing to press. Only phrasing content, since the editor puts it in
 * a button.
 */
export function StickerFace({ element }: { element: StickerElement }) {
  const t = useTranslations('FlashComposer.sticker');
  if (element.kind === 'mention') {
    return <span className={styles.mention}>@{element.nickname}</span>;
  }
  const prompt = trimmedStickerText(element.prompt, PROMPT_MAX);
  return (
    <span className={styles.card}>
      <span className={styles.prompt}>{prompt}</span>
      {element.kind === 'poll' ? (
        <span className={styles.options}>
          {element.options.map((option, at) => (
            <span key={at} className={styles.option}>
              {trimmedStickerText(option, OPTION_MAX)}
            </span>
          ))}
        </span>
      ) : null}
      {element.kind === 'question' ? <span className={styles.box}>{t('answerHere')}</span> : null}
      {element.kind === 'slider' ? (
        <span className={styles.sliderWrap}>
          <span className={styles.track} />
          <span className={styles.thumb} style={{ left: '50%' }}>
            {element.emoji}
          </span>
        </span>
      ) : null}
    </span>
  );
}
