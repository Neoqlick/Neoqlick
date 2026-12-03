/**
 * ExoClick ad zones of the video chat: Banner 300x250, in ExoClick's own iframe.
 * An empty ID shows nothing, so each zone turns on with the release that fills it in.
 */
export const VIDEOCHAT_AD_ZONES = {
  /** Room, while looking for someone (no partner video yet). */
  waiting: '6083476',
  /** Room, after "Stop": between conversations. */
  between: '6083482',
  /** Bottom of the landing. */
  pages: '6083484',
} as const;

export type VideochatAdZone = keyof typeof VIDEOCHAT_AD_ZONES;

/**
 * Swipe's zones, same format, own site in ExoClick (swipe.neoqlick.com). Empty
 * until the zones exist in ExoClick: an empty ID shows nothing.
 */
export const SWIPE_AD_ZONES = {
  /** Under the deck. */
  deck: '',
  /** Bottom of the landing and of the matches list. */
  pages: '',
} as const;

export type SwipeAdZone = keyof typeof SWIPE_AD_ZONES;

/** The banner's size: ExoClick's 300x250 zones. */
export const AD_FRAME_SIZE = { width: 300, height: 250 } as const;

/** ExoClick's own iframe invocation of a banner zone (a cross-origin document, see `AdZone`). */
export function exoclickFrameUrl(zoneId: string): string {
  return `https://a.magsrv.com/iframe.php?idzone=${encodeURIComponent(zoneId)}&size=${AD_FRAME_SIZE.width}x${AD_FRAME_SIZE.height}`;
}

/** The sandbox of an ad frame: no top navigation, no forms, no modals; popups only on a click. */
export const AD_FRAME_SANDBOX =
  'allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox';

/** Hosts ExoClick serves its frame and its content from: only `frame-src` of the hosts with ads. */
export const EXOCLICK_HOSTS = [
  'https://*.magsrv.com',
  'https://*.exoclick.com',
  'https://*.exosrv.com',
  'https://*.exdynsrv.com',
  'https://*.realsrv.com',
];
