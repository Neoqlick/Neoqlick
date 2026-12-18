import { serviceWorkerResponse } from '@/lib/service-worker-response';

/** Cruising's service worker (`/cruising-sw.js`): its source with this build's id in the cache name. */
export const dynamic = 'force-dynamic';

export const GET = (): Promise<Response> => serviceWorkerResponse('cruising-sw-source.js');
