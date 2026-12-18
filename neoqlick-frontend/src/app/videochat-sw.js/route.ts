import { serviceWorkerResponse } from '@/lib/service-worker-response';

/** Videochat's service worker (`/videochat-sw.js`): its source with this build's id in the cache name. */
export const dynamic = 'force-dynamic';

export const GET = (): Promise<Response> => serviceWorkerResponse('videochat-sw-source.js');
