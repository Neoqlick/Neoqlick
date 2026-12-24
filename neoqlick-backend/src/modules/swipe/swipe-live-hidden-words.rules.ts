import { LIVE_COMMENT_MAX } from './swipe-live.rules.js';

/**
 * Pure rules of the hidden words of a host: what an entry is, the key it is kept under and the keys
 * to look for in a comment. The routes are in `swipe-live-hidden-words.controller.ts`, the writes in
 * `swipe-live-hidden-words.repository.ts` and the filter in the room (`swipe-live.gateway.ts`).
 *
 * Nothing here limits how many words a person keeps: the sizes are technical (a word of 40, 50 words
 * in a request, a page of 50, a comment of 200 characters).
 *
 * CASE TABLE (every row has a unit test in swipe-live-hidden-words.rules.spec.ts)
 *
 * The text becomes tokens, in order. A token is a word (a run of letters and digits, after the text
 * is folded) or an emoji (one grapheme: a keycap, a joined emoji or a flag is one).
 * Anything else only separates.
 *
 * | #  | Case                                                           | Tokens                            |
 * |----|----------------------------------------------------------------|-----------------------------------|
 * | K1 | "Café", "CAFE", "cafe"                                         | `cafe`                            |
 * | K2 | "año" and "ano"                                                | `año` and `ano`: the tilde stays  |
 * | K3 | "don't", "a-b", "a.b", "a,b"                                   | two words: punctuation separates  |
 * | K4 | "red   flag", "Red-Flag"                                       | `red`, `flag`                     |
 * | K5 | "ﬁsh" (a ligature), "²" (a superscript)                        | `fish`, `2`: NFKD                 |
 * | K6 | "Straße", "ǅ", Cyrillic, Greek, accents of fr/de/it/pt/ca      | folded letter by letter, no       |
 * |    |                                                                | look-alike letters are guessed    |
 * | K7 | "🔥", "👍🏽", "👨‍👩‍👧", "🇪🇸", "1️⃣"                              | one token each; the variation     |
 * |    |                                                                | selector and the skin tone do not |
 * |    |                                                                | count                             |
 * | K8 | a plain "1" next to "1️⃣"                                       | the word `1` and the emoji `1⃣`   |
 * | K9 | "word 🍑"                                                      | `word`, `🍑`                       |
 * | K10| "$$", "...", only combining marks                              | no token                          |
 * | K11| "se" + a zero-width space + "cret", a soft hyphen inside     | `secret`: what cannot be seen     |
 * |    |                                                                | does not count                    |
 *
 * The key of an entry is its tokens joined by one space (`keyOf`):
 *
 * | #  | Case                                                           | Outcome                           |
 * |----|----------------------------------------------------------------|-----------------------------------|
 * | E1 | at least one token, key of 40 characters or fewer              | the key                           |
 * | E2 | no token                                                       | `empty`: 400                      |
 * | E3 | the key is longer than 40 characters (NFKD can lengthen it)    | `long`: 400                       |
 * | E4 | the same key typed twice ("Café", "cafe")                      | one entry (the first is kept)     |
 *
 * What to look for in a comment (`lookupKeys`): the key of every run of consecutive tokens whose key
 * fits in 40 characters, so "red flag" is found in "a red flag here" and "flag" alone is too. One
 * query on (`userId`, `key`) answers all of them, so the cost depends on the comment, not on the list.
 *
 * | #  | Case                                                           | Outcome                           |
 * |----|----------------------------------------------------------------|-----------------------------------|
 * | L1 | a whole word of the comment is a listed key                    | matches                           |
 * | L2 | the listed key is only inside a word ("ass" in "class")        | no match                          |
 * | L3 | a phrase, its words one after the other                        | matches                           |
 * | L4 | the words of the phrase with something between them            | no match                          |
 * | L5 | the words of the phrase in the other order                     | no match                          |
 * | L6 | an emoji alone or inside a phrase                              | matches as a token                |
 * | L7 | a token longer than 40 characters                              | nothing to look for there         |
 *
 * The largest number of keys for one comment: a comment has at most 200 characters, a token takes at
 * least one, and a run of tokens of one character fits in 40 characters up to 20 tokens (20 + 19
 * spaces). So there are at most 200 starts of 20 runs less the runs cut by the end: 3,810 keys
 * (`MAX_LOOKUP_KEYS`), all in one array of one query.
 */

