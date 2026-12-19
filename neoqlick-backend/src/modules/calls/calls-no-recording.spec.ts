import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { sfuGrants } from '../../common/sfu/sfu-grants.js';

/**
 * Calls are never recorded: no code that can start a recording exists for them, the room is made
 * with no egress, and the token of a person has no recording grant.
 */
describe('a call is never recorded', () => {
  const dir = import.meta.dirname;
  const sources = readdirSync(dir)
    .filter((file) => file.endsWith('.ts') && !file.endsWith('.spec.ts'))
    .map((file) => [file, readFileSync(join(dir, file), 'utf8')] as const);

  it('has no code in the calls module that starts or asks for a recording', () => {
    expect(sources.length).toBeGreaterThan(5);
    const offenders = sources
      .filter(([, text]) => /egress|startRoomComposite|startTrack|roomRecord|canRecord/i.test(text))
      .map(([file]) => file);
    expect(offenders).toEqual([]);
  });

  it('gives a person of a call the camera and the microphone and nothing that records', () => {
    const grant = sfuGrants.participant('ac_x');
    expect(grant).toMatchObject({ roomJoin: true, room: 'ac_x', canPublish: true });
    expect(grant.roomRecord).toBeFalsy();
    expect(grant.roomAdmin).toBeFalsy();
    expect(grant.roomCreate).toBeFalsy();
    expect(grant.canPublishData).toBe(false);
  });
});
