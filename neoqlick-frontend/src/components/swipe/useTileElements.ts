import { useCallback, useEffect, useRef } from 'react';

/**
 * The video elements of the places that are drawn from the media room, by place (0 is the host,
 * 1 to 3 the guests). A place's element appears and goes with its tile, and the room is told each
 * time (`changed`) so that it draws what is there now and lets go of what is not.
 */
export function useTileElements(changed: () => void) {
  const elements = useRef(new Map<number, HTMLVideoElement>());
  const refs = useRef(new Map<number, (element: HTMLVideoElement | null) => void>());
  const changedRef = useRef(changed);
  useEffect(() => {
    changedRef.current = changed;
  });

  const video = useCallback((slot: number) => elements.current.get(slot) ?? null, []);

  /** One function per place, the same every time: a changing ref would be called with null and again. */
  const refFor = useCallback((slot: number) => {
    let ref = refs.current.get(slot);
    if (!ref) {
      ref = (element) => {
        if (element) elements.current.set(slot, element);
        else elements.current.delete(slot);
        changedRef.current();
      };
      refs.current.set(slot, ref);
    }
    return ref;
  }, []);

  /** Every element on screen: the sound button mutes and unmutes all of them. */
  const all = useCallback(() => [...elements.current.values()], []);

  return { video, refFor, all };
}
