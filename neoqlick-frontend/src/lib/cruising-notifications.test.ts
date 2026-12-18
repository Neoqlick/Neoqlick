import { describe, expect, it } from 'vitest';
import { NOTIFICATION_VIEWS, notificationView } from './cruising-notifications';

describe('Cruising notifications page views', () => {
  it('picks a view and falls back to all', () => {
    for (const view of NOTIFICATION_VIEWS) expect(notificationView(view)).toBe(view);
    expect(notificationView('winks')).toBe('winks');
    expect(notificationView('visitors')).toBe('visitors');
    expect(notificationView('other')).toBe('all');
    expect(notificationView(undefined)).toBe('all');
  });
});
