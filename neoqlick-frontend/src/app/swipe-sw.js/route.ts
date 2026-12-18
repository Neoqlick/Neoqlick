import { serviceWorkerResponse } from '@/lib/service-worker-response';

/** Swipe's service worker (`/swipe-sw.js`): its source with this build's id in the cache name. */
export const dynamic = 'force-dynamic';

export const GET = (): Promise<Response> => serviceWorkerResponse('swipe-sw-source.js');
