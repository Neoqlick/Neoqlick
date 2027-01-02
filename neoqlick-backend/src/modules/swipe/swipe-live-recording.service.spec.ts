import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SwipeLiveRecording } from '../../generated/prisma/client.js';
import { run } from '../cruising/cruising-ffmpeg.js';
import { roomFactsOf, SwipeLiveRecordingService } from './swipe-live-recording.service.js';

vi.mock('../cruising/cruising-ffmpeg.js', () => ({ run: vi.fn() }));

const GB = 1024 ** 3;
const STREAM = '11111111-1111-4111-8111-111111111111';
const NOW = new Date('2026-12-26T12:00:00.000Z');
const OLD = NOW.getTime() - 120_000;
const YOUNG = NOW.getTime() - 5_000;

type Track = { type: number; source: number; muted: boolean; sid: string };
const VIDEO: Track = { type: 1, source: 1, muted: false, sid: 'TR_video' };
const AUDIO: Track = { type: 0, source: 2, muted: false, sid: 'TR_audio' };

const person = (identity: string, joinedAtMs: number, tracks: Track[] = [], kind = 0) => ({
  identity,
  kind,
  joinedAtMs: BigInt(joinedAtMs),
  joinedAt: BigInt(Math.floor(joinedAtMs / 1000)),
  tracks,
});

interface World {
  participants: ReturnType<typeof person>[];
  free: number | null;
  claim: boolean;
  flagChanges: boolean;
  row: object | null;
  status: string;
  listFails: boolean;
  running: number;
  joining: boolean;
}

let dir: string;
let world: World;

function build() {
  const repository = {
    byStream: vi.fn(async () => world.row),
    streamFacts: vi.fn(async () => ({ status: world.status, hostId: 'h', hostIdentity: 'h_host' })),
    recorderSeen: vi.fn(async () => undefined),
    setFlag: vi.fn(async () => world.flagChanges),
    claimAsk: vi.fn(async () => world.claim),
    running: vi.fn(async () => world.running),
    deleteIfJoining: vi.fn(async () => undefined),
    finishJoin: vi.fn(async (_id: string, _r: unknown, commit: () => Promise<void>) => {
      if (!world.joining) return false;
      await commit();
      return true;
    }),
  };
  const egress = {
    startTrackCompositeEgress: vi.fn(async (..._args: unknown[]) => ({})),
    stopEgress: vi.fn(),
  };
  const rooms = {
    available: true,
    listParticipants: vi.fn(async () => {
      if (world.listFails) throw new Error('down');
      return world.participants;
    }),
  };
  const service = new SwipeLiveRecordingService(
    {
      liveRecordingsDir: dir,
      disk: { lowBytes: 30 * GB, minBytes: 15 * GB },
      recordingsSweep: false,
    } as never,
    repository as never,
    {} as never,
    rooms as never,
    egress as never,
    { registerRecordingSync: vi.fn() } as never,
    {} as never,
    {} as never,
  );
  vi.spyOn(service, 'freeBytes').mockImplementation(async () => world.free);
  const changed = vi.fn();
  service.onChange(changed);
  return { service, repository, egress, rooms, changed };
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'neoqlick-rec-'));
  world = {
    participants: [person('h_host', OLD, [VIDEO, AUDIO])],
    free: 100 * GB,
    claim: true,
    flagChanges: false,
    row: { status: 'RECORDING', egressAskedAt: null, asks: 0 },
    status: 'LIVE',
    listFails: false,
    running: 0,
    joining: true,
  };
  vi.mocked(run).mockReset();
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('roomFactsOf', () => {
  it('reads the host, its tracks and the recorder from the participants', () => {
    const facts = roomFactsOf(
      [person('h_host', OLD, [VIDEO, AUDIO]), person('EG_1', NOW.getTime(), [], 2)] as never,
      'h_host',
    );
    expect(facts.recorder).toBe(true);
    expect(facts.host).toMatchObject({
      joinedAtMs: OLD,
      camera: true,
      microphone: true,
      cameraSid: 'TR_video',
      microphoneSid: 'TR_audio',
    });
  });

  it('counts a muted track as published (the page mutes, it does not unpublish) and ignores the screen share', () => {
    const facts = roomFactsOf(
      [
        person('h_host', OLD, [
          { ...VIDEO, muted: true },
          { ...AUDIO, muted: true },
        ]),
      ] as never,
      'h_host',
    );
    expect(facts.host).toMatchObject({
      camera: true,
      microphone: true,
      cameraSid: 'TR_video',
      microphoneSid: 'TR_audio',
    });
    const shared = roomFactsOf(
      [
        person('h_host', OLD, [
          { ...VIDEO, source: 3 },
          { ...AUDIO, source: 4 },
        ]),
      ] as never,
      'h_host',
    );
    expect(shared.host).toMatchObject({ camera: false, microphone: false });
  });

  it('says no host when the identity is not in the room', () => {
    expect(roomFactsOf([person('v_1', OLD)] as never, 'h_host').host).toBeNull();
    expect(roomFactsOf([] as never, null)).toEqual({ host: null, recorder: false });
  });
});