/** A word is 1 to 40 characters as typed, and so is its key (the column is `varchar(40)`). */
export const HIDDEN_WORD_MAX = 40;
/** A request carries 1 to 50 words (a size of the payload). */
export const HIDDEN_WORDS_PER_REQUEST = 50;
/** A page of the list. */
export const HIDDEN_WORDS_PAGE = 50;

/** The most keys one comment can need (see the table above). */
export const MAX_LOOKUP_KEYS = (() => {
  const run = Math.floor((HIDDEN_WORD_MAX + 1) / 2);
  const tokens = LIVE_COMMENT_MAX;
  return tokens * run - (run * (run - 1)) / 2;
})();

const EMOJI_START = /^(?:\p{Extended_Pictographic}|\p{Regional_Indicator})/u;
const KEYCAP = /^[0-9#*]\uFE0F?\u20E3/u;
const VARIATION_SELECTORS = /[\uFE0E\uFE0F]/g;
/** Characters that are never drawn (zero-width, soft hyphen): they would split a word unseen. */
const INVISIBLE = /\p{Default_Ignorable_Code_Point}/gu;
const TRAILING_JOINER = /\u200D+$/;
const MARK = /^\p{M}$/u;
const WORD = /[\p{L}\p{N}]+/gu;

const segmenter = new Intl.Segmenter('en', { granularity: 'grapheme' });

const length = (text: string): number => [...text].length;

/** An emoji of any skin tone is the same emoji: hiding one hides them all. */
const SKIN_TONES = /\p{Emoji_Modifier}/gu;

/** Lower case, accents and other marks removed (the tilde of the ñ stays), then the words in it. */
function wordsOf(text: string): string[] {
  const decomposed = text.replace(INVISIBLE, '').normalize('NFKD').toLowerCase();
  let folded = '';
  for (const char of decomposed) {
    if (MARK.test(char)) {
      // The tilde makes the ñ a letter of its own: "ano" does not hide "año".
      if (char === '\u0303' && folded.endsWith('n')) folded += char;
      continue;
    }
    folded += char;
  }
  return folded.normalize('NFC').match(WORD) ?? [];
}

/**
 * The words and emoji of a text, in order. Emoji are found on the graphemes of the text as it was
 * written, before any mark is removed (a keycap ends in a combining mark).
 */
export function tokensOf(text: string): string[] {
  const tokens: string[] = [];
  let pending = '';
  const flush = (): void => {
    if (pending !== '') tokens.push(...wordsOf(pending));
    pending = '';
  };
  for (const { segment } of segmenter.segment(text)) {
    if (EMOJI_START.test(segment) || KEYCAP.test(segment)) {
      flush();
      tokens.push(
        segment
          .replace(VARIATION_SELECTORS, '')
          .replace(SKIN_TONES, '')
          .replace(TRAILING_JOINER, ''),
      );
    } else {
      pending += segment;
    }
  }
  flush();
  return tokens;
}

export type KeyOutcome = { key: string } | { problem: 'empty' | 'long' };

/** The key an entry is kept under, or why it cannot be kept. */
export function keyOf(entry: string): KeyOutcome {
  const tokens = tokensOf(entry);
  if (tokens.length === 0) return { problem: 'empty' };
  const key = tokens.join(' ');
  if (length(key) > HIDDEN_WORD_MAX) return { problem: 'long' };
  return { key };
}

/** The keys to look for in a comment: every run of consecutive tokens whose key fits in a key. */
export function lookupKeys(text: string): string[] {
  const tokens = tokensOf(text);
  const keys = new Set<string>();
  for (let start = 0; start < tokens.length; start += 1) {
    let key = '';
    let size = 0;
    for (let end = start; end < tokens.length; end += 1) {
      const token = tokens[end]!;
      size += length(token) + (end > start ? 1 : 0);
      if (size > HIDDEN_WORD_MAX) break;
      key = end > start ? `${key} ${token}` : token;
      keys.add(key);
    }
  }
  return [...keys];
}

/** What a request adds: one entry per key (the first typed), in the order typed. */
export function entriesOf(words: readonly string[]): { word: string; key: string }[] {
  const seen = new Set<string>();
  const entries: { word: string; key: string }[] = [];
  for (const word of words) {
    const outcome = keyOf(word);
    if (!('key' in outcome) || seen.has(outcome.key)) continue;
    seen.add(outcome.key);
    entries.push({ word, key: outcome.key });
  }
  return entries;
}
