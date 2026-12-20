'use server';

import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { routing, type AppLocale } from '@/i18n/routing';
import { failedState } from '@/lib/actions';
import { decisionOf } from '@/lib/admin-decision';
import { approveCruisingSpot, rejectCruisingSpot } from '@/lib/api/cruising';
import {
  applyOsmVenue,
  bulkOsmVenues,
  editOsmSpot,
  keepOsmVenue,
  resolveOsmVenue,
  startOsmRun,
} from '@/lib/api/cruising-osm';
import { LIMITS, parseSpotForm } from '@/lib/cruising';
import {
  OSM_COUNTRIES,
  OSM_REASON_MIN,
  osmErrorKey,
  parseApplyFields,
  parseBulk,
  readShown,
  refusalKey,
  type BulkRefusal,
  emptiedDescription,
  emptiedRequired,
  unchangedFields,
} from '@/lib/osm-admin';
import type { FormState } from '@/lib/forms';

/** The team's decisions on the OpenStreetMap import. Every call is the API's: it checks the role. */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What changed is shown again: the panel's pages, and the public ones when a spot's status moved. */
function refresh(locale: AppLocale, publicToo: boolean): void {
  revalidatePath(`/${locale}/admin/cruising/osm`, 'layout');
  if (publicToo) for (const each of routing.locales) revalidatePath(`/${each}/cruising`, 'layout');
}

/** A refusal in plain words when the API's code has some, else the generic failure. */
async function refused(error: unknown, locale: AppLocale, formData: FormData): Promise<FormState> {
  const key = osmErrorKey(error);
  if (!key) return failedState(error, locale, formData);
  const t = await getTranslations({ locale, namespace: 'AdminCruisingOsm.errors' });
  return { status: 'error', message: t(key) };
}

async function done(locale: AppLocale, message: string, publicToo = false): Promise<FormState> {
  refresh(locale, publicToo);
  return { status: 'success', message };
}

/** Queues an import run for a country (dry run, force and accept-shrink as ticked). */
export async function startRunAction(
  locale: AppLocale,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const t = await getTranslations({ locale, namespace: 'AdminCruisingOsm' });
  const countryCode = OSM_COUNTRIES.find((code) => code === formData.get('countryCode'));
  if (!countryCode) {
    return { status: 'error', fieldErrors: { countryCode: t('runs.chooseCountry') } };
  }
  const input = {
    countryCode,
    dryRun: formData.get('dryRun') === 'on',
    force: formData.get('force') === 'on',
    acceptShrink: formData.get('acceptShrink') === 'on',
  };
  if (input.dryRun && input.acceptShrink) {
    return { status: 'error', message: t('errors.dryRunShrink') };
  }
  try {
    await startOsmRun(input);
  } catch (error) {
    return refused(error, locale, formData);
  }
  return done(locale, input.dryRun ? t('runs.queuedDry') : t('runs.queued'));
}

/** Decides a possible duplicate: merge into the spot it matches, skip it or create a new spot. */
export async function resolveAction(
  locale: AppLocale,
  venueId: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const picked = await decisionOf(locale, formData, ['merge', 'skip', 'create']);
  if (!picked.ok) return picked.state;
  if (!UUID.test(venueId)) return { status: 'error' };
  try {
    await resolveOsmVenue(venueId, picked.value);
  } catch (error) {
    return refused(error, locale, formData);
  }
  const t = await getTranslations({ locale, namespace: 'AdminCruisingOsm' });
  return done(locale, t(`resolved.${picked.value}`));
}

/** Takes the chosen OpenStreetMap values of a flagged change (or lifts the flag: `keep`). */
export async function changeAction(
  locale: AppLocale,
  venueId: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const picked = await decisionOf(locale, formData, ['apply', 'keep']);
  if (!picked.ok) return picked.state;
  if (!UUID.test(venueId)) return { status: 'error' };
  const t = await getTranslations({ locale, namespace: 'AdminCruisingOsm' });
  try {
    if (picked.value === 'keep') {
      await keepOsmVenue(venueId);
    } else {
      const fields = parseApplyFields(formData.getAll('fields'));
      if (fields.length === 0) {
        return { status: 'error', message: t('errors.pickFields') };
      }
      await applyOsmVenue(venueId, fields);
    }
  } catch (error) {
    return refused(error, locale, formData);
  }
  return done(locale, picked.value === 'keep' ? t('kept') : t('applied'), true);
}

