import { callEventsRoute } from '@/lib/calls-stream';

/** This app's call events (the app is this route's folder, never a parameter of the browser). */
export const GET = callEventsRoute('cruising');
