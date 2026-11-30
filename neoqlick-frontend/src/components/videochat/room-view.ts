/**
 * What the video chat room shows (architecture 10.5.1, point 5): before the camera is on, only
 * the start panel (with the notices and invitations that must stay answerable); the call
 * controls, reactions, chat and the self view come with the camera.
 */
export type RoomPhase =
  | 'idle'
  | 'starting'
  | 'searching'
  | 'calling'
  | 'connecting'
  | 'connected'
  | 'stopped'
  | 'group'
  | 'closed';

export type RoomView = {
  /** The camera is on and the room is in use: controls, reactions, chat, self view. */
  live: boolean;
  /** The start panel (or "Reconnect") is what the stage shows. */
  startPanel: boolean;
};

/**
 * `hasCamera` is true once the camera and microphone were given. A closed connection (the
 * network is gone for good) goes back to the start panel with "Reconnect".
 */
export function roomView(phase: RoomPhase, hasCamera: boolean): RoomView {
  const startPanel = phase === 'idle' || phase === 'closed';
  return { live: hasCamera && !startPanel, startPanel };
}
