import { describe, expect, it } from 'vitest';
import {
  decideIceRecovery,
  ICE_DISCONNECTED_GRACE_MS,
  ICE_NON_INITIATOR_DELAY_MS,
  ICE_RESTART_MAX,
} from './ice-recovery';

describe('decideIceRecovery', () => {
  it('clears recovery on connected and ignores neutral states', () => {
    expect(decideIceRecovery('connected', 0, true)).toEqual({ kind: 'connected' });
    expect(decideIceRecovery('connecting', 0, true)).toEqual({ kind: 'ignore' });
    expect(decideIceRecovery('new', 0, false)).toEqual({ kind: 'ignore' });
    expect(decideIceRecovery('closed', 0, false)).toEqual({ kind: 'ignore' });
  });

  it('tolerates disconnected briefly before scheduling an ICE restart', () => {
    expect(decideIceRecovery('disconnected', 0, true)).toEqual({
      kind: 'restart',
      delayMs: ICE_DISCONNECTED_GRACE_MS,
    });
    expect(decideIceRecovery('disconnected', 0, false)).toEqual({
      kind: 'restart',
      delayMs: ICE_DISCONNECTED_GRACE_MS + ICE_NON_INITIATOR_DELAY_MS,
    });
    expect(decideIceRecovery('disconnected', ICE_RESTART_MAX, true)).toEqual({
      kind: 'wait',
      delayMs: ICE_DISCONNECTED_GRACE_MS,
    });
  });

  it('restarts once on failed and gives up after the restart cap is reached', () => {
    expect(decideIceRecovery('failed', 0, true)).toEqual({ kind: 'restart', delayMs: 0 });
    expect(decideIceRecovery('failed', 0, false)).toEqual({
      kind: 'restart',
      delayMs: ICE_NON_INITIATOR_DELAY_MS,
    });
    expect(decideIceRecovery('failed', ICE_RESTART_MAX, true)).toEqual({ kind: 'give-up' });
    expect(decideIceRecovery('failed', ICE_RESTART_MAX, false)).toEqual({ kind: 'give-up' });
  });
});
