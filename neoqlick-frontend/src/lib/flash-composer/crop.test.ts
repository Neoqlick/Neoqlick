import { describe, expect, it } from 'vitest';
import { snapFlashCrop } from './crop';

describe('the crop the server cuts', () => {
  it('is the whole picture when it is already 9:16', () => {
    expect(snapFlashCrop(1080, 1920)).toEqual({ left: 0, top: 0, width: 1080, height: 1920 });
  });

  it('is the largest 9:16 box, centred, on a 4:3 photo', () => {
    // k = floor(min(4000/9, 3000/16)) = 187, so 1683 x 2992, centred: 4 px from the top.
    expect(snapFlashCrop(4000, 3000)).toEqual({
      left: 1159,
      top: 4,
      width: 1683,
      height: 2992,
    });
  });

  it('follows the crop the person chose, moved back inside the picture', () => {
    const rect = snapFlashCrop(2000, 2000, { x: 0.8, y: 0, w: 0.2, h: 1 })!;
    expect(rect.left + rect.width).toBeLessThanOrEqual(2000);
    expect(rect.top + rect.height).toBeLessThanOrEqual(2000);
    expect(rect.width * 16).toBe(rect.height * 9);
  });

  it('is undefined under the API minimum (306 by 544)', () => {
    expect(snapFlashCrop(305, 600)).toBeUndefined();
    expect(snapFlashCrop(400, 543)).toBeUndefined();
    expect(snapFlashCrop(306, 544)).toEqual({ left: 0, top: 0, width: 306, height: 544 });
  });

  it('is undefined for a crop with nothing in it', () => {
    expect(snapFlashCrop(1000, 2000, { x: 0.5, y: 0.5, w: 0, h: 0 })).toBeUndefined();
  });
});
