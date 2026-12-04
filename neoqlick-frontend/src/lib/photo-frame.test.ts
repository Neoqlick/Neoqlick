import { describe, expect, it } from 'vitest';
import { photoFrame } from './photo-frame';

describe('photoFrame', () => {
  it("takes the photo's own proportion, so the photo fills the frame with no bars", () => {
    expect(photoFrame(600, 800, '70dvh').aspectRatio).toBe('600 / 800');
    expect(photoFrame(800, 600, '70dvh').aspectRatio).toBe('800 / 600');
  });

  it('narrows a photo taller than the maximum height instead of framing it with bars', () => {
    expect(photoFrame(600, 800, '70dvh').width).toBe('min(100%, calc(70dvh * 600 / 800))');
    expect(photoFrame(1080, 1920, 'var(--x, 68dvh)').width).toBe(
      'min(100%, calc(var(--x, 68dvh) * 1080 / 1920))',
    );
  });
});
