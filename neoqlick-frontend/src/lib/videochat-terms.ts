/**
 * The version of the video chat's rules this website shows (the API's `VIDEOCHAT_TERMS_VERSION`).
 * Accepting sends this constant, never the API's: a page loaded before the change cannot accept
 * rules it did not show, and an API that still has the old version answers 409.
 */
export const VIDEOCHAT_TERMS_VERSION = '2026-12-04.1';
