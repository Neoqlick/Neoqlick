/**
 * The version of the consent text shown with the verification photo (the API's
 * `VERIFICATION_CONSENT_VERSION`; a test keeps them equal). Bump both when the text changes.
 */
export const VERIFICATION_CONSENT_VERSION = '2026-12-19.1';

/** The apps that show the verification page, with the route of the member's own photo. */
export const VERIFICATION_PHOTO_ROUTE = {
  SWIPE: 'swipe/img/verification',
  CRUISING: 'cruising/verification-photo',
  VIDEOCHAT: 'videochat/verification-photo',
} as const;

export type VerificationErrorKey =
  | 'noFile'
  | 'tooBig'
  | 'consentMissing'
  | 'notImage'
  | 'photoRefused'
  | 'photoAlreadyUsed'
  | 'notAllowed'
  | 'rulesFirst'
  | 'alreadyVerified'
  | 'conflict'
  | 'tooLarge'
  | 'tooManyToday'
  | 'error';

/**
 * The text key of an API refusal of the upload: its status, its machine code where it has one and
 * (only where the API has no code) the start of its detail.
 */
export function uploadErrorKey(error: {
  status: number;
  code?: string | undefined;
  detail?: string | undefined;
}): VerificationErrorKey {
  const detail = error.detail ?? '';
  switch (error.status) {
    case 400:
      if (error.code === 'CONSENT_REQUIRED') return 'consentMissing';
      if (error.code === 'PHOTO_REFUSED') return 'photoRefused';
      if (error.code === 'PHOTO_ALREADY_USED') return 'photoAlreadyUsed';
      return 'notImage';
    case 403:
      return 'notAllowed';
    case 409:
      if (/accept the rules|confirm your age/i.test(detail)) return 'rulesFirst';
      if (/verified already/i.test(detail)) return 'alreadyVerified';
      return 'conflict';
    case 413:
      return 'tooLarge';
    case 429:
      return 'tooManyToday';
    default:
      return 'error';
  }
}
