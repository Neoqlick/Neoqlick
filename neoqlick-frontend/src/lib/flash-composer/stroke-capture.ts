import type { StrokePoint } from './strokes';

/** The stroke one pointer is drawing now. */
export type Capture = {
  pointerId: number;
  pointerType: string;
  points: readonly StrokePoint[];
};

/**
 * What a new pointer does while a stroke may be open: begins one, is ignored (a resting palm or a
 * second finger never draws and never ends the stroke), or, when it is a pen touching while a
 * finger's stroke is open, takes it over (the finger's stroke is dropped: palm rejection).
 */
export function pressOutcome(
  active: Pick<Capture, 'pointerType'> | null,
  press: { pointerType: string },
): 'start' | 'ignore' | 'takeover' {
  if (!active) return 'start';
  return press.pointerType === 'pen' && active.pointerType === 'touch' ? 'takeover' : 'ignore';
}
