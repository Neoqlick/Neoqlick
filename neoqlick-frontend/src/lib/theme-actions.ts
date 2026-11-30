'use server';

import { cookies } from 'next/headers';
import { isSecureCookieEnv } from '@/lib/auth/refresh';
import { parseTheme, THEME_COOKIE, themeCookieOptions } from '@/lib/theme';

/**
 * The System / Light / Dark control: keeps the choice in the host's cookie. Setting a cookie in a
 * Server Action already renders the page again (no `revalidatePath`: it would also drop the
 * shared data cache from an anonymous request). Works with or without JavaScript. `system`
 * removes the cookie.
 */
export async function setThemeAction(formData: FormData): Promise<void> {
  const theme = parseTheme(formData.get('theme'));
  const jar = await cookies();
  if (theme === 'system') jar.delete(THEME_COOKIE);
  else jar.set(THEME_COOKIE, theme, themeCookieOptions(isSecureCookieEnv()));
}
