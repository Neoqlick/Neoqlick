'use server';

import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import type { AppLocale } from '@/i18n/routing';
import { failedState } from '@/lib/actions';
import { adminError, decisionOf } from '@/lib/admin-decision';
import { isApiError } from '@/lib/api/errors';
import {
  actOnSwipeReport,
  approveSwipePhoto,
  decideSwipeTakedown,
  dismissSwipeReport,
  hideSwipePhoto,
  liftSwipeSuspension,
  rejectSwipePhoto,
  SWIPE_SUSPENSIONS,
  type SwipeSuspension,
} from '@/lib/api/swipe';
import {
  acceptAdminAppeal,
  addAdminNowCity,
  addAdminSocialInvite,
  confirmAdminReport,
  decideAdminHeldCase,
  endAdminLive,
  endAdminNow,
  hideAdminFlash,
  markAdminLiveReviewed,
  markAdminNowReviewed,
  markAdminReportAuthorities,
  openAdminTakedownCase,
  preserveAdminFlash,
  preserveAdminHeldCase,
  rejectAdminAppeal,
  releaseAdminFlash,
  removeAdminFlash,
  removeAdminSocialInvite,
  restoreAdminFlash,
  reviewAdminFlash,
  setAdminNowCityStage,
  setAdminSocialSwitch,
  type SocialFeature,
  type SocialStage,
} from '@/lib/api/swipe-social';
import type { FormState } from '@/lib/forms';
import { photoConflict } from '@/lib/swipe-admin';

async function run(
  locale: AppLocale,
  formData: FormData,
  call: () => Promise<unknown>,
  /** A 409 is one of the photo decisions' own refusals: each has its plain text. */
  conflicts = false,
): Promise<FormState> {
  try {
    await call();
  } catch (error) {
    if (conflicts && isApiError(error) && error.status === 409) {
      const t = await getTranslations({ locale, namespace: 'AdminSwipe.conflicts' });
      return { status: 'error', message: t(photoConflict(error.code)) };
    }
    return failedState(error, locale, formData);
  }
  revalidatePath(`/${locale}/admin/swipe`);
  const t = await getTranslations({ locale, namespace: 'AdminSwipe' });
  return { status: 'success', message: t('done') };
}

function text(formData: FormData, name: string): string | undefined {
  return String(formData.get(name) ?? '').trim() || undefined;
}

function suspension(formData: FormData): SwipeSuspension | null {
  const value = formData.get('suspend');
  return SWIPE_SUSPENSIONS.find((d) => d === value) ?? null;
}

export async function photoAction(
  locale: AppLocale,
  photoId: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const picked = await decisionOf(locale, formData, ['approve', 'hide', 'reject']);
  if (!picked.ok) return picked.state;
  const decision = picked.value;
  if (decision === 'approve') return run(locale, formData, () => approveSwipePhoto(photoId), true);
  if (decision === 'hide') return run(locale, formData, () => hideSwipePhoto(photoId), true);
  const t = await getTranslations({ locale, namespace: 'AdminSwipe' });
  const reason = text(formData, 'reason') ?? t('defaultRejectReason');
  return run(
    locale,
    formData,
    () => rejectSwipePhoto(photoId, reason.slice(0, 300), formData.get('block') === 'on'),
    true,
  );
}

export async function reportAction(
  locale: AppLocale,
  reportId: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const picked = await decisionOf(locale, formData, ['act', 'dismiss']);
  if (!picked.ok) return picked.state;
  if (picked.value === 'dismiss') {
    return run(locale, formData, () => dismissSwipeReport(reportId));
  }
  return run(locale, formData, () =>
    actOnSwipeReport(reportId, {
      removePhoto: formData.get('removePhoto') === 'on',
      removeFlash: formData.get('removeFlash') === 'on',
      blockImage: formData.get('blockImage') === 'on',
      suspend: suspension(formData),
    }),
  );
}

export async function takedownAction(
  locale: AppLocale,
  takedownId: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const picked = await decisionOf(locale, formData, ['remove', 'close']);
  if (!picked.ok) return picked.state;
  const remove = picked.value === 'remove';
  return run(locale, formData, () =>
    decideSwipeTakedown(takedownId, remove, text(formData, 'response')),
  );
}

export async function liftAction(
  locale: AppLocale,
  userId: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  return run(locale, formData, () => liftSwipeSuspension(userId));
}

const SOCIAL_FEATURES: readonly SocialFeature[] = ['FLASH', 'NOW', 'LIVE'];
const SOCIAL_STAGES: readonly SocialStage[] = ['OFF', 'TEAM', 'INVITED', 'EVERYONE'];

export async function socialSwitchAction(
  locale: AppLocale,
  feature: SocialFeature,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const stage = SOCIAL_STAGES.find((s) => s === formData.get('stage'));
  if (!SOCIAL_FEATURES.includes(feature) || !stage) {
    return { status: 'error', message: 'Invalid stage' };
  }
  return run(locale, formData, () => setAdminSocialSwitch(feature, stage));
}

