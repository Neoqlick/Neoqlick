import { describe, expect, it } from 'vitest';
import en from './en.json';
import es from './es.json';

/** Every text of a catalogue with its key path. */
function texts(node: unknown, path = ''): Array<[string, string]> {
  if (typeof node === 'string') return [[path, node]];
  if (node && typeof node === 'object') {
    return Object.entries(node).flatMap(([key, value]) =>
      texts(value, path ? `${path}.${key}` : key),
    );
  }
  return [];
}

// Design references (owner decisions O1-O12, build steps like A13 or W2, numbered decisions and
// architecture sections) belong to the docs, never to what people read on screen.
const INTERNAL =
  /\b(?:O\d{1,2}|[ABWFZ]\d{1,2}[ab]?)\b|\bdecisi[oó]n \d+|\bsection \d+\.\d|\bsecci[oó]n \d+\.\d/i;

describe('message catalogues', () => {
  it.each([
    ['en', en],
    ['es', es],
  ])('%s has no internal design references', (_locale, catalogue) => {
    const leaks = texts(catalogue).filter(([, text]) => INTERNAL.test(text));
    expect(leaks).toEqual([]);
  });
});
