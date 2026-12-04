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

// Internal design references (numbered owner decisions, build steps, case-table rows, numbered
// sections of the docs) never belong to what people read on screen.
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
