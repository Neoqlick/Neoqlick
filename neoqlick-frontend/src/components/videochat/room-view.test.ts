import { describe, expect, it } from 'vitest';
import { roomView, type RoomPhase } from './room-view';

const PHASES: RoomPhase[] = [
  'idle',
  'starting',
  'searching',
  'calling',
  'connecting',
  'connected',
  'stopped',
  'group',
  'closed',
];

describe('what the video chat room shows', () => {
  it('shows only the start panel before the camera is on', () => {
    for (const phase of PHASES) expect(roomView(phase, false).live).toBe(false);
    expect(roomView('idle', false)).toEqual({ live: false, startPanel: true });
  });

  it('brings the controls, the chat and the self view with the camera', () => {
    for (const phase of [
      'starting',
      'searching',
      'calling',
      'connecting',
      'connected',
      'stopped',
    ]) {
      expect(roomView(phase as RoomPhase, true)).toEqual({ live: true, startPanel: false });
    }
  });

  it('goes back to the start panel (to reconnect) when the connection is gone for good', () => {
    expect(roomView('closed', true)).toEqual({ live: false, startPanel: true });
  });
});
