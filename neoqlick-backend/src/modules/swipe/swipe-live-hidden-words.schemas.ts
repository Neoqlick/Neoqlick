import { z } from 'zod';
import {
  HIDDEN_WORD_MAX,
  HIDDEN_WORDS_PER_REQUEST,
  keyOf,
} from './swipe-live-hidden-words.rules.js';

/**
 * A word as typed (1 to 40 characters) whose key is neither empty nor longer than 40. The messages
 * never repeat the word: what a person hides is theirs alone.
 */
const hiddenWordSchema = z
  .string()
  .trim()
  .min(1)
  // Text the database cannot keep (a NUL, half of a pair) or that nobody types in a line.
  .refine((word) => !/[\p{Cc}\p{Cs}]/u.test(word), { message: 'Not plain text' })
  .refine((word) => [...word].length <= HIDDEN_WORD_MAX, { message: 'Too long' })
  .refine(
    (word) => {
      const outcome = keyOf(word);
      return 'key' in outcome;
    },
    { message: 'Has no word or emoji, or is too long once normalised' },
  );

export const addHiddenWordsSchema = z.object({
  words: z.array(hiddenWordSchema).min(1).max(HIDDEN_WORDS_PER_REQUEST),
});
export type AddHiddenWordsInput = z.infer<typeof addHiddenWordsSchema>;

export const hiddenWordsQuerySchema = z.object({ after: z.uuid().optional() });
export type HiddenWordsQuery = z.infer<typeof hiddenWordsQuerySchema>;
