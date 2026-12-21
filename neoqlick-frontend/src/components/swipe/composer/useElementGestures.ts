'use client';

import { useCallback, useEffect, useRef, useState, type PointerEvent, type RefObject } from 'react';
import type { FlashElement, Placement } from '@/lib/flash-composer/elements';
import {
  dragPlacement,
  inTrash,
  pinchPlacement,
  type Point,
  type Size2,
} from '@/lib/flash-composer/transform';

/** A pointer that travels less than this is a tap, not a drag. */
export const TAP_SLOP_PX = 6;

type Active = {
  id: string;
  /** The list as it was when the gesture began (a drop in the trash undoes the move first). */
  before: readonly FlashElement[];
  start: Placement;
  from: Point[];
  moved: boolean;
  /** Two pointers were down at some time: such a gesture never deletes. */
  pinched: boolean;
};

type Options = {
  stage: RefObject<HTMLElement | null>;
  elements: readonly FlashElement[];
  onSelect: (id: string | null) => void;
  onLive: (next: readonly FlashElement[]) => void;
  onSettle: () => void;
  /** Dropped in the trash: `before` is the list the gesture began with. */
  onTrash: (id: string, before: readonly FlashElement[]) => void;
  /** Touched and let go without moving. */
  onTap: (id: string) => void;
};

const placementOf = (element: FlashElement): Placement => ({
  x: element.x,
  y: element.y,
  scale: element.scale,
  rotation: element.rotation,
});

/**
 * One finger drags an element, two pinch it, and a drop on the trash target deletes it. The handlers
 * go on the frame, which captures the pointers, so a second finger anywhere in the frame joins the
 * element the first one holds. `handled` says whether the frame's own gestures (the filter swipe)
 * must stay out of it.
 */
export function useElementGestures(options: Options) {
  const { stage, elements, onSelect, onLive, onSettle, onTrash, onTap } = options;
  const elementsRef = useRef(elements);
  useEffect(() => {
    elementsRef.current = elements;
  });
  const pointers = useRef(new Map<number, Point>());
  const active = useRef<Active | null>(null);
  /** Whether the trash target is shown, and whether the pointer is over it. */
  const [trash, setTrash] = useState<{ over: boolean } | null>(null);

  const frame = useCallback((): { box: DOMRect; size: Size2 } | null => {
    const box = stage.current?.getBoundingClientRect();
    if (!box || box.width <= 0 || box.height <= 0) return null;
    return { box, size: { width: box.width, height: box.height } };
  }, [stage]);

  const local = useCallback(
    (event: PointerEvent): Point | null => {
      const at = frame();
      return at ? { x: event.clientX - at.box.left, y: event.clientY - at.box.top } : null;
    },
    [frame],
  );

  const current = useCallback(
    (id: string) => elementsRef.current.find((element) => element.id === id),
    [],
  );

  const down = useCallback(
    (event: PointerEvent): boolean => {
      if (event.pointerType === 'mouse' && event.button !== 0) return false;
      const point = local(event);
      if (!point) return false;
      const running = active.current;
      if (running) {
        // The second finger anywhere joins; a third is ignored.
        if (pointers.current.size === 1) {
          const element = current(running.id);
          const first = [...pointers.current.values()][0];
          if (element && first) {
            running.start = placementOf(element);
            running.from = [first, point];
            running.pinched = true;
            running.moved = true;
            setTrash(null);
          }
        }
        pointers.current.set(event.pointerId, point);
        stage.current?.setPointerCapture?.(event.pointerId);
        return true;
      }
      const hit = (event.target as Element | null)?.closest?.('[data-element-id]');
      const id = hit?.getAttribute('data-element-id');
      const element = id ? current(id) : undefined;
      if (!id || !element) return false;
      onSelect(id);
      pointers.current.set(event.pointerId, point);
      active.current = {
        id,
        before: elementsRef.current,
        start: placementOf(element),
        from: [point],
        moved: false,
        pinched: false,
      };
      stage.current?.setPointerCapture?.(event.pointerId);
      return true;
    },
    [current, local, onSelect, stage],
  );

  const move = useCallback(
    (event: PointerEvent) => {
      const running = active.current;
      if (!running || !pointers.current.has(event.pointerId)) return;
      const at = frame();
      const point = local(event);
      if (!at || !point) return;
      pointers.current.set(event.pointerId, point);
      const now = [...pointers.current.values()];
      let place: Placement;
      if (now.length >= 2 && running.from.length >= 2) {
        running.moved = true;
        place = pinchPlacement(
          running.start,
          [running.from[0]!, running.from[1]!],
          [now[0]!, now[1]!],
          at.size,
        );
      } else {
        const from = running.from[0]!;
        const travelled = Math.hypot(point.x - from.x, point.y - from.y);
        if (!running.moved && travelled < TAP_SLOP_PX) return;
        running.moved = true;
        place = dragPlacement(running.start, from, point, at.size);
        if (!running.pinched) {
          const over = inTrash(point, at.size);
          setTrash((shown) => (shown && shown.over === over ? shown : { over }));
        }
      }
      onLive(
        elementsRef.current.map((element) =>
          element.id === running.id ? ({ ...element, ...place } as FlashElement) : element,
        ),
      );
    },
    [frame, local, onLive],
  );

  const finish = useCallback(
    (event: PointerEvent, cancelled: boolean) => {
      const running = active.current;
      if (!running || !pointers.current.has(event.pointerId)) return false;
      const point = local(event) ?? pointers.current.get(event.pointerId)!;
      pointers.current.delete(event.pointerId);
      stage.current?.releasePointerCapture?.(event.pointerId);
      const at = frame();
      if (pointers.current.size > 0) {
        // One finger of a pinch is lifted: the other goes on as a drag from where it is.
        const element = current(running.id);
        const rest = [...pointers.current.values()][0];
        if (element && rest) {
          running.start = placementOf(element);
          running.from = [rest];
        }
        return true;
      }
      active.current = null;
      setTrash(null);
      if (!running.moved) {
        onSettle();
        if (!cancelled) onTap(running.id);
        return true;
      }
      if (!cancelled && !running.pinched && at && inTrash(point, at.size)) {
        onTrash(running.id, running.before);
        return true;
      }
      onSettle();
      return true;
    },
    [current, frame, local, onSettle, onTap, onTrash, stage],
  );

  return {
    trash,
    handlers: {
      down,
      move,
      up: (event: PointerEvent) => finish(event, false),
      cancel: (event: PointerEvent) => finish(event, true),
    },
    /** Whether an element is being held. */
    holding: () => active.current !== null,
  };
}
