'use server';

import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { localeOrDefault } from '@/i18n/locale';
import type { AppLocale } from '@/i18n/routing';
import { entryRefusal } from '@/lib/adult-entry';
import { uploadAdultVerification, unblockAdult } from '@/lib/api/adult';
import { isAccountIncomplete, isApiError, isNowActive } from '@/lib/api/errors';
import { redirectToCompletion } from '@/lib/account-complete';
import {
  blockSwipeMatch,
  blockSwipePerson,
  deleteSwipePhoto,
  highlightSwipePhoto,
  moveSwipePhoto,
  getSwipeDeck,
  listSwipeMessages,
  onboardSwipe,
  reportSwipe,
  requestSwipeTakedown,
  patchSwipeProfile,
  MAX_AGE_FILTER,
  MIN_AGE_FILTER,
  sendSwipeMessage,
  subscribeSwipePush,
  SWIPE_GENDERS,
  SWIPE_REPORT_REASONS,
  TAKEDOWN_REASONS,
  undoSwipeVote,
  unmatchSwipe,
  unsubscribeSwipePush,
  uploadSwipePhoto,
  voteSwipe,
  type SwipeCard,
  type SwipeGender,
  type SwipeMessage,
  type SwipeProfilePatch,
  type SwipeReportReason,
} from '@/lib/api/swipe';
import { formText, formValues, type FormState } from '@/lib/forms';
import { SWIPE_TERMS_VERSION } from '@/lib/swipe-terms';
import { sectionFieldErrors } from '@/lib/swipe-me-save';
import { INTERESTS, MAX_INTERESTS, type Interest } from '@/lib/videochat-interests';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** The browser shrinks photos before sending them; anything bigger didn't come from our page. */
const MAX_FILE_BYTES = 5 * 1024 * 1024;

function gender(value: FormDataEntryValue | null): SwipeGender | null {
  return SWIPE_GENDERS.find((g) => g === value) ?? null;
}

function refresh(locale: AppLocale, page: string): void {
  revalidatePath(`/${locale}/swipe/${page}`);
}

/** Everything under "My profile" (the home, its sections and the card they share). */
function refreshMe(locale: AppLocale): void {
  revalidatePath(`/${locale}/swipe/me`, 'layout');
}

/** Confirms the rules and the consent (PUT /swipe/me); the page then shows the cards. */
export async function onboardAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const locale = localeOrDefault(formData.get('locale'));
  const t = await getTranslations({ locale, namespace: 'Swipe.onboarding' });
  const termsVersion = String(formData.get('termsVersion') ?? '');

  if (formData.get('acceptTerms') !== 'on') {
    return { status: 'error', fieldErrors: { acceptTerms: t('mustAccept') } };
  }
  if (formData.get('consentSpecialData') !== 'on') {
    return { status: 'error', fieldErrors: { consentSpecialData: t('mustConsent') } };
  }
  // A page loaded before the rules changed shows the old ones: it cannot accept the new.
  if (termsVersion !== SWIPE_TERMS_VERSION) return { status: 'error', message: t('rulesChanged') };
  try {
    await onboardSwipe({ acceptTerms: true, consentSpecialData: true, termsVersion });
  } catch (error) {
    // No age or no username yet: the account's completion page, then back here.
    if (isAccountIncomplete(error)) redirectToCompletion(locale, 'swipe');
    const status = isApiError(error) ? error.status : 0;
    if (status === 403) return { status: 'error', message: entryRefusal(error, t) };
    // The API still has the other version (a deploy in between): nothing for the person to read.
    if (status === 409) return { status: 'error', message: t('tryAgain') };
    return { status: 'error', message: t('error') };
  }
  refresh(locale, 'deck');
  return { status: 'success' };
}

/**
 * Saves one section of "My profile" (PATCH /swipe/profile): the form sends every field of its own
 * section and nothing of another's. What the person typed always comes back on a refusal, so they
 * fix it instead of typing it again. An API from before the change has no PATCH (HTTP 404, 405): it
 * says to try again in a few minutes, and the whole profile is never sent with PUT instead.
 */
