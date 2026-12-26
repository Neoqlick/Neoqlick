import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import {
  expect,
  test,
  type APIRequestContext,
  type BrowserContext,
  type Page,
} from '@playwright/test';
import {
  API_URL,
  createNeoqlickUser,
  deleteNeoqlickUser,
  neoqlickUrl,
  runTag,
} from '../e2e/helpers';
import {
  bridgeLiveSocket,
  closeBridges,
  installProbe,
  onboardSwipe,
  signInWithToken,
  waitForFrames,
} from './rt';

/*
 * A recorded Live with the real recorder: LiveKit's egress, the image and the settings of production
 * (.github/scripts/start-egress.sh), against the job's LiveKit and the API's own folder. The host
 * starts a Live with the page's default (recorded), host and viewer see "Grabado", the Live ends, the
 * recording becomes ready, and its file is read back through the API and probed: a picture, a sound
 * and a length. Nothing here fakes the recorder.
 */

const run = promisify(execFile);

test.use({
  launchOptions: {
    executablePath: process.env.E2E_CHROMIUM_PATH || undefined,
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
  },
});

const open: BrowserContext[] = [];

async function leave() {
  await Promise.all(open.splice(0).map((context) => context.close()));
  closeBridges();
}

type Recording = {
  id: string;
  liveId: string;
  ready: boolean;
  durationS: number | null;
  sizeBytes: number | null;
};

