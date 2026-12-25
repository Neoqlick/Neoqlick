'use client';

import { useTranslations } from 'next-intl';
import { LOOKS, type Look } from '@/lib/live-looks';
import room from './LiveRoom.module.css';

/**
 * The looks as one short row of names, the chosen one marked: a radio group, so the arrows move
 * the choice and a screen reader says which one is on. The names are the Flash's own words.
 */
export function LiveLooksStrip({ look, onPick }: { look: Look; onPick: (look: Look) => void }) {
  const t = useTranslations('Swipe.live');
  return (
    <fieldset className={room.looks}>
      <legend className="visually-hidden">{t('looks.title')}</legend>
      {LOOKS.map((one) => (
        <label key={one} className={room.look}>
          <input
            type="radio"
            name="live-look"
            value={one}
            className={room.lookInput}
            checked={look === one}
            onChange={() => onPick(one)}
          />
          <span className={room.lookName}>{t(`looks.names.${one}`)}</span>
        </label>
      ))}
    </fieldset>
  );
}