async function saveSection(
  locale: AppLocale,
  formData: FormData,
  body: SwipeProfilePatch,
): Promise<FormState> {
  const t = await getTranslations({ locale, namespace: 'Swipe.me.save' });
  const values = formValues(formData, ['locale']);
  try {
    await patchSwipeProfile(body);
  } catch (error) {
    if (isNowActive(error)) return { status: 'error', message: t('nowActive'), values };
    if (isApiError(error) && (error.status === 404 || error.status === 405)) {
      return { status: 'error', message: t('tryLater'), values };
    }
    if (isApiError(error) && error.status === 400) {
      const fieldErrors = sectionFieldErrors(error.fieldErrors, (key, count) =>
        t(`errors.${key}`, { max: count }),
      );
      if (Object.keys(fieldErrors).length > 0) return { status: 'error', fieldErrors, values };
    }
    return { status: 'error', message: t('error'), values };
  }
  refreshMe(locale);
  return { status: 'success', message: t('saved') };
}

/** Edit profile: the sentence and the interests. */
export async function profileSectionAction(
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const locale = localeOrDefault(formData.get('locale'));
  const t = await getTranslations({ locale, namespace: 'Swipe.me.save' });
  const values = formValues(formData, ['locale']);
  // A line break counts one (the browser counts it so): CRLF is never stored.
  const bio = formText(formData, 'bio').trim();
  const interests = [
    ...new Set(
      formData
        .getAll('interests')
        .filter((value): value is Interest =>
          (INTERESTS as readonly FormDataEntryValue[]).includes(value),
        ),
    ),
  ];
  const fieldErrors: Record<string, string> = {};
  if (bio.length > 160) fieldErrors.bio = t('errors.bio');
  if (interests.length > MAX_INTERESTS) {
    fieldErrors.interests = t('errors.interests', { max: MAX_INTERESTS });
  }
  if (Object.keys(fieldErrors).length > 0) return { status: 'error', fieldErrors, values };
  return saveSection(locale, formData, { bio: bio || null, interests });
}

/** What I look for: who, the ages and "only my country" (the filters Now locks). */
export async function searchSectionAction(
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const locale = localeOrDefault(formData.get('locale'));
  const t = await getTranslations({ locale, namespace: 'Swipe.me.save' });
  const values = formValues(formData, ['locale']);
  const seeking = [
    ...new Set(
      formData
        .getAll('seeking')
        .map(gender)
        .filter((g): g is SwipeGender => g !== null),
    ),
  ];
  const age = (name: string) => {
    const text = String(formData.get(name) ?? '').trim();
    const number = Number(text);
    const ok = /^\d{1,3}$/.test(text) && number >= MIN_AGE_FILTER && number <= MAX_AGE_FILTER;
    return ok ? number : null;
  };
  const ageMin = age('ageMin');
  const ageMax = age('ageMax');
  const fieldErrors: Record<string, string> = {};
  if (ageMin === null) fieldErrors.ageMin = t('errors.ages');
  if (ageMax === null) fieldErrors.ageMax = t('errors.ages');
  if (ageMin !== null && ageMax !== null && ageMin > ageMax) fieldErrors.ageMin = t('errors.ages');
  if (Object.keys(fieldErrors).length > 0) return { status: 'error', fieldErrors, values };
  return saveSection(locale, formData, {
    seeking,
    ageMin: ageMin as number,
    ageMax: ageMax as number,
    sameCountry: formData.get('sameCountry') === 'on',
  });
}

/**
 * Privacy: whether photos start blurred and whether ended Flashes are saved to the private archive
 * (6.2.1.20). The archive switch is sent only when the form says it carried it (`keepArchiveShown`):
 * a page loaded before this release has no such box, and its form must not turn the archive off.
 */
export async function privacySectionAction(
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const locale = localeOrDefault(formData.get('locale'));
  const body: SwipeProfilePatch = { blurPhotos: formData.get('blurPhotos') === 'on' };
  if (formData.get('keepArchiveShown') === '1') {
    body.keepArchive = formData.get('keepArchive') === 'on';
  }
  return saveSection(locale, formData, body);
}

/** Notifications: the emails (this device's push is its own switch). */
export async function notificationsSectionAction(
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const locale = localeOrDefault(formData.get('locale'));
  return saveSection(locale, formData, { emailAlerts: formData.get('emailAlerts') === 'on' });
}

export type UploadResult = { ok: true } | { ok: false; message: string };

