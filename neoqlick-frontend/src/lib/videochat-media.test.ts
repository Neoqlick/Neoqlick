import { describe, expect, it } from 'vitest';
import { callProfile } from './call-media';
import { groupProfile } from './videochat-media';

describe('what a person sends', () => {
  it('a 1:1 call is one simulcast picture of at most 640x480 at 800 kbps, 500 on a phone, with a mono voice', () => {
    const desktop = callProfile(false);
    expect(desktop.encoding).toEqual({ maxBitrate: 800_000, maxFramerate: 24 });
    expect(callProfile(true).encoding).toEqual({ maxBitrate: 500_000, maxFramerate: 24 });
    // The longest side of the top layer: 640x480 at most, whatever the camera opened at.
    expect(desktop.topHeight).toBe(640);
    expect(desktop.layers).toHaveLength(1);
    expect(Math.max(...desktop.layers.map((layer) => layer.width))).toBeLessThan(640);
    expect(desktop.audio).toMatchObject({ dtx: true, red: false });
  });

  it('a group sends 360p at 15 fps and 300 kbps, with a smaller layer for the tiles that need less', () => {
    const group = groupProfile();
    // The longest side: 480x360, the 360p of a 4:3 camera.
    expect(group.topHeight).toBe(480);
    expect(group.encoding).toEqual({ maxBitrate: 300_000, maxFramerate: 15 });
    expect(group.layers.length).toBeGreaterThanOrEqual(1);
    for (const layer of group.layers) {
      expect(layer.height).toBeLessThan(360);
      expect(layer.maxBitrate).toBeLessThan(300_000);
      expect(layer.maxFramerate).toBeLessThanOrEqual(15);
    }
    expect(group.audio).toMatchObject({ dtx: true, red: false });
  });
});
