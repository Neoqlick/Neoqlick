'use server';

import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { cruisingLocaleOrDefault } from '@/i18n/locale';
import { isApiError } from '@/lib/api/errors';
import {
  addHiddenWords,
  listHiddenWords,
  removeHiddenWord,
  type HiddenWordsPage,
} from '@/lib/api/swipe';
import { formText } from '@/lib/forms';
import {
  cleanWord,
  MAX_WORD_LENGTH,
  wordLength,
  type HiddenWordsAddState,
} from '@/lib/swipe-hidden-words';

/** The ids of the API are plain tokens: anything else never reaches it. */
const ID = /^[0-9a-zA-Z_-]{1,64}$/;

/**
 * Adds one word or phrase to my hidden words (POST /swipe/hidden-words) and answers it as the API
 * keeps it, so nothing is read again and a word that was there already changes nothing. An empty
 * line does nothing and says nothing. A refusal of the API (400: nothing to match, too long) is a
 * short error at the field; what was typed comes back with it.
 */
export async function addHiddenWordAction(
  previous: HiddenWordsAddState,
  formData: FormData,
): Promise<HiddenWordsAddState> {
  const locale = cruisingLocaleOrDefault(formData.get('locale'));
  const t = await getTranslations({ locale, namespace: 'Swipe.me.hiddenWords' });
  const stamp = previous.stamp + 1;
  const value = cleanWord(formText(formData, 'word'));
  if (value === '') return { status: 'idle', stamp };
  if (wordLength(value) > MAX_WORD_LENGTH) {
    return { status: 'error', stamp, error: t('invalid'), value };
  }
  try {
    const { items } = await addHiddenWords([value]);
    // Coming back to the page later shows it too.
    revalidatePath(`/${locale}/swipe/me/privacy`);
    return { status: 'success', stamp, added: value, items };
  } catch (error) {
    const invalid = isApiError(error) && error.status === 400;
    return { status: 'error', stamp, error: t(invalid ? 'invalid' : 'saveError'), value };
  }
}

/** Removes one of my hidden words. True when it is gone (also when it was), false when it is not known to be. */
export async function removeHiddenWordAction(id: string, locale: string): Promise<boolean> {
  if (!ID.test(id)) return false;
  try {
    await removeHiddenWord(id);
  } catch {
    return false;
  }
  revalidatePath(`/${cruisingLocaleOrDefault(locale)}/swipe/me/privacy`);
  return true;
}

/** The same for a form that is sent without JavaScript: the page is read again. */
export async function removeHiddenWordFormAction(formData: FormData): Promise<void> {
  const locale = cruisingLocaleOrDefault(formData.get('locale'));
  await removeHiddenWordAction(formText(formData, 'id'), locale);
  revalidatePath(`/${locale}/swipe/me/privacy`);
}

/** The page of my hidden words after `after`; null when it cannot be read. */
export async function moreHiddenWordsAction(after: string): Promise<HiddenWordsPage | null> {
  if (!ID.test(after)) return null;
  try {
    return await listHiddenWords(after);
  } catch {
    return null;
  }
}