test('a Live is recorded by the real recorder, and its file has picture, sound and length', async ({
  browser,
  request,
  baseURL,
}) => {
  test.setTimeout(240_000);
  const base = neoqlickUrl('swipe', baseURL);
  const tag = runTag();
  const accounts = [] as {
    name: string;
    username: string;
    email: string;
    password: string;
    token: string;
  }[];
  const folder = await mkdtemp(join(tmpdir(), 'nq-rec-'));
  try {
    for (const name of ['rech', 'recv']) {
      const user = {
        name,
        username: `${name}_${tag}`,
        email: `e2e-rt-${name}-${tag}@neoqlick.test`,
        password: `rt-pass-${tag}-0`,
      };
      const token = await createNeoqlickUser(request, user);
      await onboardSwipe(request, token);
      accounts.push({ ...user, token });
    }
    const [host, viewer] = accounts as [(typeof accounts)[number], (typeof accounts)[number]];
    const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

    const page = async (token: string): Promise<Page> => {
      const context = await browser.newContext({
        baseURL: base,
        permissions: ['camera', 'microphone'],
      });
      open.push(context);
      await installProbe(context);
      await bridgeLiveSocket(context, API_URL, base);
      await signInWithToken(context, base, token);
      return context.newPage();
    };

    // The host starts with the page as it comes: the sentence says it is recorded.
    const hostPage = await page(host.token);
    await hostPage.goto('/es/live/go');
    await expect(
      hostPage.getByText('se graban en tu archivo privado durante 30 días'),
    ).toBeVisible();
    await hostPage.getByLabel('Título (opcional)').fill('Directo grabado');
    await hostPage.getByRole('button', { name: 'Empezar directo' }).click();
    await expect(hostPage.getByRole('button', { name: 'Finalizar directo' })).toBeVisible({
      timeout: 30_000,
    });
    const list = await request.get(`${API_URL}/swipe/live`, { headers: auth(host.token) });
    const { items } = (await list.json()) as { items: { id: string; mine: boolean }[] };
    const id = items.find((item) => item.mine)!.id;

    // The recorder joins the room: "Grabado" under the top row, for the host and for a viewer.
    const viewerPage = await page(viewer.token);
    await viewerPage.goto(`/es/live/${id}`);
    await waitForFrames(viewerPage, 0);
    for (const seen of [hostPage, viewerPage]) {
      await expect(seen.getByText('Grabado', { exact: true })).toBeVisible({ timeout: 60_000 });
    }
    await expect(hostPage.getByText('No se graba ahora mismo')).toHaveCount(0);

    // A few pieces of four seconds, then the end.
    await hostPage.waitForTimeout(14_000);
    await hostPage.getByRole('button', { name: 'Finalizar directo' }).click();
    await hostPage
      .getByRole('dialog', { name: '¿Finalizar tu directo?' })
      .getByRole('button', { name: 'Finalizar directo' })
      .click();
    await expect(hostPage.getByRole('heading', { name: 'Tu directo ha terminado' })).toBeVisible();
    // The ended page does not say that nothing was saved, and has the way to the recordings.
    await expect(hostPage.getByText('No se ha guardado ningún vídeo ni audio.')).toHaveCount(0);
    await expect(hostPage.getByRole('link', { name: 'Grabaciones' })).toBeVisible({
      timeout: 20_000,
    });

    // The pieces are joined into one file, which becomes ready.
    let recording: Recording | undefined;
    await expect
      .poll(
        async () => {
          const answer = await request.get(`${API_URL}/swipe/live-recordings`, {
            headers: auth(host.token),
          });
          const { items: found } = (await answer.json()) as { items: Recording[] };
          recording = found.find((item) => item.liveId === id);
          return recording?.ready === true;
        },
        { timeout: 120_000, intervals: [2_000] },
      )
      .toBe(true);
    expect(recording!.durationS).toBeGreaterThan(5);
    expect(recording!.sizeBytes).toBeGreaterThan(10_000);

    // Only the host reads it.
    const stranger = await request.get(`${API_URL}/swipe/live-recordings/${recording!.id}/video`, {
      headers: auth(viewer.token),
    });
    expect(stranger.status()).toBe(404);

    // The file itself, probed: one video stream with a picture, one audio stream, a real length.
    const file = await request.get(`${API_URL}/swipe/live-recordings/${recording!.id}/video`, {
      headers: auth(host.token),
    });
    expect(file.status()).toBe(200);
    const path = join(folder, 'live.mp4');
    await writeFile(path, await file.body());
    const probe = await run('ffprobe', [
      '-v',
      'error',
      '-show_entries',
      'stream=codec_type,width,height:format=duration',
      '-of',
      'json',
      path,
    ]);
    const info = JSON.parse(probe.stdout) as {
      streams: { codec_type: string; width?: number; height?: number }[];
      format: { duration: string };
    };
    const video = info.streams.filter((stream) => stream.codec_type === 'video');
    const audio = info.streams.filter((stream) => stream.codec_type === 'audio');
    expect(video).toHaveLength(1);
    expect(video[0]!.width).toBeGreaterThan(0);
    expect(video[0]!.height).toBeGreaterThan(video[0]!.width!);
    expect(audio).toHaveLength(1);
    expect(Number(info.format.duration)).toBeGreaterThan(5);
    // A picture and a sound, not a black screen and silence: Chrome's fake camera draws a moving picture
    // and its fake microphone beeps. ffmpeg reads the whole file and tells what it saw and heard.
    const heard = await run('ffmpeg', [
      '-hide_banner',
      '-nostats',
      '-i',
      path,
      '-vf',
      'blackdetect=d=0.5:pic_th=0.98',
      '-af',
      'volumedetect',
      '-f',
      'null',
      '-',
    ]).then((done) => done.stderr);
    const duration = Number(info.format.duration);
    const black = [...heard.matchAll(/black_duration:([0-9.]+)/g)].reduce(
      (sum, found) => sum + Number(found[1]),
      0,
    );
    // Some black at the very start is allowed (the first keyframe); the picture is not black throughout.
    expect(black, heard).toBeLessThan(duration * 0.5);
    const loudest = /max_volume: (-?[0-9.]+) dB/.exec(heard);
    expect(loudest, heard).not.toBeNull();
    // Silence reads about -91 dB; the beep is far above that.
    expect(Number(loudest![1]), heard).toBeGreaterThan(-50);

    // The host deletes it from the archive: gone for them at once.
    const removed = await request.delete(`${API_URL}/swipe/live-recordings/${recording!.id}`, {
      headers: auth(host.token),
    });
    expect(removed.status()).toBe(204);
    const gone = await request.get(`${API_URL}/swipe/live-recordings/${recording!.id}`, {
      headers: auth(host.token),
    });
    expect(gone.status()).toBe(404);
  } finally {
    await leave();
    await rm(folder, { recursive: true, force: true });
    for (const user of accounts) await deleteNeoqlickUser(request as APIRequestContext, user);
  }
});