async function upload(
  locale: AppLocale,
  formData: FormData,
  send: (file: File, crop?: string) => Promise<unknown>,
  fullMessage: 'tooMany' | 'albumFull' = 'tooMany',
  /** The shared verification photo: its own refusals (no nickname yet, already sent, not allowed). */
  verification = false,
  /** A replacement: a 404 or a 409 is about the photo being replaced, not about room. */
  replacing = false,
): Promise<UploadResult> {
  const t = await getTranslations({ locale, namespace: 'Swipe.upload' });
  const tv = await getTranslations({ locale, namespace: 'Swipe.verification.errors' });
  const file = formData.get('file');
  if (!(file instanceof File) || file.size === 0) return { ok: false, message: t('noFile') };
  if (file.size > MAX_FILE_BYTES) return { ok: false, message: t('tooBig') };
  // Only the verification photo keeps its tick; a profile photo has none.
  if (verification && formData.get('consent') !== 'on') {
    return { ok: false, message: t('mustConsent') };
  }
  // The 3:4 crop the person chose (JSON, fractions of the photo): the API checks and applies it.
  const chosen = formData.get('crop');
  const crop =
    typeof chosen === 'string' && chosen.length > 0 && chosen.length <= 200 ? chosen : undefined;
  try {
    await send(file, crop);
  } catch (error) {
    const status = isApiError(error) ? error.status : 0;
    if (status === 400) {
      // The crop is under what the API takes (the browser's cap should prevent it): its own text.
      if (isApiError(error) && error.code === 'CROP_TOO_SMALL') {
        return { ok: false, message: t('cropTooSmall') };
      }
      const blocked = isApiError(error) && /removed/i.test(error.detail ?? '');
      return { ok: false, message: blocked ? t('blocked') : t('notImage') };
    }
    if (replacing && status === 404) {
      refreshMe(locale);
      return { ok: false, message: t('replaceGone') };
    }
    if (replacing && status === 409 && isApiError(error) && error.code === 'PHOTO_CHANGED') {
      refreshMe(locale);
      return { ok: false, message: t('replaceChanged') };
    }
    if (verification && status === 403) return { ok: false, message: tv('notAllowed') };
    if (verification && status === 409) return { ok: false, message: tv('conflict') };
    // One neutral text for "you cannot add photos right now": it never says why (a report, an
    // inactive account, no disk). An API from before the change also sends it for a person who
    // is not verified: the same text.
    if (status === 403) return { ok: false, message: t('cannotAdd') };
    // A 409 is either the rules that changed since the page was loaded or a full gallery.
    if (status === 409) {
      const rules = isApiError(error) && /accept the rules/i.test(error.detail ?? '');
      return { ok: false, message: t(rules ? 'rulesChanged' : fullMessage) };
    }
    if (status === 429) return { ok: false, message: t('tooManyToday') };
    return { ok: false, message: t('error') };
  }
  refreshMe(locale);
  return { ok: true };
}

/**
 * Sends the verification photo (the person with a paper showing their nickname, "Neoqlick" and
 * the date): one verification for the three 18+ apps (POST /adult/verification?app=SWIPE).
 */
export async function uploadVerificationAction(
  locale: AppLocale,
  formData: FormData,
): Promise<UploadResult> {
  return upload(
    locale,
    formData,
    (file) => uploadAdultVerification('SWIPE', file),
    'tooMany',
    true,
  );
}

/** Lifts a block in the three 18+ apps (DELETE /adult/blocks/:ref). */
export async function unblockAction(
  locale: AppLocale,
  ref: string,
  _previous: FormState,
  _formData: FormData,
): Promise<FormState> {
  const t = await getTranslations({ locale, namespace: 'Swipe.blocks' });
  if (!ref || ref.length > 200) return { status: 'error', message: t('error') };
  try {
    await unblockAdult(ref);
  } catch {
    return { status: 'error', message: t('error') };
  }
  refreshMe(locale);
  return { status: 'success', message: t('unblocked') };
}

/** Uploads a photo: it is published at once. */
export async function uploadPhotoAction(
  locale: AppLocale,
  formData: FormData,
): Promise<UploadResult> {
  return upload(locale, formData, (file, crop) => uploadSwipePhoto(file, false, crop));
}

/** Uploads a photo to the private album (only matches see it): published at once too. */
export async function uploadAlbumPhotoAction(
  locale: AppLocale,
  formData: FormData,
): Promise<UploadResult> {
  return upload(locale, formData, (file, crop) => uploadSwipePhoto(file, true, crop), 'albumFull');
}

/**
 * Replaces one of my photos that still carries the old mark by a new upload (the usual crop and
 * checks). The API gives the new photo the old one's album and removes the old one.
 */