/** Publishes or rejects (with a reason) one imported spot: the existing approval and rejection. */
export async function spotDecisionAction(
  locale: AppLocale,
  spotId: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const picked = await decisionOf(locale, formData, ['approve', 'reject']);
  if (!picked.ok) return picked.state;
  if (!UUID.test(spotId)) return { status: 'error' };
  const t = await getTranslations({ locale, namespace: 'AdminCruisingOsm' });
  try {
    if (picked.value === 'approve') {
      await approveCruisingSpot(spotId);
    } else {
      const reason = String(formData.get('reason') ?? '').trim();
      if ([...reason].length < OSM_REASON_MIN) {
        return {
          status: 'error',
          fieldErrors: { reason: t('errors.reasonNeeded') },
          values: { reason },
        };
      }
      await rejectCruisingSpot(spotId, reason.slice(0, LIMITS.rejectReason));
    }
  } catch (error) {
    return refused(error, locale, formData);
  }
  return done(locale, picked.value === 'approve' ? t('published') : t('rejected'), true);
}

/** The team's correction of an imported spot, or hiding the venue's website for good. */
export async function editSpotAction(
  locale: AppLocale,
  spotId: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  if (!UUID.test(spotId)) return { status: 'error' };
  const t = await getTranslations({ locale, namespace: 'AdminCruisingOsm' });
  if (formData.get('hideWebsite') === '1') {
    try {
      await editOsmSpot(spotId, { website: null });
    } catch (error) {
      return refused(error, locale, formData);
    }
    return done(locale, t('websiteHidden'), true);
  }
  const ts = await getTranslations({ locale, namespace: 'Cruising.spotForm' });
  const parsed = parseSpotForm(formData, true);
  const { values } = parsed;
  // Only what the person changed from what the page showed is sent, so a save that changes
  // nothing writes nothing (no new content date, no moved anchor, no audit entry).
  const shown = readShown(formData.get('shown'));
  const same = shown ? unchangedFields(values, shown) : new Set<string>();
  const keep = <T extends object>(row: T) =>
    Object.fromEntries(Object.entries(row).filter(([key]) => !same.has(key))) as Partial<T>;
  const errors = keep(parsed.errors);
  // A field the page showed with a value and that is now empty is not "left alone": it is missing.
  // The partial read skipped it, so the whole read gives the error of its own field.
  if (shown) {
    const whole = parseSpotForm(formData).errors;
    for (const field of emptiedRequired(values, shown)) {
      const key = whole[field];
      if (key) errors[field] = key;
    }
  }
  const data = keep(parsed.data);
  // An emptied description is sent as empty (the partial read leaves an empty field out). The API
  // takes it for a spot the import created and refuses it for a merged one; that refusal is shown.
  if (shown && emptiedDescription(values, shown)) data.description = '';
  if (Object.keys(errors).length === 0 && Object.keys(data).length === 0) {
    return { status: 'error', message: t('nothingToSave') };
  }
  if (Object.keys(errors).length > 0) {
    return {
      status: 'error',
      fieldErrors: Object.fromEntries(
        Object.entries(errors).map(([field, key]) => [field, ts(`errors.${key!}`)]),
      ),
      values,
    };
  }
  try {
    await editOsmSpot(spotId, data as Record<string, string | number | string[] | null>);
  } catch (error) {
    return refused(error, locale, formData);
  }
  return done(locale, t('edited'), true);
}

/** Approves, rejects or keeps up to 50 ticked rows; the API refuses what is flagged, row by row. */
export async function bulkAction(
  locale: AppLocale,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const t = await getTranslations({ locale, namespace: 'AdminCruisingOsm' });
  const request = parseBulk(formData);
  if (!request.ok) {
    return { status: 'error', message: t(`bulk.errors.${request.error}`) };
  }
  let result;
  try {
    result = await bulkOsmVenues({
      action: request.action,
      ids: request.ids,
      ...(request.reason ? { reason: request.reason } : {}),
    });
  } catch (error) {
    return refused(error, locale, formData);
  }
  refresh(locale, request.action !== 'keep');
  const reasons = new Map<BulkRefusal, number>();
  for (const row of result.refused) {
    const key = refusalKey(row.reason);
    reasons.set(key, (reasons.get(key) ?? 0) + 1);
  }
  const because = [...reasons]
    .map(([key, count]) => `${count} ${t(`bulk.refusal.${key}`)}`)
    .join('; ');
  const message =
    result.refused.length === 0
      ? t('bulk.done', { count: result.done.length })
      : t('bulk.partly', {
          done: result.done.length,
          refused: result.refused.length,
          because,
        });
  return { status: result.done.length > 0 ? 'success' : 'error', message };
}
