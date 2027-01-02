import { applyAction, type KeyAction } from './transform';
import { isAsking, type FlashElement, type Placement } from './elements';

/** What a key (or a button of the Adjust panel) did to an element. */
export type ActionResult =
  | { kind: 'changed'; next: FlashElement[]; element: FlashElement }
  | { kind: 'removed'; next: FlashElement[]; focus: string | null }
  | { kind: 'edit' }
  /** Nothing changed: `limit` says why when it was a limit (the edge, the largest or smallest size). */
  | { kind: 'none'; limit?: 'edge' | 'largest' | 'smallest' };

const same = (a: Placement, b: Placement): boolean =>
  a.x === b.x && a.y === b.y && a.scale === b.scale && a.rotation === b.rotation;

/** The effect of one action on the element `id` of the list. */
export function actOnElement(
  elements: readonly FlashElement[],
  id: string,
  action: KeyAction,
): ActionResult {
  const at = elements.findIndex((element) => element.id === id);
  const element = elements[at];
  if (!element) return { kind: 'none' };
  if (action.kind === 'remove') {
    const next = elements.filter((one) => one.id !== id);
    const after = next[Math.min(at, next.length - 1)];
    return { kind: 'removed', next, focus: after?.id ?? null };
  }
  // A text and a poll, a question or a slider are edited; a mention has nothing to edit.
  if (action.kind === 'edit') {
    return element.kind === 'text' || isAsking(element) ? { kind: 'edit' } : { kind: 'none' };
  }
  const moved = applyAction(element, action);
  if (same(moved, element)) {
    if (action.kind === 'move') return { kind: 'none', limit: 'edge' };
    if (action.kind === 'scale')
      return { kind: 'none', limit: action.by > 1 ? 'largest' : 'smallest' };
    return { kind: 'none' };
  }
  const changed = { ...element, ...moved } as FlashElement;
  return {
    kind: 'changed',
    next: elements.map((one) => (one.id === id ? changed : one)),
    element: changed,
  };
}