export async function replacePhotoAction(
  locale: AppLocale,
  id: string,
  formData: FormData,
): Promise<UploadResult> {
  const t = await getTranslations({ locale, namespace: 'Swipe.upload' });
  if (!UUID.test(id)) return { ok: false, message: t('replaceGone') };
  return upload(
    locale,
    formData,
    (file, crop) => uploadSwipePhoto(file, false, crop, id),
    'tooMany',
    false,
    true,
  );
}

/** Moves one of my photos into (`album`) or out of the private album. */
export async function movePhotoAction(
  locale: AppLocale,
  id: string,
  album: boolean,
  _previous: FormState,
  _formData: FormData,
): Promise<FormState> {
  const t = await getTranslations({ locale, namespace: 'Swipe.album' });
  if (!UUID.test(id)) return { status: 'error', message: t('moveError') };
  try {
    await moveSwipePhoto(id, album);
  } catch (error) {
    const full = isApiError(error) && error.status === 409;
    return { status: 'error', message: full ? t(album ? 'full' : 'publicFull') : t('moveError') };
  }
  refreshMe(locale);
  return { status: 'success', message: t(album ? 'moved' : 'madePublic') };
}

/** Pins or unpins a LIVE private-album photo as a profile highlight. */
export async function highlightPhotoAction(
  locale: AppLocale,
  id: string,
  highlight: boolean,
  _previous: FormState,
  _formData: FormData,
): Promise<FormState> {
  const t = await getTranslations({ locale, namespace: 'Swipe.me.photos' });
  if (!UUID.test(id)) return { status: 'error', message: t('highlightError') };
  try {
    await highlightSwipePhoto(id, highlight);
  } catch {
    return { status: 'error', message: t('highlightError') };
  }
  refreshMe(locale);
  return { status: 'success', message: t(highlight ? 'highlighted' : 'unhighlighted') };
}

export async function deletePhotoAction(
  locale: AppLocale,
  id: string,
  _previous: FormState,
  _formData: FormData,
): Promise<FormState> {
  const t = await getTranslations({ locale, namespace: 'Swipe.photos' });
  if (!UUID.test(id)) return { status: 'error', message: t('error') };
  try {
    await deleteSwipePhoto(id);
  } catch {
    return { status: 'error', message: t('error') };
  }
  refreshMe(locale);
  return { status: 'success', message: t('deleted') };
}

/** More cards (the deck asks when it is running out). */
export async function deckAction(): Promise<SwipeCard[]> {
  try {
    return await getSwipeDeck();
  } catch {
    return [];
  }
}

export type VoteResult =
  | {
      ok: true;
      match: { id: string; nickname: string } | null;
      /** False: the vote did not count (already voted on); absent in an old API. */
      recorded?: boolean;
    }
  | {
      ok: false;
      noLovesLeft?: boolean;
      /** 404: the photo or the person is gone; the card is dropped and the deck goes on. */
      gone?: boolean;
    };

export async function voteAction(
  photoId: string,
  like: boolean,
  superLike = false,
): Promise<VoteResult> {
  if (!UUID.test(photoId)) return { ok: false };
  try {
    const { match, recorded } = await voteSwipe(
      photoId,
      like === true,
      like === true && superLike === true,
    );
    return { ok: true, match, recorded };
  } catch (error) {
    return {
      ok: false,
      noLovesLeft: isApiError(error) && error.status === 429,
      gone: isApiError(error) && error.status === 404,
    };
  }
}

/** Undoes the last swipe; its card comes back to the top of the deck. */
export async function undoAction(): Promise<{ ok: true; card: SwipeCard } | { ok: false }> {
  try {
    return { ok: true, card: (await undoSwipeVote()).card };
  } catch {
    return { ok: false };
  }
}

/** Stores this browser's push subscription (PUT /swipe/push). */
export async function swipePushSubscribeAction(input: {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  locale: 'en' | 'es';
}): Promise<{ ok: boolean }> {
  try {
    await subscribeSwipePush({
      endpoint: String(input.endpoint),
      keys: { p256dh: String(input.keys?.p256dh), auth: String(input.keys?.auth) },
      locale: input.locale === 'es' ? 'es' : 'en',
    });
    return { ok: true };
  } catch {
    return { ok: false };
  }
}

