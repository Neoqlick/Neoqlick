/**
 * The versions of the rules Swipe and Videochat ask people to accept (Cruising's is configured).
 * Bump one to ask everyone to accept the rules again. Kept here so the modules that only need to
 * know whether a person is up to date (the notification centre, the adult checks) do not import an
 * app's schemas.
 */
export const SWIPE_TERMS_VERSION = '2026-12-19.1';
export const VIDEOCHAT_TERMS_VERSION = '2026-12-04.1';

/**
 * The version of the consent text shown when a verification photo is sent (a full-body photo
 * without clothes). The website keeps the same constant; a test keeps them equal.
 */
export const VERIFICATION_CONSENT_VERSION = '2026-12-19.1';
