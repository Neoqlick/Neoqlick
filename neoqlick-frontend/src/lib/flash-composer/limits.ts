/**
 * The numbers of the Flash composer and where each comes from. The API's own limits are above
 * every one of ours, so a request that passes here is never refused for its size.
 */

/** The longest side of the photo the browser sends (the spec: the camera and the gallery alike). */
export const PHOTO_LONG_SIDE = 2560;
/** A very wide or tall picture may keep a longer side, up to this, so its short side stays croppable. */
export const PHOTO_LONG_SIDE_GUARD = 4096;
/** The photo part: at most this many bytes (the API takes 10,485,760). */
export const PHOTO_MAX_BYTES = 6_000_000;
/** The whole body of the upload: the route refuses more (413) and Nginx allows more. */
export const BODY_MAX_BYTES = 12_000_000;
/** The API's smallest Flash and its 9:16 shape. */
export const FLASH_MIN_WIDTH = 306;
export const FLASH_MIN_HEIGHT = 544;
/** The camera's JPEG quality, then the steps down while the photo is over its budget. */
export const JPEG_QUALITIES = [0.92, 0.86, 0.8] as const;
/** The alt text: up to this many characters (code points). */
export const ALT_TEXT_MAX = 200;
/** Flashes live at once (the API's limit). */
export const MAX_LIVE_FLASHES = 3;
/** A photo file above this is refused before it is read (a panorama of a phone is far smaller). */
export const PICK_MAX_BYTES = 40_000_000;
/** The camera gives up waiting for the first frame after this long. */
export const CAMERA_START_MS = 10_000;
/** The lost-answer check looks for a Flash that ends 24 hours after the press, give or take this. */
export const PUBLISHED_SKEW_MS = 60_000;
/** The second look at `mine` after a lost answer. */
export const RECHECK_MS = 20_000;
