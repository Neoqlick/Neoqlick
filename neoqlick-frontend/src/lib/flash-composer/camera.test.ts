import { describe, expect, it } from 'vitest';
import {
  cameraAvailable,
  cameraCase,
  cameraConstraints,
  hasTorch,
  needsMirror,
  RELAXED_CONSTRAINTS,
} from './camera';

const named = (name: string) => Object.assign(new Error(name), { name });

describe('the camera cases', () => {
  it.each([
    ['NotAllowedError', 'denied'],
    ['PermissionDeniedError', 'denied'],
    ['SecurityError', 'denied'],
    ['NotFoundError', 'none'],
    ['DevicesNotFoundError', 'none'],
    ['NotReadableError', 'inUse'],
    ['TrackStartError', 'inUse'],
    ['AbortError', 'inUse'],
    ['TypeError', 'other'],
    ['SomethingNew', 'other'],
  ])('%s is the %s case', (name, expected) => {
    expect(cameraCase(named(name))).toBe(expected);
  });

  it('is "other" for what is not an error at all', () => {
    expect(cameraCase(undefined)).toBe('other');
    expect(cameraCase('NotAllowedError')).toBe('other');
  });

  it('needs a secure page and the media API', () => {
    expect(cameraAvailable({ isSecureContext: true, mediaDevices: {} })).toBe(true);
    expect(cameraAvailable({ isSecureContext: false, mediaDevices: {} })).toBe(false);
    expect(cameraAvailable({ isSecureContext: true, mediaDevices: undefined })).toBe(false);
  });
});

describe('the stream asked for', () => {
  it('never asks for the microphone and asks for a facing as an ideal, not a requirement', () => {
    for (const facing of ['user', 'environment'] as const) {
      const constraints = cameraConstraints(facing);
      expect(constraints.audio).toBe(false);
      expect(constraints.video).toMatchObject({ facingMode: { ideal: facing } });
      expect(JSON.stringify(constraints)).not.toContain('exact');
    }
    expect(RELAXED_CONSTRAINTS).toEqual({ video: true, audio: false });
  });
});

describe('the torch', () => {
  it('shows only where the track says it has one', () => {
    expect(hasTorch({ getCapabilities: () => ({ torch: true }) as MediaTrackCapabilities })).toBe(
      true,
    );
  });
  it.each([
    ['no method (Firefox, Safari)', {}],
    ['no torch capability', { getCapabilities: () => ({}) as MediaTrackCapabilities }],
    [
      'a torch that is false',
      { getCapabilities: () => ({ torch: false }) as unknown as MediaTrackCapabilities },
    ],
    [
      'a method that throws',
      {
        getCapabilities: () => {
          throw new Error('x');
        },
      },
    ],
  ])('hides it for %s', (_name, track) => {
    expect(hasTorch(track)).toBe(false);
  });
});

describe('the mirror', () => {
  it('mirrors the front camera only', () => {
    expect(needsMirror('user')).toBe(true);
    expect(needsMirror('environment')).toBe(false);
  });
});
