import type { HiddenWord } from '@/lib/api/swipe';

/**
 * Hidden words in Swipe's settings: the sizes the form and its action share and the plain
 * functions of the list. Client-safe (no API call here).
 */

/** A word or phrase is 1 to 40 characters as typed (the API measures it again). */
export const MAX_WORD_LENGTH = 40;

/** A word as the field sends it: surrounding spaces gone, inner runs of spaces one. */
export function cleanWord(text: string): string {
  return text.trim().replace(/\s+/g, ' ');
}

/** Characters as a person counts them (an emoji is one). */
export function wordLength(word: string): number {
  return [...word].length;
}

/** What the add action answers; `stamp` grows with every answer so the page can tell them apart. */
export type HiddenWordsAddState = {
  status: 'idle' | 'success' | 'error';
  stamp: number;
  /** Already translated; shown at the field. */
  error?: string;
  /** What was typed, given back with an error so it is not typed again. */
  value?: string;
  /** The word that was added, as typed (success). */
  added?: string;
  /** The same word as the API keeps it (success). */
  items?: HiddenWord[];
};

export const initialHiddenWordsState: HiddenWordsAddState = { status: 'idle', stamp: 0 };

/** Words just added go first; one that is on screen already stays where it is. */
export function prependWords(shown: HiddenWord[], added: HiddenWord[]): HiddenWord[] {
  const known = new Set(shown.map((item) => item.id));
  return [...added.filter((item) => !known.has(item.id)), ...shown];
}

/** More words after the ones shown: none that are already shown, in the order they came. */
export function appendWords(shown: HiddenWord[], more: HiddenWord[]): HiddenWord[] {
  const known = new Set(shown.map((item) => item.id));
  return [...shown, ...more.filter((item) => !known.has(item.id))];
}

/** A word that could not be removed goes back where it was (or at the end, if the list is shorter now). */
export function putBack(shown: HiddenWord[], item: HiddenWord, index: number): HiddenWord[] {
  if (shown.some((other) => other.id === item.id)) return shown;
  const copy = [...shown];
  copy.splice(Math.min(Math.max(index, 0), copy.length), 0, item);
  return copy;
}

/** The chip that takes the focus when `id` is removed: the next one, else nothing (the field). */
export function focusAfterRemoval(shown: HiddenWord[], id: string): string | null {
  const index = shown.findIndex((item) => item.id === id);
  return index === -1 ? null : (shown[index + 1]?.id ?? null);
}