/** Forgets this browser's push subscription (DELETE /swipe/push). */
export async function swipePushUnsubscribeAction(endpoint: string): Promise<{ ok: boolean }> {
  try {
    await unsubscribeSwipePush(String(endpoint));
    return { ok: true };
  } catch {
    return { ok: false };
  }
}

export async function reportAction(input: {
  photoId?: string;
  matchId?: string;
  reason: string;
  details?: string;
}): Promise<{ ok: boolean }> {
  const reason = SWIPE_REPORT_REASONS.find((value) => value === input.reason) as
    SwipeReportReason | undefined;
  const photoId = input.photoId && UUID.test(input.photoId) ? input.photoId : undefined;
  const matchId = input.matchId && UUID.test(input.matchId) ? input.matchId : undefined;
  if (!reason || (!photoId && !matchId)) return { ok: false };
  try {
    await reportSwipe({
      photoId,
      matchId,
      reason,
      details:
        String(input.details ?? '')
          .trim()
          .slice(0, 1000) || undefined,
    });
    return { ok: true };
  } catch {
    return { ok: false };
  }
}

/**
 * Blocks the person of a photo or of a match (POST /swipe/people/block), in the three apps. By the
 * photo on screen or the match, one of them: an account id never travels. The API answers again
 * with 204, and 404 for a person the caller cannot see: neither says anything more.
 */
export async function blockPersonAction(input: {
  photoId?: string;
  matchId?: string;
}): Promise<{ ok: boolean }> {
  const photoId = input.photoId && UUID.test(input.photoId) ? input.photoId : undefined;
  const matchId = input.matchId && UUID.test(input.matchId) ? input.matchId : undefined;
  // One of them: both, or neither, is not a block the API would take.
  if ((photoId ? 1 : 0) + (matchId ? 1 : 0) !== 1) return { ok: false };
  try {
    await blockSwipePerson(photoId ? { photoId } : { matchId: matchId as string });
    return { ok: true };
  } catch {
    return { ok: false };
  }
}

export async function messagesAction(
  matchId: string,
  after?: string,
): Promise<{ ok: true; items: SwipeMessage[] } | { ok: false; gone: boolean }> {
  if (!UUID.test(matchId)) return { ok: false, gone: true };
  try {
    return { ok: true, items: await listSwipeMessages(matchId, after) };
  } catch (error) {
    return { ok: false, gone: isApiError(error) && error.status === 404 };
  }
}

export async function sendMessageAction(
  matchId: string,
  text: string,
): Promise<{ ok: true; message: SwipeMessage } | { ok: false; contactBlocked?: boolean }> {
  const clean = String(text ?? '').trim();
  if (!UUID.test(matchId) || !clean || clean.length > 1000) return { ok: false };
  try {
    return { ok: true, message: await sendSwipeMessage(matchId, clean) };
  } catch (error) {
    return { ok: false, contactBlocked: isApiError(error) && error.status === 400 };
  }
}

export async function unmatchAction(matchId: string, block: boolean): Promise<{ ok: boolean }> {
  if (!UUID.test(matchId)) return { ok: false };
  try {
    await (block ? blockSwipeMatch(matchId) : unmatchSwipe(matchId));
    return { ok: true };
  } catch {
    return { ok: false };
  }
}

/** A removal request from anyone, signed in or not (POST /swipe/takedown). */
export async function takedownAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const locale = localeOrDefault(formData.get('locale'));
  const t = await getTranslations({ locale, namespace: 'Swipe.takedown' });
  const email = String(formData.get('email') ?? '').trim();
  const photoRef = String(formData.get('photoRef') ?? '').trim();
  const reason = TAKEDOWN_REASONS.find((value) => value === formData.get('reason'));
  const details = String(formData.get('details') ?? '').trim();
  const values = { email, photoRef, reason: reason ?? '', details };

  if (!EMAIL.test(email) || email.length > 254) {
    return { status: 'error', fieldErrors: { email: t('emailInvalid') }, values };
  }
  if (!reason) return { status: 'error', fieldErrors: { reason: t('reasonNeeded') }, values };
  if (details.length < 10) {
    return { status: 'error', fieldErrors: { details: t('detailsShort') }, values };
  }
  try {
    await requestSwipeTakedown({
      email,
      photoRef: photoRef.slice(0, 40) || undefined,
      reason,
      details: details.slice(0, 2000),
      locale,
      website: String(formData.get('website') ?? '') || undefined,
    });
  } catch {
    return { status: 'error', message: t('error'), values };
  }
  return { status: 'success', message: t('sent') };
}
