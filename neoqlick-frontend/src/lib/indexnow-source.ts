/**
 * No imports: `next.config.ts` reads this file, where the `@/` alias does not exist.
 *
 * What an IndexNow key may be: 8 to 128 hexadecimal characters (the API's `INDEXNOW_KEY` rule).
 */
export const INDEXNOW_KEY_PATTERN = /^[0-9a-fA-F]{8,128}$/;

/**
 * The address of a key file on any host, as the rewrite in `next.config.ts` matches it:
 * `/<8 to 128 hex>.txt`, nothing else. Everything else under `/*.txt` stays as it was.
 */
export const INDEXNOW_FILE_SOURCE = '/:file([0-9a-fA-F]{8,128}\\.txt)';