const sync = (s: SwipeLiveRecordingService, sweep = false) => s['syncOnce'](STREAM, sweep, NOW);

describe('syncRecording', () => {
  it('asks for a recorder with both tracks, in a folder made first with mode 0777', async () => {
    const { service, egress } = build();
    await sync(service);
    expect(egress.startTrackCompositeEgress).toHaveBeenCalledTimes(1);
    const [room, output, options] = egress.startTrackCompositeEgress.mock.calls[0] as unknown[];
    expect(room).toBe(STREAM);
    expect(JSON.stringify(output)).toContain(`/out/${STREAM}/${NOW.getTime()}`);
    expect(options).toMatchObject({ videoTrackId: 'TR_video', audioTrackId: 'TR_audio' });
    expect((await stat(join(dir, STREAM))).isDirectory()).toBe(true);
  });

  it('keeps recording true when the host turns the camera off while the recorder works', async () => {
    world.participants = [
      person('h_host', OLD, [{ ...VIDEO, muted: true }, AUDIO]),
      person('EG_1', NOW.getTime(), [], 2),
    ];
    world.flagChanges = true;
    const { service, repository } = build();
    await sync(service);
    expect(repository.setFlag).toHaveBeenCalledWith(STREAM, true);
  });

  it('asks with the audio track of a microphone muted at the start', async () => {
    world.participants = [person('h_host', OLD, [VIDEO, { ...AUDIO, muted: true }])];
    const { service, egress } = build();
    await sync(service);
    expect(egress.startTrackCompositeEgress.mock.calls[0]?.[2]).toMatchObject({
      videoTrackId: 'TR_video',
      audioTrackId: 'TR_audio',
    });
  });

  it('does not ask with the camera alone between events', async () => {
    world.participants = [person('h_host', OLD, [VIDEO])];
    const { service, egress } = build();
    await sync(service, false);
    expect(egress.startTrackCompositeEgress).not.toHaveBeenCalled();
  });

  it('asks with the camera alone at the sweep once the host current session is 30 s old', async () => {
    world.participants = [person('h_host', OLD, [VIDEO])];
    const { service, egress } = build();
    await sync(service, true);
    expect(egress.startTrackCompositeEgress).toHaveBeenCalledTimes(1);
    expect(egress.startTrackCompositeEgress.mock.calls[0]?.[2]).toMatchObject({
      videoTrackId: 'TR_video',
    });
  });

  it('counts from the session that joined last: a host who moved to another phone is protected', async () => {
    // The Live is old, but the host joined again a few seconds ago (the old session left as replaced).
    world.participants = [person('h_host', YOUNG, [VIDEO])];
    const { service, egress } = build();
    await sync(service, true);
    expect(egress.startTrackCompositeEgress).not.toHaveBeenCalled();
  });

  it('does not ask when a recorder is in the room, and tells the room the recording is on', async () => {
    world.participants.push(person('EG_1', NOW.getTime(), [], 2));
    world.flagChanges = true;
    const { service, egress, repository, changed } = build();
    await sync(service);
    expect(egress.startTrackCompositeEgress).not.toHaveBeenCalled();
    expect(repository.recorderSeen).toHaveBeenCalledWith(STREAM);
    expect(repository.setFlag).toHaveBeenCalledWith(STREAM, true);
    expect(changed).toHaveBeenCalledWith(STREAM, true);
  });

  it('writes recording false and tells the room when the recorder is gone', async () => {
    world.flagChanges = true;
    world.claim = false;
    const { service, repository, changed } = build();
    await sync(service);
    expect(repository.setFlag).toHaveBeenCalledWith(STREAM, false);
    expect(changed).toHaveBeenCalledWith(STREAM, false);
  });

  it('says nothing when the flag did not change', async () => {
    world.participants.push(person('EG_1', NOW.getTime(), [], 2));
    const { service, changed } = build();
    await sync(service);
    expect(changed).not.toHaveBeenCalled();
  });

  it('lets only the process that wins the conditional write ask', async () => {
    world.claim = false;
    const { service, egress } = build();
    await sync(service);
    expect(egress.startTrackCompositeEgress).not.toHaveBeenCalled();
  });

  it('never asks at or under DISK_LOW_GB, or when the disk is unknown', async () => {
    for (const free of [30 * GB, null]) {
      world.free = free;
      const { service, egress, repository } = build();
      await sync(service);
      expect(egress.startTrackCompositeEgress).not.toHaveBeenCalled();
      expect(repository.claimAsk).not.toHaveBeenCalled();
    }
  });

  it('does nothing for a row that is not recording, a Live that is not on, or an SFU that fails', async () => {
    world.row = { status: 'JOINING', egressAskedAt: null, asks: 0 };
    let built = build();
    await sync(built.service);
    expect(built.rooms.listParticipants).not.toHaveBeenCalled();

    world.row = { status: 'RECORDING', egressAskedAt: null, asks: 0 };
    world.status = 'ENDED';
    built = build();
    await sync(built.service);
    expect(built.rooms.listParticipants).not.toHaveBeenCalled();

    world.status = 'LIVE';
    world.listFails = true;
    built = build();
    await sync(built.service);
    expect(built.repository.setFlag).not.toHaveBeenCalled();
    expect(built.egress.startTrackCompositeEgress).not.toHaveBeenCalled();
  });

  it('survives a recorder that refuses or times out: the ask is counted, nothing throws', async () => {
    const { service, egress } = build();
    egress.startTrackCompositeEgress.mockRejectedValueOnce(new Error('timeout'));
    await expect(service.syncRecording(STREAM)).resolves.toBeUndefined();
  });

  it('runs one call at a time for a Live and once more for the calls that came meanwhile', async () => {
    const { service, rooms } = build();
    const gate: { open: () => void } = { open: () => undefined };
    rooms.listParticipants.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          gate.open = () => resolve(world.participants as never);
        }),
    );
    const first = service.syncRecording(STREAM);
    const second = service.syncRecording(STREAM);
    const third = service.syncRecording(STREAM);
    await vi.waitFor(() => expect(rooms.listParticipants).toHaveBeenCalledTimes(1));
    gate.open();
    await Promise.all([first, second, third]);
    // The two calls that came meanwhile are one more round, not two.
    expect(rooms.listParticipants).toHaveBeenCalledTimes(2);
  });
});

