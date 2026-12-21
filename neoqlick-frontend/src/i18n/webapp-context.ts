'use client';

import { createContext, useContext } from 'react';

/**
 * The web app (or `admin`) whose own host is serving the page. Null when the page is an app's but
 * the host is not that app's own (the app host): addresses keep the app's folder there. Undefined
 * where no layout provides it.
 */
export const WebappContext = createContext<string | null | undefined>(undefined);

/** Whether the app of this page is on its own host, with its short addresses (`/ana_88`, `/ws`). */
export function useOwnHost(): boolean {
  return useContext(WebappContext) !== null;
}