export async function addInviteAction(
  locale: AppLocale,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const feature = SOCIAL_FEATURES.find((f) => f === formData.get('feature'));
  const email = text(formData, 'email');
  if (!feature || !email) return { status: 'error', message: 'Missing feature or email' };
  return run(locale, formData, () => addAdminSocialInvite({ feature, email }));
}

export async function removeInviteAction(
  locale: AppLocale,
  feature: SocialFeature,
  userId: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  return run(locale, formData, () => removeAdminSocialInvite(feature, userId));
}

export async function flashModAction(
  locale: AppLocale,
  flashId: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const picked = await decisionOf(locale, formData, [
    'reviewed',
    'hide',
    'restore',
    'release',
    'remove',
    'preserveOn',
    'preserveOff',
  ]);
  if (!picked.ok) return picked.state;
  const decision = picked.value;
  if (decision === 'reviewed') return run(locale, formData, () => reviewAdminFlash(flashId));
  if (decision === 'hide') return run(locale, formData, () => hideAdminFlash(flashId));
  if (decision === 'restore') return run(locale, formData, () => restoreAdminFlash(flashId));
  if (decision === 'release') return run(locale, formData, () => releaseAdminFlash(flashId));
  if (decision === 'preserveOn' || decision === 'preserveOff') {
    return run(locale, formData, () =>
      preserveAdminFlash(flashId, {
        on: decision === 'preserveOn',
        note: text(formData, 'note'),
      }),
    );
  }
  const t = await getTranslations({ locale, namespace: 'AdminSwipe' });
  const reason = text(formData, 'reason') ?? t('defaultRejectReason');
  return run(locale, formData, () =>
    removeAdminFlash(flashId, {
      reason: reason.slice(0, 300),
      blockImage: formData.get('blockImage') === 'on',
    }),
  );
}

export async function reportExtraAction(
  locale: AppLocale,
  reportId: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const picked = await decisionOf(locale, formData, ['confirm', 'authorities']);
  if (!picked.ok) return picked.state;
  if (picked.value === 'confirm') return run(locale, formData, () => confirmAdminReport(reportId));
  return run(locale, formData, () => markAdminReportAuthorities(reportId));
}

export async function takedownOpenCaseAction(
  locale: AppLocale,
  takedownId: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  return run(locale, formData, () => openAdminTakedownCase(takedownId));
}

export async function appealDecisionAction(
  locale: AppLocale,
  appealId: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const picked = await decisionOf(locale, formData, ['accept', 'reject']);
  if (!picked.ok) return picked.state;
  const answer = text(formData, 'answer') ?? '';
  if (picked.value === 'accept') {
    return run(locale, formData, () => acceptAdminAppeal(appealId, answer));
  }
  return run(locale, formData, () => rejectAdminAppeal(appealId, answer));
}

export async function heldCaseAction(
  locale: AppLocale,
  caseId: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const picked = await decisionOf(locale, formData, [
    'REMOVE',
    'NO_ACTION',
    'preserveOn',
    'preserveOff',
  ]);
  if (!picked.ok) return picked.state;
  const decision = picked.value;
  if (decision === 'preserveOn' || decision === 'preserveOff') {
    return run(locale, formData, () =>
      preserveAdminHeldCase(caseId, {
        on: decision === 'preserveOn',
        note: text(formData, 'note'),
      }),
    );
  }
  return run(locale, formData, () =>
    decideAdminHeldCase(caseId, {
      decision,
      blockImage: formData.get('blockImage') === 'on',
    }),
  );
}

export async function nowModAction(
  locale: AppLocale,
  availabilityId: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const picked = await decisionOf(locale, formData, ['reviewed', 'end']);
  if (!picked.ok) return picked.state;
  if (picked.value === 'reviewed') {
    return run(locale, formData, () => markAdminNowReviewed(availabilityId));
  }
  const reason = text(formData, 'reason')?.slice(0, 300);
  return run(locale, formData, () => endAdminNow(availabilityId, reason));
}

export async function nowCityStageAction(
  locale: AppLocale,
  cityId: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const stage = SOCIAL_STAGES.find((value) => value === formData.get('stage'));
  if (!stage) return { status: 'error', message: 'Invalid stage' };
  return run(locale, formData, () => setAdminNowCityStage(cityId, stage));
}

export async function addNowCityAction(
  locale: AppLocale,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const countryCode = text(formData, 'countryCode')?.toUpperCase();
  const name = text(formData, 'name');
  if (!countryCode || !name) return adminError(locale, 'invalidInput');
  return run(locale, formData, () => addAdminNowCity({ countryCode, name }));
}

export async function liveModAction(
  locale: AppLocale,
  streamId: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const picked = await decisionOf(locale, formData, ['reviewed', 'end']);
  if (!picked.ok) return picked.state;
  if (picked.value === 'reviewed') {
    return run(locale, formData, () => markAdminLiveReviewed(streamId));
  }
  const reason = text(formData, 'reason')?.slice(0, 300);
  return run(locale, formData, () => endAdminLive(streamId, reason));
}