describe('plan and canRecord (R1 to R6)', () => {
  it('records only when asked, with a recorder configured, a writable folder and room on the disk', async () => {
    const { service } = build();
    service['writable'] = true;
    expect(await service.plan(true)).toBe(true);
    expect(await service.plan(false)).toBe(false);
    world.free = 30 * GB;
    expect(await service.plan(true)).toBe(false);
    world.free = 100 * GB;
    service['writable'] = false;
    expect(await service.plan(true)).toBe(false);
  });

  it('has no recording without a recorder configured', async () => {
    const { service } = build();
    service['writable'] = true;
    (service as unknown as { egress: null }).egress = null;
    expect(await service.plan(true)).toBe(false);
    expect(await service.canRecord()).toBe(false);
  });

  it('can.record is false with five recordings running', async () => {
    const { service } = build();
    service['writable'] = true;
    world.running = 4;
    expect(await service.canRecord()).toBe(true);
    world.running = 5;
    expect(await service.canRecord()).toBe(false);
  });

  it('checks the folder: a folder that cannot be written means no recording', async () => {
    const { service } = build();
    await service.checkFolder();
    expect(service['writable']).toBe(true);
    (service as unknown as { config: { liveRecordingsDir: string } }).config = {
      ...(service as unknown as { config: object }).config,
      liveRecordingsDir: join(dir, 'a-file', 'inside'),
    } as never;
    await writeFile(join(dir, 'a-file'), 'x');
    await service.checkFolder();
    expect(service['writable']).toBe(false);
  });
});

