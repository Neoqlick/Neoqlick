/**
 * The version of Swipe's rules and terms this website shows (the API's `SWIPE_TERMS_VERSION`).
 * Accepting sends this constant, never the API's: a page loaded before the change cannot accept
 * rules it did not show, and an API that still has the old version answers 409.
 */
export const SWIPE_TERMS_VERSION = '2026-12-01.2';
