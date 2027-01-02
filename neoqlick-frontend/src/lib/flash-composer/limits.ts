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

/** The overlay is drawn at this size, over the cropped 9:16 frame (the API's own working size). */
export const OVERLAY_WIDTH = 1080;
export const OVERLAY_HEIGHT = 1920;
/** The overlay part: at most this many bytes (3.5 MiB; the API takes 4 MiB). */
export const OVERLAY_MAX_BYTES = 3_670_016;
/** The API refuses an overlay with more than this share of pixels at alpha 128 or more. */
export const COVERAGE_API_PERCENT = 35;
/** The website stops two points under it: the server resizes the overlay and counts again. */
export const COVERAGE_LIMIT_PERCENT = 33;
/** A pixel counts as covered from this 8-bit alpha, as the API counts it. */
export const COVERED_ALPHA = 128;
/** The live meter draws at half the final size; the check at Share at the full one. */
export const METER_WIDTH = 540;
/** Text boxes: the API's `texts` limits, and the most elements of all kinds on one Flash. */
export const MAX_TEXT_BOXES = 10;
export const MAX_ELEMENTS = 30;
export const TEXT_MAX = 200;
/** The interactive stickers: the API's limits (4 of poll, question and slider, and 3 mentions). */
export const MAX_INTERACTIVE = 4;
export const MAX_MENTIONS = 3;
export const PROMPT_MAX = 80;
export const OPTION_MAX = 24;
/** The most characters of an answer to a question (the API's). */
export const ANSWER_MAX = 200;
/** The range of an element's scale: the API's range for a sticker. */
export const SCALE_MIN = 0.25;
export const SCALE_MAX = 4;
/** Steps of undo for the whole editor: the elements and the strokes, in one history. */
export const UNDO_STEPS = 100;
/** Keyboard presses on one element in one way within this time are one undo step. */
export const COALESCE_MS = 800;
/** How long the overlay waits for its fonts before it draws with what it has. */
export const FONT_WAIT_MS = 3000;
/** A picture holds at most this many strokes and points (the layer is replayed from them). */
export const MAX_STROKES = 200;
export const MAX_DRAWING_POINTS = 40_000;
/** While one stroke is drawn, at most this many points are taken; the rest are ignored. */
export const MAX_STROKE_POINTS = 3000;
/** A point closer than this (in px of the 1080 frame) to the last one is dropped. */
export const MIN_POINT_GAP = 2;
/** On release a stroke is simplified within this distance (px of the 1080 frame). */
export const SIMPLIFY_TOLERANCE = 0.75;
/** The highlighter's opacity. */
export const HIGHLIGHTER_ALPHA = 0.4;
