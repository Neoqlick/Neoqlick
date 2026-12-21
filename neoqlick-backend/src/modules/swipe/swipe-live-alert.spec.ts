import { describe, expect, it } from 'vitest';
import {
  isLiveAlertReason,
  swipeLiveAlertEmail,
  type LiveAfterReport,
  type LiveAlertReason,
} from './swipe-emails.js';

const REASONS: LiveAlertReason[] = ['MINOR', 'NON_CONSENSUAL', 'STOLEN', 'ILLEGAL'];
const SITE = 'https://neoqlick.com';
const mail = (reason: LiveAlertReason, live: LiveAfterReport) =>
  swipeLiveAlertEmail('team@neoqlick.test', reason, 'report-1', SITE, live);

describe('the alert about a reported Live', () => {
  it('is sent at once for the four serious reasons only', () => {
    expect(REASONS.every(isLiveAlertReason)).toBe(true);
    for (const reason of ['HARASSMENT', 'SPAM', 'OTHER', 'toString']) {
      expect(isLiveAlertReason(reason)).toBe(false);
    }
  });

  it.each(REASONS)('speaks of a Live and never of a hidden photo (%s)', (reason) => {
    for (const live of ['ended', 'on-air', 'over'] as const) {
      const { subject, text, html } = mail(reason, live);
      expect(subject).toContain('Live');
      expect(text).toContain('report-1');
      expect(`${subject} ${text} ${html}`).not.toMatch(/photo|hidden already/i);
    }
  });

  it('says what happened to the Live and leads to where the team can act', () => {
    expect(mail('MINOR', 'ended').text).toContain('ended automatically');
    expect(mail('MINOR', 'over').text).toContain('already over');
    expect(mail('ILLEGAL', 'on-air').text).toContain('still on air');
    expect(mail('ILLEGAL', 'on-air').text).toContain(`${SITE}/es/admin/swipe?tab=lives`);
    expect(mail('MINOR', 'ended').text).not.toContain('tab=lives');
  });
});
