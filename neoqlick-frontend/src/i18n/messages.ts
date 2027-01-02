/** A message catalogue: nested objects of ICU strings. */
export type Messages = { [key: string]: string | Messages };

/**
 * What French, German, Italian and Portuguese translate: every namespace the portal, Cruising's
 * host, the account site, the video chat and Swipe show (their pages, the sign-in pages, the frame, the
 * errors and the forms), as top-level namespaces or `Namespace.part`. The rest of the catalogue is
 * English in those languages (`withFallback`); a test keeps these in step with en.json.
 */
export const TRANSLATED_NAMESPACES = [
  'Common',
  // A suspension's reason code, shown to the member in their language.
  'AdultReasons',
  'Error',
  'NotFound',
  'Validation',
  'Pagination',
  'Markdown',
  'Legal',
  'Metadata',
  'App',
  'AppSwitcher',
  'AppMenu',
  // The app host's bar, Create and Chats.
  'Shell',
  // The invitation to install Neoqlick, and the notice in the older installed apps.
  'Install',
  // The notification centre: the bell, the page of every app and the account host's settings.
  'Notifications',
  // The 1:1 video calls of Swipe and Cruising: the button, the ring, the call page, its settings.
  'Calls',
  'LocaleSwitcher',
  'Login',
  'TwoFactorLogin',
  'Register',
  'ForgotPassword',
  'ResetPassword',
  // The account site speaks the seven languages too.
  'Account',
  'AccountSite',
  'TwoFactor',
  'Passkeys',
  // Linked profiles: the account page, the row on Cruising's and Swipe's profile pages.
  'LinkedProfiles',
  'Sessions',
  'ConfirmEmail',
  // The video chat: its pages, rules, profile and push text.
  // The Flash composer: the camera, the editor and the share step.
  'FlashComposer',
  'Videochat',
  // Swipe: its pages, the tab bar, the rules, the profile and the push text (Swipe's legal texts live in src/content/legal/swipe-texts).
  'SwipeTabs',
  'Swipe',
  // The verification page the three 18+ apps share.
  'Verification',
  'Cruising',
  'CruisingSafety',
  'CruisingHealth',
  'CruisingHealthCenters',
  // The portal.
  'Neoqlick',
] as const;

/** Whether a value is a nested catalogue (a list, which `t.raw` reads whole, is not). */
function isCatalogue(value: unknown): value is Messages {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * `messages` over `fallback`, key by key: what `messages` lacks comes from `fallback`. A list (the
 * landing's features, the rules' sections) is one value: the language's own list replaces the
 * English one whole and stays a list, never an object with numbered keys.
 */
export function withFallback(messages: Messages, fallback: Messages): Messages {
  const merged: Messages = { ...fallback };
  for (const [key, value] of Object.entries(messages)) {
    const base = fallback[key];
    merged[key] = isCatalogue(value) && isCatalogue(base) ? withFallback(value, base) : value;
  }
  return merged;
}
