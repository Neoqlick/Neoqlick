'use server';

import { revalidatePath } from 'next/cache';
import { routing } from '@/i18n/routing';
import { markAllNotificationsRead, markNotificationsRead } from '@/lib/api/notifications';
import { apiApp } from '@/lib/notifications';
import { entryIdSchema, scopeSchema, webappSchema } from '@/lib/notifications-input';
import { WEBAPPS } from '@/lib/webapps';

/**
 * The centre's two ways of marking entries read, for the pages of every app. The browser never
 * calls the API: these do, with the session. Every input is parsed with Zod.
 */

/** Every page of the apps shows the new counts (the bell in each layout too). */
function refresh(apps: readonly string[]): void {
  for (const locale of routing.locales) {
    for (const app of apps) revalidatePath(`/${locale}/${app}`, 'layout');
  }
}

/**
 * "Mark all as read" of an app's page: its own entries, or every app's when the page shows all of
 * them. A plain form action, so it works with JavaScript off (the page renders again afterwards).
 * `app` and `scope` are bound by the page, never read from the form.
 */
export async function markAllReadAction(
  app: string,
  scope: string,
  _formData: FormData,
): Promise<void> {
  const page = webappSchema.safeParse(app);
  const which = scopeSchema.safeParse(scope);
  if (!page.success || !which.success) return;
  try {
    await markAllNotificationsRead(which.data === 'all' ? undefined : apiApp(page.data));
  } catch {
    // The page renders again with what is still unread.
  }
  refresh(which.data === 'all' ? WEBAPPS : [page.data]);
}

/** Marks one entry read as the person opens it (a click on its link). */
export async function markEntryReadAction(id: string): Promise<{ ok: boolean }> {
  const parsed = entryIdSchema.safeParse(id);
  if (!parsed.success) return { ok: false };
  try {
    await markNotificationsRead([parsed.data]);
    return { ok: true };
  } catch {
    return { ok: false };
  }
}
