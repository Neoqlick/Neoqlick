import { describe, expect, it } from 'vitest';
import { hasWork } from './dirty';

describe('when leaving the composer needs a question', () => {
  it('never at the camera, always once there is a photo', () => {
    expect(hasWork('camera')).toBe(false);
    expect(hasWork('editor')).toBe(true);
    expect(hasWork('share')).toBe(true);
  });
});
