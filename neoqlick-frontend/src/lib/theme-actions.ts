'use server';

import { revalidatePath } from 'next/cache';
import { cookies } from 'next/headers';
import { isSecureCookieEnv } from '@/lib/auth/refresh';
import { parseTheme, THEME_COOKIE, themeCookieOptions } from '@/lib/theme';

/**
 * The System / Light / Dark control: keeps the choice in the host's cookie and renders every page
 * again, with or without JavaScript. `system` removes the cookie.
 */
export async function setThemeAction(formData: FormData): Promise<void> {
  const theme = parseTheme(formData.get('theme'));
  const jar = await cookies();
  if (theme === 'system') jar.delete(THEME_COOKIE);
  else jar.set(THEME_COOKIE, theme, themeCookieOptions(isSecureCookieEnv()));
  revalidatePath('/', 'layout');
}
