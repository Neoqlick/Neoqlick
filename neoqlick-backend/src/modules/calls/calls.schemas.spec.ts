import { describe, expect, it } from 'vitest';
import {
  CALL_REPORT_REASONS,
  callAppQuerySchema,
  callIdParamSchema,
  callReportSchema,
  startCallSchema,
} from './calls.schemas.js';

const ID = '3f2b8c1e-9d4a-4b7e-8a61-5c0d2e9f7a10';

describe('the bodies of the call routes', () => {
  it('takes exactly one target, in the app it belongs to', () => {
    expect(startCallSchema.safeParse({ app: 'SWIPE', matchId: ID }).success).toBe(true);
    expect(startCallSchema.safeParse({ app: 'CRUISING', conversationId: ID }).success).toBe(true);
    const refused: string[] = [];
    for (const body of [
      { app: 'SWIPE', conversationId: ID },
      { app: 'CRUISING', matchId: ID },
      { app: 'SWIPE', matchId: ID, conversationId: ID },
      { app: 'VIDEOCHAT', matchId: ID },
      { app: 'SWIPE', matchId: 'x' },
      { app: 'SWIPE' },
      {},
    ]) {
      if (startCallSchema.safeParse(body).success) refused.push(JSON.stringify(body));
    }
    expect(refused).toEqual([]);
  });

  it('checks the id of the route as a uuid, before any row is touched', () => {
    expect(callIdParamSchema.safeParse({ id: ID }).success).toBe(true);
    expect(callIdParamSchema.safeParse({ id: '1; DROP' }).success).toBe(false);
  });

  it('takes the app of the stream and of the current call, and only a call app', () => {
    expect(callAppQuerySchema.safeParse({ app: 'CRUISING' }).success).toBe(true);
    expect(callAppQuerySchema.safeParse({ app: 'VIDEOCHAT' }).success).toBe(false);
    expect(callAppQuerySchema.safeParse({}).success).toBe(false);
  });

  it('takes a report with a reason, optional details and an optional block, and nothing else', () => {
    expect(callReportSchema.safeParse({ reason: 'SPAM' }).success).toBe(true);
    expect(callReportSchema.safeParse({ reason: 'MINOR', details: 'x', block: true }).success).toBe(
      true,
    );
    expect(callReportSchema.safeParse({ reason: 'STOLEN' }).success).toBe(false);
    expect(callReportSchema.safeParse({ reason: 'SPAM', extra: 1 }).success).toBe(false);
    expect(callReportSchema.safeParse({ reason: 'SPAM', details: 'x'.repeat(1001) }).success).toBe(
      false,
    );
  });

  it("leaves DANGER to Cruising's report and keeps every other reason in both", () => {
    expect(CALL_REPORT_REASONS.CRUISING).toContain('DANGER');
    expect(CALL_REPORT_REASONS.SWIPE).not.toContain('DANGER');
    for (const reason of CALL_REPORT_REASONS.SWIPE) {
      expect(CALL_REPORT_REASONS.CRUISING).toContain(reason);
    }
  });
});
