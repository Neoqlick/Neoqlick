import { describe, expect, it } from 'vitest';
import {
  decideIceRecovery,
  ICE_DISCONNECTED_GRACE_MS,
  ICE_RESTART_MAX,
  ICE_RESTART_TIMEOUT_MS,
} from './ice-recovery';

describe('decideIceRecovery', () => {
  it('clears recovery on connected and ignores neutral states', () => {
    expect(decideIceRecovery('connected', 0, true)).toEqual({ kind: 'connected' });
    expect(decideIceRecovery('connecting', 0, true)).toEqual({ kind: 'ignore' });
    expect(decideIceRecovery('new', 0, false)).toEqual({ kind: 'ignore' });
    expect(decideIceRecovery('closed', 0, false)).toEqual({ kind: 'ignore' });
  });

  it('the initiator tolerates disconnected briefly before one ICE restart', () => {
    expect(decideIceRecovery('disconnected', 0, true)).toEqual({
      kind: 'restart',
      delayMs: ICE_DISCONNECTED_GRACE_MS,
    });
    expect(decideIceRecovery('disconnected', ICE_RESTART_MAX, true)).toEqual({
      kind: 'wait',
      delayMs: ICE_DISCONNECTED_GRACE_MS,
    });
  });

  it('the initiator restarts once on failed and gives up after the cap', () => {
    expect(decideIceRecovery('failed', 0, true)).toEqual({ kind: 'restart', delayMs: 0 });
    expect(decideIceRecovery('failed', ICE_RESTART_MAX, true)).toEqual({ kind: 'give-up' });
  });

  it('the non-initiator never restarts: it waits for the initiator offer, then gives up', () => {
    for (const used of [0, ICE_RESTART_MAX]) {
      expect(decideIceRecovery('disconnected', used, false)).toEqual({
        kind: 'wait',
        delayMs: ICE_DISCONNECTED_GRACE_MS + ICE_RESTART_TIMEOUT_MS,
      });
      expect(decideIceRecovery('failed', used, false)).toEqual({
        kind: 'wait',
        delayMs: ICE_RESTART_TIMEOUT_MS,
      });
    }
  });
});
