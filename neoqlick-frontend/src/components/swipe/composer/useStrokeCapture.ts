'use client';

import { useCallback, useEffect, useRef, type PointerEvent, type RefObject } from 'react';
import { newId } from '@/lib/flash-composer/elements';
import { pressOutcome, type Capture } from '@/lib/flash-composer/stroke-capture';
import {
  addsInk,
  finishPoints,
  fits,
  framePoint,
  strokeLimit,
  takePoint,
  type Brush,
  type Stroke,
  type StrokePoint,
} from '@/lib/flash-composer/strokes';

export type Refusal = 'full' | 'strokes' | 'points';

type Options = {
  stage: RefObject<HTMLElement | null>;
  /** Drawing mode: a press on the frame draws. */
  enabled: boolean;
  brush: Brush;
  strokes: readonly Stroke[];
  /** The meter is full or over: no ink, the eraser still works. */
  inkBlocked: boolean;
  /** The stroke being drawn, or null when none is. */
  onLive: (stroke: Stroke | null) => void;
  onStroke: (stroke: Stroke) => void;
  onRefuse: (why: Refusal) => void;
};

/**
 * One pointer draws one stroke, from its press to its release. Another pointer meanwhile is ignored;
 * a pen takes over from a finger; a cancelled pointer drops the stroke. The points are kept as
 * fractions of the frame and simplified on release.
 */
export function useStrokeCapture(options: Options) {
  const latest = useRef(options);
  useEffect(() => {
    latest.current = options;
  });
  const active = useRef<(Capture & { brush: Brush }) | null>(null);

  const shown = useCallback((capture: Capture & { brush: Brush }): Stroke => {
    return { id: 'live', ...capture.brush, points: capture.points };
  }, []);

  const drop = useCallback(() => {
    if (!active.current) return;
    active.current = null;
    latest.current.onLive(null);
  }, []);

  // A stroke open when drawing mode ends, or the editor goes, is dropped.
  const { enabled } = options;
  useEffect(() => {
    if (!enabled) drop();
    return drop;
  }, [enabled, drop]);

  const at = useCallback((event: { clientX: number; clientY: number }): StrokePoint | null => {
    const box = latest.current.stage.current?.getBoundingClientRect();
    if (!box || box.width <= 0 || box.height <= 0) return null;
    return framePoint(event.clientX - box.left, event.clientY - box.top, box.width, box.height);
  }, []);

  const down = useCallback(
    (event: PointerEvent): boolean => {
      const now = latest.current;
      if (!now.enabled) return false;
      if (event.pointerType === 'mouse' && event.button !== 0) return true;
      // The same pointer pressing again means its release was lost: the old stroke is stale.
      if (active.current && active.current.pointerId === event.pointerId) drop();
      const outcome = pressOutcome(active.current, event);
      if (outcome === 'ignore') return true;
      if (outcome === 'takeover') drop();
      const limit = strokeLimit(now.strokes);
      if (limit) {
        now.onRefuse(limit);
        return true;
      }
      if (addsInk(now.brush.tool) && now.inkBlocked) {
        now.onRefuse('full');
        return true;
      }
      const point = at(event);
      if (!point) return true;
      active.current = {
        pointerId: event.pointerId,
        pointerType: event.pointerType,
        points: [point],
        brush: now.brush,
      };
      latest.current.stage.current?.setPointerCapture?.(event.pointerId);
      now.onLive(shown(active.current));
      return true;
    },
    [at, drop, shown],
  );

  const move = useCallback(
    (event: PointerEvent): boolean => {
      const running = active.current;
      if (!running) return latest.current.enabled;
      if (event.pointerId !== running.pointerId) return true;
      // The browser may have folded several moves into this one: each is a point.
      const native = event.nativeEvent as globalThis.PointerEvent;
      const events = native.getCoalescedEvents?.() ?? [];
      let points = running.points;
      for (const one of events.length > 0 ? events : [event]) {
        const point = at(one);
        if (point) points = takePoint(points, point);
      }
      if (points !== running.points) {
        running.points = points;
        latest.current.onLive(shown(running));
      }
      return true;
    },
    [at, shown],
  );

  const finish = useCallback(
    (event: PointerEvent, cancelled: boolean): boolean => {
      const running = active.current;
      if (!running) return latest.current.enabled;
      if (event.pointerId !== running.pointerId) return true;
      // Closed first: releasing the capture raises a lost-capture event that must find nothing open.
      active.current = null;
      latest.current.stage.current?.releasePointerCapture?.(event.pointerId);
      const now = latest.current;
      if (!cancelled) {
        // The release point counts too: a tap that never moved is a dot there.
        const last = at(event);
        const points = finishPoints(last ? takePoint(running.points, last) : running.points);
        const stroke: Stroke = { id: newId(), ...running.brush, points };
        if (points.length > 0) {
          if (fits(now.strokes, stroke)) now.onStroke(stroke);
          else now.onRefuse('points');
        }
      }
      now.onLive(null);
      return true;
    },
    [at],
  );

  return {
    handlers: {
      down,
      move,
      up: (event: PointerEvent) => finish(event, false),
      cancel: (event: PointerEvent) => finish(event, true),
    },
  };
}
