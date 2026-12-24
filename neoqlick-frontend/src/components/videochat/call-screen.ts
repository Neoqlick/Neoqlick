import { useEffect, useSyncExternalStore, type RefObject } from 'react';
import { visibleArea } from '@/lib/live-layer';

/** A phone, upright or on its side: there the call has the whole screen from the start. */
export const PHONE_QUERY = '(max-width: 40rem), (max-height: 30rem) and (orientation: landscape)';

const subscribe = (changed: () => void) => {
  const query = window.matchMedia?.(PHONE_QUERY);
  query?.addEventListener?.('change', changed);
  return () => query?.removeEventListener?.('change', changed);
};

export const usePhone = (): boolean =>
  useSyncExternalStore(
    subscribe,
    () => window.matchMedia?.(PHONE_QUERY)?.matches ?? false,
    () => false,
  );

/** How much of the bottom of the room the keyboard covers, as `--kb`, while `on`. */
export function useKeyboardInset(room: RefObject<HTMLElement | null>, on: boolean): void {
  useEffect(() => {
    const element = room.current;
    const viewport = window.visualViewport;
    if (!on || !element || !viewport) return undefined;
    const follow = () => {
      const area = visibleArea(window.innerHeight, viewport);
      element.style.setProperty('--kb', area.keyboard ? `${area.bottom}px` : '0px');
    };
    follow();
    viewport.addEventListener('resize', follow);
    viewport.addEventListener('scroll', follow);
    return () => {
      viewport.removeEventListener('resize', follow);
      viewport.removeEventListener('scroll', follow);
      element.style.removeProperty('--kb');
    };
  }, [room, on]);
}