describe('the join', () => {
  const ROW = {
    id: '22222222-2222-4222-8222-222222222222',
    streamId: STREAM,
  } as SwipeLiveRecording;
  const piece = async (name: string, size = 10) =>
    writeFile(join(dir, STREAM, name), Buffer.alloc(size));
  const ok = { code: 0, stdout: Buffer.from('video\n'), stderr: '' };

  beforeEach(async () => {
    await mkdir(join(dir, STREAM), { recursive: true });
    await mkdir(join(dir, 'final'), { recursive: true });
  });

  it('joins only the pieces, in order, probes only the last of each egress, and makes the file', async () => {
    await piece('1766750500000_00000.ts');
    await piece('1766750400000_00001.ts');
    await piece('1766750400000_00000.ts');
    await piece('1766750400000.m3u8');
    await piece('notes.txt');
    const lists: string[] = [];
    vi.mocked(run).mockImplementation(async (program, args) => {
      if (program === 'ffmpeg') {
        lists.push(await readFile(args[args.indexOf('-i') + 1]!, 'utf8'));
        await writeFile(args.at(-1)!, Buffer.alloc(100));
        return ok;
      }
      if (args.includes('format=duration')) return { ...ok, stdout: Buffer.from('12.4\n') };
      return ok;
    });
    const { service, repository } = build();
    expect(await service.join(ROW)).toBe('ready');
    expect(lists[0]).toBe(
      ['1766750400000_00000.ts', '1766750400000_00001.ts', '1766750500000_00000.ts']
        .map((name) => `file '${join(dir, STREAM, name)}'\n`)
        .join(''),
    );
    const probed = vi
      .mocked(run)
      .mock.calls.filter(
        ([program, args]) => program === 'ffprobe' && !args.includes('format=duration'),
      )
      .map(([, args]) => args.at(-1)!.split(/[\\/]/).at(-1));
    expect(probed).toEqual(['1766750400000_00001.ts', '1766750500000_00000.ts']);
    expect(repository.finishJoin).toHaveBeenCalledWith(
      ROW.id,
      { durationS: 12, sizeBytes: 100 },
      expect.any(Function),
    );
    expect((await stat(join(dir, 'final', ROW.id + '.mp4'))).size).toBe(100);
    // The pieces and the list are gone, nothing is left but the file.
    expect(await readdir(join(dir, 'final'))).toEqual([ROW.id + '.mp4']);
    await expect(stat(join(dir, STREAM))).rejects.toThrow(/ENOENT/);
  });

  it('leaves out the last piece of an egress that cannot be read', async () => {
    await piece('1766750400000_00000.ts');
    await piece('1766750400000_00001.ts');
    const lists: string[] = [];
    vi.mocked(run).mockImplementation(async (program, args) => {
      if (program === 'ffmpeg') {
        lists.push(await readFile(args[args.indexOf('-i') + 1]!, 'utf8'));
        await writeFile(args.at(-1)!, Buffer.alloc(5));
        return ok;
      }
      if (args.includes('format=duration')) return { ...ok, stdout: Buffer.from('4\n') };
      return { code: 1, stdout: Buffer.alloc(0), stderr: 'bad' };
    });
    const { service } = build();
    expect(await service.join(ROW)).toBe('ready');
    expect(lists[0]).toBe(`file '${join(dir, STREAM, '1766750400000_00000.ts')}'\n`);
  });

  it('deletes the row, silently, when no piece is readable', async () => {
    await piece('1766750400000_00000.ts');
    vi.mocked(run).mockResolvedValue({ code: 1, stdout: Buffer.alloc(0), stderr: 'bad' });
    const { service, repository } = build();
    expect(await service.join(ROW)).toBe('none');
    expect(repository.deleteIfJoining).toHaveBeenCalledWith(ROW.id);
    await expect(stat(join(dir, STREAM))).rejects.toThrow(/ENOENT/);
  });

  it('deletes the row when the folder has no piece at all', async () => {
    const { service, repository } = build();
    expect(await service.join(ROW)).toBe('none');
    expect(repository.deleteIfJoining).toHaveBeenCalled();
  });

  it('does not start with too little disk left once the pieces are counted', async () => {
    await piece('1766750400000_00000.ts', 2 * 1024);
    world.free = 15 * GB + 1024;
    const { service } = build();
    expect(await service.join(ROW)).toBe('skipped');
    expect(run).not.toHaveBeenCalled();
  });

  it('throws the part away when the row is gone or no longer JOINING at the rename', async () => {
    await piece('1766750400000_00000.ts');
    world.joining = false;
    vi.mocked(run).mockImplementation(async (program, args) => {
      if (program === 'ffmpeg') await writeFile(args.at(-1)!, Buffer.alloc(5));
      return args.includes('format=duration') ? { ...ok, stdout: Buffer.from('1') } : ok;
    });
    const { service } = build();
    expect(await service.join(ROW)).toBe('lost');
    expect(await readdir(join(dir, 'final'))).toEqual([]);
    // The pieces stay: whoever deleted the row removes them.
    expect((await readdir(join(dir, STREAM))).length).toBe(1);
  });

  it('throws, and deletes nothing, when the folder cannot be read for any reason but being absent', async () => {
    const { service, repository } = build();
    // A file where the folder should be: readdir fails with ENOTDIR, not ENOENT.
    await rm(join(dir, STREAM), { recursive: true, force: true });
    await writeFile(join(dir, STREAM), 'x');
    await expect(service.join(ROW)).rejects.toThrow(/ENOTDIR|not a directory/i);
    expect(repository.deleteIfJoining).not.toHaveBeenCalled();
  });

  it('throws, and deletes nothing, when ffprobe does not start or is killed by its timeout', async () => {
    await piece('1766750400000_00000.ts');
    const { service, repository } = build();
    vi.mocked(run).mockRejectedValueOnce(new Error('spawn ffprobe ENOENT'));
    await expect(service.join(ROW)).rejects.toThrow(/ENOENT/);
    vi.mocked(run).mockResolvedValueOnce({ code: null, stdout: Buffer.alloc(0), stderr: '' });
    await expect(service.join(ROW)).rejects.toThrow(/did not finish/);
    expect(repository.deleteIfJoining).not.toHaveBeenCalled();
    expect((await readdir(join(dir, STREAM))).length).toBe(1);
  });

  it('a failed join leaves the pieces and no part or list, to be redone', async () => {
    await piece('1766750400000_00000.ts');
    vi.mocked(run).mockImplementation(async (program, args) => {
      if (program !== 'ffmpeg') return ok;
      await writeFile(args.at(-1)!, Buffer.alloc(3));
      return { code: 1, stdout: Buffer.alloc(0), stderr: 'boom' };
    });
    const { service } = build();
    await expect(service.join(ROW)).rejects.toThrow(/ffmpeg/);
    expect(await readdir(join(dir, 'final'))).toEqual([]);
    expect(await readdir(join(dir, STREAM))).toEqual(['1766750400000_00000.ts']);
  });
});

