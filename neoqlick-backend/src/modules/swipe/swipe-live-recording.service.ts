import { randomBytes } from 'node:crypto';
import { createReadStream, type ReadStream } from 'node:fs';
import { chmod, mkdir, readdir, rename, rm, stat, statfs, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import {
  AudioCodec,
  EncodingOptions,
  SegmentedFileOutput,
  TrackSource,
  TrackType,
  VideoCodec,
  type ParticipantInfo,
} from 'livekit-server-sdk';
import { PARTICIPANT_KIND_EGRESS } from '../../common/sfu/sfu-event.js';
import { SfuRoomsService } from '../../common/sfu/sfu-rooms.service.js';
import {
  EGRESS_REQUEST_TIMEOUT_S,
  LIVEKIT_EGRESS,
  type LiveKitEgress,
} from '../../common/sfu/sfu.providers.js';
import type { AuthUser } from '../../common/types/auth-user.js';
import { AppConfigService } from '../../config/app-config.service.js';
import type { SwipeLiveRecording } from '../../generated/prisma/client.js';
import { ActivityService } from '../activity/activity.service.js';
import { run } from '../cruising/cruising-ffmpeg.js';
import { parseRange, type ByteRange } from '../cruising/cruising-media.rules.js';
import { MailService } from '../mail/mail.service.js';
import { swipeRecordingsDiskEmail } from './swipe-emails.js';
import { SwipeLiveRecordingRepository } from './swipe-live-recording.repository.js';
import {
  concatList,
  diskLevel,
  joinTimeoutMs,
  LIVE_REC_JOIN_DELAY_MS,
  LIVE_REC_JOIN_RETRY_MS,
  LIVE_REC_ORPHAN_AGE_MS,
  LIVE_REC_PAGE,
  LIVE_RECORDINGS_MAX,
  mayRecord,
  needsAlert,
  orderPieces,
  shouldAskEgress,
  UUID,
  type RoomFacts,
} from './swipe-live-recording.rules.js';
import { SwipeLiveRepository } from './swipe-live.repository.js';
import { SwipeLiveSfuService } from './swipe-live-sfu.service.js';

const GB = 1024 ** 3;
const FINAL = 'final';
const SWEEP_MS = 60_000;
const DAY_MS = 24 * 60 * 60 * 1000;
const PROBE_TIMEOUT_MS = 30_000;

const notFound = () => new NotFoundException('Recording not found');

/**
 * What a participant list says of the host's session and of the recorder. A muted track is still a
 * published one (the page mutes with `mute()`, it does not unpublish): it counts, and the recorder
 * is asked for it all the same.
 */
export function roomFactsOf(
  participants: readonly ParticipantInfo[],
  hostIdentity: string | null,
): RoomFacts {
  const recorder = participants.some((p) => Number(p.kind) === PARTICIPANT_KIND_EGRESS);
  const host = hostIdentity ? participants.find((p) => p.identity === hostIdentity) : undefined;
  if (!host) return { host: null, recorder };
  const track = (type: TrackType, ignore: TrackSource[]) =>
    host.tracks.find((t) => t.type === type && !ignore.includes(t.source) && t.sid);
  const video = track(TrackType.VIDEO, [TrackSource.SCREEN_SHARE]);
  const audio = track(TrackType.AUDIO, [TrackSource.SCREEN_SHARE_AUDIO]);
  const ms = Number(host.joinedAtMs) > 0 ? Number(host.joinedAtMs) : Number(host.joinedAt) * 1000;
  return {
    recorder,
    host: {
      joinedAtMs: ms,
      camera: !!video,
      microphone: !!audio,
      ...(video ? { cameraSid: video.sid } : {}),
      ...(audio ? { microphoneSid: audio.sid } : {}),
    },
  };
}

export type RecordingFile =
  | { size: number; unsatisfiable: true }
  | {
      stream: ReadStream;
      size: number;
      range: ByteRange | null;
      contentType: 'video/mp4';
    };

/** What a host reads of one of their recordings. */
export interface RecordingView {
  id: string;
  liveId: string;
  title: string;
  startedAt: string;
  durationS: number | null;
  sizeBytes: number | null;
  ready: boolean;
  expiresAt: string | null;
}

/**
 * The recordings of Lives: the one function that says whether a Live is being recorded
 * (`syncRecording`), the join of the pieces into one file, the sweeps, the disk levels and the
 * host's and the team's readers. Only the host's camera and microphone are recorded, and only for
 * a Live whose page sent `record: true` (the case tables are in `swipe-live-recording.rules.ts`).
 */
@Injectable()
export class SwipeLiveRecordingService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(SwipeLiveRecordingService.name);
  private writable = false;
  private timer: NodeJS.Timeout | null = null;
  private listeners: ((streamId: string, on: boolean) => void)[] = [];
  /** One `syncRecording` runs at a time for each Live; a call that comes meanwhile runs once more after it. */
  private readonly syncing = new Map<string, { again: boolean; sweep: boolean }>();
  private joinRunning: Promise<void> | null = null;
  /** Recordings whose join failed or was skipped, and when: they leave the queue for an hour. */
  private readonly joinFailed = new Map<string, number>();
  private lastAlertAt = 0;
  private lastDailyAt = 0;
  private lastOrphansAt = 0;

  constructor(
    private readonly config: AppConfigService,
    private readonly repository: SwipeLiveRecordingRepository,
    private readonly live: SwipeLiveRepository,
    private readonly rooms: SfuRoomsService,
    @Inject(LIVEKIT_EGRESS) private readonly egress: LiveKitEgress | null,
    private readonly sfu: SwipeLiveSfuService,
    private readonly activity: ActivityService,
    private readonly mail: MailService,
  ) {}

  // ---- Boot ----------------------------------------------------------------------------------------

  async onApplicationBootstrap(): Promise<void> {
    this.sfu.registerRecordingSync((streamId) => this.syncRecording(streamId));
    await this.checkFolder();
    if (!this.config.recordingsSweep) return;
    this.timer = setInterval(() => void this.sweep(), SWEEP_MS);
    this.timer.unref();
    // The first round does not wait a minute: a restart finds recordings that need their recorder.
    void this.sweep();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** Whether the API can write and `chmod` its folder: if not, `can.record` is false. */
  async checkFolder(): Promise<void> {
    try {
      await mkdir(join(this.dir(), FINAL), { recursive: true, mode: 0o700 });
      const probe = join(this.dir(), `.probe-${randomBytes(4).toString('hex')}`);
      await mkdir(probe, { mode: 0o755 });
      await chmod(probe, 0o777);
      await rm(probe, { recursive: true, force: true });
      this.writable = true;
    } catch (error) {
      this.writable = false;
      this.logger.warn(`The recordings folder cannot be used: ${String(error)}`);
    }
  }

  /** Called once by whoever wants the room told when the recording starts or stops. */
  onChange(listener: (streamId: string, on: boolean) => void): void {
    this.listeners.push(listener);
  }

  private dir(): string {
    // Absolute: a relative path would break the list that ffmpeg reads.
    return resolve(this.config.liveRecordingsDir);
  }
  private folder(streamId: string): string {
    return join(this.dir(), streamId);
  }
  private finalPath(id: string): string {
    return join(this.dir(), FINAL, `${id}.mp4`);
  }

  /** Free bytes of the disk of the recordings; null when unknown (nothing is asked for then). */
  async freeBytes(): Promise<number | null> {
    try {
      const stats = await statfs(this.dir());
      return stats.bavail * stats.bsize;
    } catch {
      return null;
    }
  }

  // ---- Whether a Live is recorded ------------------------------------------------------------------

  /** At the start and at `go`: whether this Live gets a row (the count of five is checked with the row). */
  async plan(wanted: boolean): Promise<boolean> {
    if (!wanted || !this.egress) return false;
    return mayRecord({
      wanted,
      freeBytes: await this.freeBytes(),
      lowGb: this.config.disk.lowBytes / GB,
      writable: this.writable,
    });
  }

  /** `can.record` of the list: the same, and fewer than five running. */
  async canRecord(): Promise<boolean> {
    if (!(await this.plan(true))) return false;
    return (await this.repository.running()) < LIVE_RECORDINGS_MAX;
  }

  /** The Live's flags for the card and for `ready`. */
  flags(streamId: string) {
    return this.repository.flagsOf(streamId);
  }

  // ---- syncRecording -------------------------------------------------------------------------------

  /**
   * The one function that writes `recording` and asks for an egress. It reads the room, never the
   * list of egresses (a killed one stays ACTIVE for ever): the recorder's presence is the truth.
   * Never throws.
   */
  async syncRecording(streamId: string, options: { sweep?: boolean } = {}): Promise<void> {
    const running = this.syncing.get(streamId);
    if (running) {
      running.again = true;
      running.sweep ||= options.sweep === true;
      return;
    }
    const state = { again: false, sweep: options.sweep === true };
    this.syncing.set(streamId, state);
    try {
      let rounds = 0;
      do {
        // Copied and cleared before the work: a sweep asked for meanwhile is not lost.
        const sweep = state.sweep;
        state.again = false;
        state.sweep = false;
        await this.syncOnce(streamId, sweep);
        rounds += 1;
      } while (state.again && rounds < 3);
    } catch (error) {
      this.logger.warn(`Recording of Live ${streamId} could not be synced: ${String(error)}`);
    } finally {
      this.syncing.delete(streamId);
    }
  }

  private async syncOnce(streamId: string, sweep: boolean, now = new Date()): Promise<void> {
    const row = await this.repository.byStream(streamId);
    if (row?.status !== 'RECORDING') return;
    const stream = await this.repository.streamFacts(streamId);
    if (stream?.status !== 'LIVE') return;
    if (!this.rooms.available) return;
    let participants: ParticipantInfo[];
    try {
      participants = await this.rooms.listParticipants(streamId);
    } catch {
      // The SFU does not answer: nothing is decided from nothing.
      return;
    }
    const room = roomFactsOf(participants, stream.hostIdentity);
    const on = room.recorder && room.host?.camera === true;
    if (room.recorder) await this.repository.recorderSeen(streamId);
    if (await this.repository.setFlag(streamId, on)) {
      for (const listener of this.listeners) listener(streamId, on);
    }
    const answer = shouldAskEgress({
      liveOn: true,
      rowRecording: true,
      freeBytes: await this.freeBytes(),
      lowGb: this.config.disk.lowBytes / GB,
      room,
      sweep,
      now,
      askedAt: row.egressAskedAt,
      asks: row.asks,
    });
    if (answer !== 'ask' || !room.host) return;
    // One conditional write: two processes in a deploy cannot both ask.
    if (!(await this.repository.claimAsk(streamId, now))) return;
    await this.ask(streamId, room.host.cameraSid, room.host.microphoneSid, now);
  }

  private async ask(
    streamId: string,
    videoTrackId: string | undefined,
    audioTrackId: string | undefined,
    now: Date,
  ): Promise<void> {
    if (!this.egress) return;
    try {
      // The folder first, by the API (mode 0777 by chmod: the umask would cut it), so the recorder
      // writes inside a folder the API owns and can empty.
      const folder = this.folder(streamId);
      await mkdir(folder, { recursive: true, mode: 0o777 });
      await chmod(folder, 0o777);
      const ms = now.getTime();
      const prefix = `/out/${streamId}/${ms}`;
      await this.egress.startTrackCompositeEgress(
        streamId,
        new SegmentedFileOutput({
          filenamePrefix: prefix,
          playlistName: `${prefix}.m3u8`,
          segmentDuration: 4,
          disableManifest: true,
        }),
        {
          ...(videoTrackId ? { videoTrackId } : {}),
          ...(audioTrackId ? { audioTrackId } : {}),
          encodingOptions: new EncodingOptions({
            width: 720,
            height: 1280,
            framerate: 24,
            videoCodec: VideoCodec.H264_BASELINE,
            videoBitrate: 1500,
            keyFrameInterval: 2,
            audioCodec: AudioCodec.AAC,
            audioBitrate: 96,
            audioFrequency: 48000,
          }),
        },
      );
    } catch (error) {
      // A full recorder hangs to the timeout of 4 s: the asks are counted, the next try waits.
      this.logger.warn(
        `The recorder was not asked for Live ${streamId} (${EGRESS_REQUEST_TIMEOUT_S} s): ${String(error)}`,
      );
    }
  }

  // ---- The minute sweep ----------------------------------------------------------------------------

  /** Every minute: the disk, the recordings that need a recorder, the join, the deletions. Never throws. */
  async sweep(now = new Date()): Promise<void> {
    const phases: [string, () => Promise<void>][] = [
      ['disk', () => this.diskRound(now)],
      ['rows', () => this.rowsRound(now)],
      ['join', () => this.joinRound(now)],
      ['deletions', () => this.deletionRound(now)],
      ['daily', () => this.dailyRound(now)],
      ['orphans', () => this.orphanRound(now)],
    ];
    for (const [name, work] of phases) {
      try {
        await work();
      } catch (error) {
        this.logger.warn(`Recordings sweep (${name}) failed: ${String(error)}`);
      }
    }
  }

  /** Under 20 GB a running recorder is stopped; under 60 GB the team is told, once a day. */
  private async diskRound(now: Date): Promise<void> {
    const free = await this.freeBytes();
    if (free === null) return;
    if (needsAlert(free) && now.getTime() - this.lastAlertAt >= DAY_MS) {
      this.lastAlertAt = now.getTime();
      this.tellTeam(free);
    }
    if (diskLevel(free, this.config.disk.lowBytes / GB) !== 'stop' || !this.egress) return;
    for (const row of await this.repository.runningRows()) {
      if (row.liveStatus !== 'LIVE') continue;
      await this.stopRecorders(row.streamId);
    }
  }

  private async stopRecorders(streamId: string): Promise<void> {
    if (!this.egress) return;
    try {
      const active = await this.egress.listEgress({ roomName: streamId, active: true });
      for (const info of active) {
        await this.egress.stopEgress(info.egressId).catch(() => undefined);
      }
    } catch (error) {
      this.logger.warn(`Recorders of Live ${streamId} could not be stopped: ${String(error)}`);
    }
  }

  private tellTeam(freeBytes: number): void {
    void (async () => {
      try {
        if (!this.config.teamNotifyTo) return;
        await this.mail.send(
          swipeRecordingsDiskEmail(
            this.config.teamNotifyTo,
            {
              freeGb: freeBytes / GB,
              folderGb: (await this.folderBytes()) / GB,
              recording: await this.repository.running(),
              held: await this.repository.heldCount(),
            },
            this.config,
          ),
        );
      } catch (error) {
        this.logger.error(`Recordings disk email not sent: ${String(error)}`);
      }
    })();
  }

  private async folderBytes(): Promise<number> {
    let total = 0;
    const walk = async (path: string, depth: number): Promise<void> => {
      for (const entry of await readdir(path, { withFileTypes: true }).catch(() => [])) {
        const child = join(path, entry.name);
        if (entry.isDirectory() && depth < 2) await walk(child, depth + 1);
        else if (entry.isFile()) total += (await stat(child).catch(() => null))?.size ?? 0;
      }
    };
    await walk(this.dir(), 0);
    return total;
  }

  /**
   * The rows RECORDING: one whose Live is over (or gone) is moved to JOINING (the backstop of the two
   * ends), and the others are synced, which asks for a recorder where there is none.
   */
  private async rowsRound(now: Date): Promise<void> {
    for (const row of await this.repository.runningRows()) {
      if (row.liveStatus !== 'LIVE') {
        await this.repository.endOne(
          row.streamId,
          row.endedAt ?? now,
          row.liveStatus === 'ENDED_BY_TEAM',
        );
        continue;
      }
      await this.syncRecording(row.streamId, { sweep: true });
    }
  }

  // ---- The join ------------------------------------------------------------------------------------

  /**
   * Starts the join of one recording in the background and returns at once. One that fails, or that
   * has no room on the disk, is left out of the queue for an hour so it never blocks the others.
   */
  private async joinRound(now: Date): Promise<void> {
    if (this.joinRunning) return;
    for (const [id, at] of this.joinFailed) {
      if (now.getTime() - at >= LIVE_REC_JOIN_RETRY_MS) this.joinFailed.delete(id);
    }
    const row = await this.repository.nextToJoin(new Date(now.getTime() - LIVE_REC_JOIN_DELAY_MS), [
      ...this.joinFailed.keys(),
    ]);
    if (!row) return;
    this.joinRunning = this.join(row)
      .then((outcome) => {
        if (outcome === 'skipped') this.joinFailed.set(row.id, now.getTime());
        else this.joinFailed.delete(row.id);
        // Neither is silent: the first waits for disk, the second loses the recording.
        if (outcome === 'skipped') this.logger.warn(`No room to join the recording ${row.id}`);
        if (outcome === 'none') this.logger.warn(`The recording ${row.id} had nothing to join`);
      })
      .catch((error: unknown) => {
        this.joinFailed.set(row.id, now.getTime());
        this.logger.warn(`The recording ${row.id} could not be joined: ${String(error)}`);
      })
      .finally(() => {
        this.joinRunning = null;
      });
  }

  /** Joins the pieces of one recording into one file with a copy; one at a time, at low priority. */
  async join(row: SwipeLiveRecording): Promise<'ready' | 'none' | 'skipped' | 'lost'> {
    const folder = this.folder(row.streamId);
    // A folder that is not there has nothing to join; any other error is not "nothing": it throws.
    const names = await readdir(folder).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return [] as string[];
      throw error;
    });
    const pieces = orderPieces(names);
    const sizes = await Promise.all(
      pieces.map(
        async (piece) => (await stat(join(folder, piece.name)).catch(() => null))?.size ?? 0,
      ),
    );
    const bytes = sizes.reduce((sum, size) => sum + size, 0);
    // The pieces and the final file exist together while it joins.
    const free = await this.freeBytes();
    if (free !== null && free - bytes <= this.config.disk.minBytes) return 'skipped';

    // Only the last piece of each egress can be unreadable (the one a killed egress leaves).
    const readable: string[] = [];
    for (const piece of pieces) {
      const path = join(folder, piece.name);
      if (piece.lastOfEgress && !(await this.readable(path))) continue;
      readable.push(path);
    }
    if (readable.length === 0) {
      await this.repository.deleteIfJoining(row.id);
      await rm(folder, { recursive: true, force: true });
      return 'none';
    }

    const token = randomBytes(6).toString('hex');
    const part = join(this.dir(), FINAL, `${row.id}.${token}.part`);
    const list = join(this.dir(), FINAL, `${row.id}.${token}.txt`);
    try {
      await writeFile(list, concatList(readable), { mode: 0o600 });
      const result = await run(
        'ffmpeg',
        [
          '-v',
          'error',
          '-y',
          '-f',
          'concat',
          '-safe',
          '0',
          '-i',
          list,
          '-c',
          'copy',
          '-bsf:a',
          'aac_adtstoasc',
          '-movflags',
          '+faststart',
          '-f',
          'mp4',
          part,
        ],
        joinTimeoutMs(bytes),
        true,
      );
      if (result.code !== 0)
        throw new Error(`ffmpeg ${String(result.code)}: ${result.stderr.slice(-300)}`);
      const info = await stat(part);
      const durationS = await this.durationOf(part);
      const kept = await this.repository.finishJoin(
        row.id,
        { durationS, sizeBytes: info.size },
        () => rename(part, this.finalPath(row.id)),
      );
      if (!kept) {
        await rm(part, { force: true });
        return 'lost';
      }
      await rm(folder, { recursive: true, force: true });
      return 'ready';
    } catch (error) {
      await rm(part, { force: true });
      throw error;
    } finally {
      await rm(list, { force: true });
    }
  }

  /**
   * Whether ffprobe reads a piece. A probe that does not start or is killed by its timeout says nothing
   * about the piece: it throws, and the join is tried again later (it must never delete a recording).
   */
  private async readable(path: string): Promise<boolean> {
    const result = await run(
      'ffprobe',
      ['-v', 'error', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', path],
      PROBE_TIMEOUT_MS,
    );
    if (result.code === null) throw new Error('ffprobe did not finish');
    return result.code === 0 && result.stdout.toString().trim() !== '';
  }

  private async durationOf(path: string): Promise<number> {
    const result = await run(
      'ffprobe',
      ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path],
      PROBE_TIMEOUT_MS,
    );
    const seconds = Number(result.stdout.toString().trim());
    return Number.isFinite(seconds) ? Math.max(0, Math.round(seconds)) : 0;
  }

  // ---- Deletion ------------------------------------------------------------------------------------

  /**
   * The row first, and only if nobody holds it (the team's own deletion is the exception), then the
   * files: a hold that came meanwhile keeps everything, and files left behind by a crash are an orphan
   * the sweep removes.
   */
  private async remove(
    row: Pick<SwipeLiveRecording, 'id' | 'streamId'>,
    teamDeletes = false,
  ): Promise<void> {
    if (!(await this.repository.deleteRow(row.id, teamDeletes))) return;
    await rm(this.folder(row.streamId), { recursive: true, force: true });
    await rm(this.finalPath(row.id), { force: true });
  }

  private async removeEach(rows: Pick<SwipeLiveRecording, 'id' | 'streamId'>[]): Promise<void> {
    for (const row of rows) {
      try {
        await this.remove(row);
      } catch (error) {
        this.logger.warn(`The recording ${row.id} could not be removed: ${String(error)}`);
      }
    }
  }

  /** Deleted recordings that nobody holds, 30 minutes after their Live ended; READY ones lose leftovers. */
  private async deletionRound(now: Date): Promise<void> {
    await this.removeEach(await this.repository.deletable(now));
    for (const row of await this.repository.readyIds()) {
      try {
        await rm(this.folder(row.streamId), { recursive: true, force: true });
      } catch (error) {
        this.logger.warn(`The leftovers of ${row.id} could not be removed: ${String(error)}`);
      }
    }
  }

  /** Once a day: past their expiry, and joins that never finished. Held ones stay. */
  private async dailyRound(now: Date): Promise<void> {
    if (now.getTime() - this.lastDailyAt < DAY_MS) return;
    this.lastDailyAt = now.getTime();
    await this.removeEach(await this.repository.expired(now));
  }

  /** Folders and files that no row points to and that are old: the files follow the rows. */
  private async orphanRound(now: Date): Promise<void> {
    if (now.getTime() - this.lastOrphansAt < 10 * 60_000) return;
    this.lastOrphansAt = now.getTime();
    const rows = await this.repository.allKeys();
    const streams = new Set(rows.map((row) => row.streamId));
    const ids = new Set(rows.map((row) => row.id));
    const old = async (path: string) => {
      const info = await stat(path).catch(() => null);
      return !!info && now.getTime() - info.mtime.getTime() > LIVE_REC_ORPHAN_AGE_MS;
    };
    const drop = async (path: string, folder: boolean) => {
      try {
        if (await old(path)) await rm(path, { recursive: folder, force: true });
      } catch (error) {
        this.logger.warn(`An orphan could not be removed: ${String(error)}`);
      }
    };
    for (const name of await readdir(this.dir()).catch(() => [] as string[])) {
      if (!UUID.test(name) || streams.has(name)) continue;
      await drop(join(this.dir(), name), true);
    }
    for (const name of await readdir(join(this.dir(), FINAL)).catch(() => [] as string[])) {
      const id = name.split('.')[0] ?? '';
      if (name === `${id}.mp4` && ids.has(id)) continue;
      await drop(join(this.dir(), FINAL, name), false);
    }
  }

  // ---- The host's archive --------------------------------------------------------------------------

  /** The host is in good standing: a suspended host reads 404, and their recordings go on expiring. */
  private async standing(userId: string, now: Date): Promise<void> {
    if (!(await this.live.allowedHosts([userId], now)).has(userId)) throw notFound();
  }

  private async view(rows: SwipeLiveRecording[]): Promise<RecordingView[]> {
    const titles = await this.repository.titlesOf(rows.map((row) => row.streamId));
    return rows.map((row) => ({
      id: row.id,
      liveId: row.streamId,
      title: titles.get(row.streamId) ?? '',
      startedAt: row.createdAt.toISOString(),
      durationS: row.durationS,
      sizeBytes: row.sizeBytes === null ? null : Number(row.sizeBytes),
      ready: row.status === 'READY',
      expiresAt: row.expiresAt?.toISOString() ?? null,
    }));
  }

  async list(user: AuthUser, after: string | null, now = new Date()) {
    await this.standing(user.id, now);
    const rows = await this.repository.listForHost(user.id, now, after, LIVE_REC_PAGE);
    const page = rows.slice(0, LIVE_REC_PAGE);
    return {
      items: await this.view(page),
      next: rows.length > LIVE_REC_PAGE ? (page.at(-1)?.id ?? null) : null,
    };
  }

  /** One of the host's recordings, visible to them: theirs, not held, not deleted, not expired. */
  private async mine(user: AuthUser, id: string, now: Date): Promise<SwipeLiveRecording> {
    await this.standing(user.id, now);
    const row = UUID.test(id) ? await this.repository.byId(id) : null;
    if (
      !row ||
      row.hostId !== user.id ||
      row.deletedAt ||
      row.heldAt ||
      row.status === 'RECORDING' ||
      (row.expiresAt && row.expiresAt <= now)
    ) {
      throw notFound();
    }
    return row;
  }

  async get(user: AuthUser, id: string, now = new Date()): Promise<RecordingView> {
    const row = await this.mine(user, id, now);
    return (await this.view([row]))[0]!;
  }

  async removeMine(user: AuthUser, id: string, now = new Date()): Promise<void> {
    const row = await this.mine(user, id, now);
    if (!(await this.repository.markDeleted(row.id, user.id, now))) throw notFound();
  }

  /** The file with `Range`, for the host; 404 until it is READY. */
  async file(user: AuthUser, id: string, range: string | undefined, now = new Date()) {
    const row = await this.mine(user, id, now);
    if (row.status !== 'READY') throw notFound();
    return this.open(row, range);
  }

  private async open(row: SwipeLiveRecording, header: string | undefined): Promise<RecordingFile> {
    const path = this.finalPath(row.id);
    const info = await stat(path).catch(() => null);
    if (!info?.isFile()) throw notFound();
    const range = parseRange(header, info.size);
    if (range === 'unsatisfiable') return { unsatisfiable: true, size: info.size };
    return {
      stream: createReadStream(path, range ?? undefined),
      size: info.size,
      range,
      contentType: 'video/mp4',
    };
  }

  // ---- The team ------------------------------------------------------------------------------------

  async heldList() {
    const rows = await this.repository.held();
    const titles = await this.repository.titlesOf(rows.map((row) => row.streamId));
    return {
      items: rows.map((row) => ({
        id: row.id,
        liveId: row.streamId,
        title: titles.get(row.streamId) ?? '',
        status: row.status,
        heldAt: row.heldAt?.toISOString() ?? null,
        deleted: row.deletedAt !== null,
        durationS: row.durationS,
        sizeBytes: row.sizeBytes === null ? null : Number(row.sizeBytes),
        endedAt: row.endedAt?.toISOString() ?? null,
      })),
    };
  }

  /** Opens a held recording for the team: the log row first, and 503 when it cannot be written. */
  async openHeld(actor: AuthUser, id: string, range: string | undefined) {
    const row = UUID.test(id) ? await this.repository.byId(id) : null;
    if (!row?.heldAt || row.status !== 'READY') throw notFound();
    await this.activity.recordRequired(actor, {
      action: 'swipe.live_recording_opened',
      targetId: row.id,
      targetLabel: row.streamId,
    });
    return this.open(row, range);
  }

  async release(actor: AuthUser, id: string, now = new Date()): Promise<void> {
    const row = UUID.test(id) ? await this.repository.release(id, now) : null;
    if (!row) throw notFound();
    await this.activity.record(actor, {
      action: 'swipe.live_recording_released',
      targetId: row.id,
      targetLabel: row.streamId,
    });
  }

  /** The team's delete of a held recording: logged first (503 when the log fails), then the row and its files. */
  async deleteHeld(actor: AuthUser, id: string): Promise<void> {
    const row = UUID.test(id) ? await this.repository.byId(id) : null;
    // Only a held recording is the team's to delete; the others are the host's, or expire.
    if (!row?.heldAt || row.status === 'RECORDING') throw notFound();
    await this.activity.recordRequired(actor, {
      action: 'swipe.live_recording_deleted',
      targetId: row.id,
      targetLabel: row.streamId,
    });
    await this.remove(row, true);
  }

  /** A report of a Live was dismissed: the hold goes when no other serious report of it is open. */
  async afterDismissal(snapshot: unknown, now = new Date()): Promise<void> {
    const streamId = (snapshot as { streamId?: unknown } | null)?.streamId;
    if (typeof streamId !== 'string' || (snapshot as { commentId?: unknown }).commentId) return;
    await this.repository.releaseAfterDismissal(streamId, now);
  }
}
