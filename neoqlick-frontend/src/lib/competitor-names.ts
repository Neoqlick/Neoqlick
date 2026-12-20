/**
 * The other chat and dating services the site never names. Ad networks reject a site that names
 * them (ExoClick turned down the video chat for an FAQ that compared it to one), and the owner
 * banned the two best known from every page, address and metadata. Pure: the message tests, the
 * supporting pages' tests and the browser tests share it.
 */
export const COMPETITORS =
  /\b(omegle|chatroulette|chatrandom|ome\.?tv|camsurf|chatspin|emerald ?chat|tinychat|bazoocam|coomeet|tinder|grindr|scruff|squirt\.org|cruisingmaps)\b/i;

/** The two the owner named: matched inside any word and with spaces between the letters. */
export const NEVER_NAMED = /omegle|chatroulette|chat ?roulette|o\s?m\s?e\s?g\s?l\s?e/i;

/** The first service a text names, or null. */
export function namedService(text: string): string | null {
  return COMPETITORS.exec(text)?.[0] ?? NEVER_NAMED.exec(text)?.[0] ?? null;
}