describe('the queue of joins', () => {
  const NEXT = { id: '22222222-2222-4222-8222-222222222222', streamId: STREAM };

  it('leaves a recording whose join failed out of the queue for an hour, and puts it back after', async () => {
    const { service, repository } = build();
    const nextToJoin = vi.fn(async (_before: Date, skip: string[]) =>
      skip.includes(NEXT.id) ? null : NEXT,
    );
    (repository as unknown as { nextToJoin: typeof nextToJoin }).nextToJoin = nextToJoin;
    vi.spyOn(service, 'join').mockRejectedValue(new Error('boom'));
    await service['joinRound'](NOW);
    await service['joinRunning'];
    expect(nextToJoin.mock.calls[0]?.[1]).toEqual([]);
    await service['joinRound'](new Date(NOW.getTime() + 59 * 60_000));
    await service['joinRunning'];
    expect(nextToJoin.mock.calls[1]?.[1]).toEqual([NEXT.id]);
    await service['joinRound'](new Date(NOW.getTime() + 61 * 60_000));
    expect(nextToJoin.mock.calls[2]?.[1]).toEqual([]);
  });

  it('does the same for one with no room on the disk, and forgets one that was joined', async () => {
    const { service, repository } = build();
    const nextToJoin = vi.fn(async (_before: Date, skip: string[]) =>
      skip.includes(NEXT.id) ? null : NEXT,
    );
    (repository as unknown as { nextToJoin: typeof nextToJoin }).nextToJoin = nextToJoin;
    const joined = vi.spyOn(service, 'join').mockResolvedValue('skipped');
    await service['joinRound'](NOW);
    await service['joinRunning'];
    await service['joinRound'](new Date(NOW.getTime() + 60_000));
    await service['joinRunning'];
    expect(nextToJoin.mock.calls[1]?.[1]).toEqual([NEXT.id]);
    joined.mockResolvedValue('ready');
    await service['joinRound'](new Date(NOW.getTime() + 61 * 60_000));
    await service['joinRunning'];
    await service['joinRound'](new Date(NOW.getTime() + 62 * 60_000));
    await service['joinRunning'];
    expect(nextToJoin.mock.calls[3]?.[1]).toEqual([]);
  });
});
