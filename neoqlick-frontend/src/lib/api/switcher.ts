import 'server-only';
import { cache } from 'react';
import { accountApps } from './auth';
import { getUnreadCounts } from './notifications';

/**
 * What a header reads once per request, whoever asks first: the apps the person uses and their
 * unread counts (`GET /auth/apps`, `GET /notifications/unread`). The bell, the switcher in the
 * header and the one in the drawer share one call each; React's `cache` is per request, so
 * nothing outlives it or reaches another person.
 */
export const appsOnce = cache(accountApps);
export const unreadOnce = cache(getUnreadCounts);
