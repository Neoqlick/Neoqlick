import { serviceWorkerResponse } from '@/lib/service-worker-response';

/** The app host's service worker (`/app-sw.js`), the one of the three apps there. */
export const dynamic = 'force-dynamic';

export const GET = (): Promise<Response> => serviceWorkerResponse('app-sw-source.js', 'shell');
