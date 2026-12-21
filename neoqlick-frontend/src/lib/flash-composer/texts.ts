import type { FlashElement } from './elements';
import { MAX_TEXT_BOXES, TEXT_MAX } from './limits';
import { cleanAltText } from './upload';

/**
 * Control characters (but not the line break) and the bidirectional overrides: removed as the
 * person types, so what the API checks is what the overlay draws.
 */
// oxlint-disable-next-line no-control-regex
const UNSAFE = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g;

/** The text of a box as it is kept: unsafe characters out, line breaks as `\n`, at most 200 code points. */
export function cleanTextInput(raw: string): string {
  const unified = raw.replace(/\r\n?/g, '\n').replace(UNSAFE, '');
  return Array.from(unified).slice(0, TEXT_MAX).join('');
}

/** What the API's `texts` part holds: the text boxes' strings, trimmed, in order, none blank, at most 10. */
export function buildTexts(elements: readonly FlashElement[]): string[] {
  const texts: string[] = [];
  for (const element of elements) {
    if (element.kind !== 'text') continue;
    const text = Array.from(element.text.trim()).slice(0, TEXT_MAX).join('');
    if (text !== '') texts.push(text);
  }
  return texts.slice(0, MAX_TEXT_BOXES);
}

/** The alt text offered from the text boxes: their strings with a space, cleaned and cut at 200. */
export const altFromTexts = (texts: readonly string[]): string => cleanAltText(texts.join(' '));
