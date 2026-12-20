import { INDEXNOW_KEY_PATTERN } from '@/lib/indexnow-source';
import { webappForHost } from '@/lib/webapps';

/** The configured key, or nothing when it is unset or not a valid key (then there is no file). */
export function indexNowKey(
  raw: string | undefined = process.env.INDEXNOW_KEY,
): string | undefined {
  const value = raw?.trim();
  return value && INDEXNOW_KEY_PATTERN.test(value) ? value : undefined;
}

/**
 * The text of the key file `<file>` asked on `host`, or null (a 404): only the exact key, only on a
 * host whose pages are sent to IndexNow (Cruising's), and only while the key is set.
 */
export function indexNowKeyFile(
  file: string,
  host: string | null,
  key: string | undefined = indexNowKey(),
): string | null {
  if (!key || webappForHost(host) !== 'cruising') return null;
  return file === `${key}.txt` ? key : null;
}
