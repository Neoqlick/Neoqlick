import { describe, expect, it } from 'vitest';
import {
  isLiveAlertReason,
  swipeLiveAlertEmail,
  swipeLiveCommentAlertEmail,
  type LiveAfterReport,
  type LiveAlertReason,
} from './swipe-emails.js';

const REASONS: LiveAlertReason[] = ['MINOR', 'NON_CONSENSUAL', 'STOLEN', 'ILLEGAL'];
const URLS = { site: 'https://neoqlick.com', admin: 'https://admin.neoqlick.com' };
const mail = (reason: LiveAlertReason, live: LiveAfterReport) =>
  swipeLiveAlertEmail('team@neoqlick.test', reason, 'report-1', URLS, live);

describe('the alert about a reported comment of a Live', () => {
  it.each(REASONS)('is about the comment and never asks to end the Live (%s)', (reason) => {
    const { subject, text, html } = swipeLiveCommentAlertEmail(
      'team@neoqlick.test',
      reason,
      'report-1',
      URLS,
    );
    expect(subject).toMatch(/comment/i);
    expect(text).toContain('A comment in a Live');
    expect(text).toContain('not about the Live or its host');
    expect(text).toContain('report-1');
    expect(text).toContain(`${URLS.admin}/es/swipe?tab=reports`);
    expect(`${subject} ${text} ${html}`).not.toMatch(/tab=lives|end it|on air|photo/i);
  });
});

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
    expect(mail('ILLEGAL', 'on-air').text).toContain(`${URLS.admin}/es/swipe?tab=lives`);
    for (const live of ['ended', 'over'] as const) {
      expect(mail('MINOR', live).text).toContain(`${URLS.admin}/es/swipe?tab=reports`);
    }
  });
});
