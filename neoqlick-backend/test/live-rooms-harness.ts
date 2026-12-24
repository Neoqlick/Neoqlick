/**
 * A room API (`RoomServiceClient`) for the specs that need a Live but do not test LiveKit: every Live
 * runs on the SFU, so without it no Live starts. The environment is validated when the application
 * module is imported, so this file is imported before it. The budget is large enough for the Lives a
 * spec leaves on air; the capacity has its own specs.
 */
process.env.LIVEKIT_URL = 'http://livekit.test:7880';
process.env.LIVEKIT_PUBLIC_URL = 'wss://rtc.test';
process.env.LIVEKIT_API_KEY = 'e2e-livekit-key';
process.env.LIVEKIT_API_SECRET = 'e2e-livekit-secret-e2e-livekit-secret';
process.env.SFU_IDENTITY_KEY = 'e2e-sfu-identity-key-e2e-sfu-identity-key';
process.env.SFU_BUDGET_UNITS = '4000';

/** Plain functions, not mocks: `vi.restoreAllMocks()` in a spec must not empty them. */
export const liveRooms = {
  createRoom: () => Promise.resolve({ sid: 'RM_1', creationTime: 1_000n }),
  deleteRoom: () => Promise.resolve(),
  removeParticipant: () => Promise.resolve(),
  updateParticipant: () => Promise.resolve(),
  listRooms: () => Promise.resolve([]),
  listParticipants: () => Promise.resolve([]),
};
