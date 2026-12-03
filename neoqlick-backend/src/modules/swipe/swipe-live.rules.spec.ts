import { describe, expect, it } from 'vitest';
import { shouldEndLiveOnReport } from './swipe-live.rules.js';

const live = { status: 'LIVE', reviewedAt: null };
const none = { anyDismissed: false, reporterHadDismissed: false, reasonWasDismissed: false };

describe('shouldEndLiveOnReport', () => {
  it('ends at once for MINOR, and for a clean NON_CONSENSUAL', () => {
    expect(shouldEndLiveOnReport(live, 'MINOR', none)).toBe(true);
    expect(shouldEndLiveOnReport(live, 'NON_CONSENSUAL', none)).toBe(true);
  });

  it('does not end at once for NON_CONSENSUAL from a reporter with a dismissed report about this host', () => {
    const history = { ...none, reporterHadDismissed: true };
    expect(shouldEndLiveOnReport(live, 'NON_CONSENSUAL', history)).toBe(false);
    expect(shouldEndLiveOnReport(live, 'MINOR', history)).toBe(true);
  });

  it('never ends a reviewed or finished Live, or for another reason', () => {
    expect(shouldEndLiveOnReport({ ...live, reviewedAt: new Date() }, 'MINOR', none)).toBe(false);
    expect(shouldEndLiveOnReport({ ...live, status: 'ENDED' }, 'MINOR', none)).toBe(false);
    expect(shouldEndLiveOnReport(live, 'OTHER', none)).toBe(false);
  });
});
