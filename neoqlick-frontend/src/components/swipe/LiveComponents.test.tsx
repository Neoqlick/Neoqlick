import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  capVideoBitrate,
  isRecoverableLiveClose,
  LIVE_CAMERA,
  LIVE_MAX_VIDEO_BITRATE,
  swipeLiveWsUrl,
} from '@/lib/swipe-live';
import { LiveDirectory } from './LiveDirectory';
import { LiveRings } from './LiveRings';
import { LiveStudio } from './LiveStudio';
import { LiveViewer } from './LiveViewer';

vi.mock('next-intl', () => ({
  useTranslations: (namespace: string) => (key: string) => `${namespace}.${key}`,
}));

vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

const noop = vi.fn();
const sampleStream = {
  id: '11111111-1111-4111-8111-111111111111',
  title: 'Late night Q&A',
  audience: 'DECK' as const,
  viewerCount: 7,
  startedAt: '2026-12-02T18:00:00.000Z',
  fromMatch: false,
  mine: false,
  host: { nickname: 'Luna_22', verified: true, photoId: 'p1' },
};

describe('Swipe Live components', () => {
  it('renders LiveDirectory with empty state and Go Live button', () => {
    const out = renderToStaticMarkup(
      <LiveDirectory locale="es" initial={[]} blur={false} refreshAction={noop} />,
    );
    expect(out).toContain('Swipe.live.empty');
    expect(out).toContain('href="/swipe/live/go"');
  });

  it('renders LiveDirectory with active stream cards and viewer count', () => {
    const out = renderToStaticMarkup(
      <LiveDirectory locale="en" initial={[sampleStream]} blur={false} refreshAction={noop} />,
    );
    expect(out).toContain('Luna_22');
    expect(out).toContain('Late night Q&amp;A');
    expect(out).toContain(`/swipe/live/${sampleStream.id}`);
    expect(out).toContain('/en/swipe/img/p1');
  });

  it('renders LiveRings for active streams on the deck', () => {
    const out = renderToStaticMarkup(
      <LiveRings locale="es" streams={[sampleStream]} blur={false} />,
    );
    expect(out).toContain('Luna_22');
    expect(out).toContain('Swipe.live.liveBadge');
    expect(out).toContain(`/swipe/live/${sampleStream.id}`);
  });

  it('renders LiveStudio setup with the declaration by the button, no ticks and no audience', () => {
    const out = renderToStaticMarkup(
      <LiveStudio locale="en" nickname="Host_1" blur={false} startAction={noop} endAction={noop} />,
    );
    expect(out).toContain('Swipe.live.studio.title');
    expect(out).toContain('Swipe.live.studio.declaration');
    expect(out).not.toMatch(/type="(checkbox|radio)"/);
    expect(out).toContain('Swipe.live.studio.start');
  });

  it('renders LiveViewer with title, reactions bar, comment input and report button', () => {
    const out = renderToStaticMarkup(
      <LiveViewer
        locale="es"
        stream={sampleStream}
        blur={false}
        ticketAction={noop}
        reportAction={noop}
      />,
    );
    expect(out).toContain('Late night Q&amp;A');
    expect(out).toContain('Luna_22');
    expect(out).toContain('Swipe.live.viewer.report');
    expect(out).toContain('Swipe.live.viewer.unmute');
  });

  it('links own active stream in LiveDirectory and LiveRings to /swipe/live/go', () => {
    const ownStream = { ...sampleStream, mine: true };
    const dirOut = renderToStaticMarkup(
      <LiveDirectory locale="es" initial={[ownStream]} blur={false} refreshAction={noop} />,
    );
    const ringsOut = renderToStaticMarkup(
      <LiveRings locale="es" streams={[ownStream]} blur={false} />,
    );
    expect(dirOut).toContain('href="/swipe/live/go"');
    expect(dirOut).not.toContain(`/swipe/live/${ownStream.id}`);
    expect(ringsOut).toContain('href="/swipe/live/go"');
    expect(ringsOut).not.toContain(`/swipe/live/${ownStream.id}`);
  });

  it('shows recovery end button in LiveStudio when an active own stream already exists', () => {
    const ownStream = { ...sampleStream, mine: true };
    const out = renderToStaticMarkup(
      <LiveStudio
        locale="en"
        nickname="Host_1"
        blur={false}
        existingStream={ownStream}
        startAction={noop}
        endAction={noop}
      />,
    );
    expect(out).toContain('Swipe.live.errors.alreadyLive');
    expect(out).toContain('Swipe.live.studio.end');
  });

  it('resolves explicit override WebSocket URL cleanly', () => {
    expect(swipeLiveWsUrl('wss://swipe.neoqlick.com/ws')).toBe('wss://swipe.neoqlick.com/ws');
  });

  it('classifies recoverable vs terminal WebSocket close codes', () => {
    expect(isRecoverableLiveClose(1006)).toBe(true);
    expect(isRecoverableLiveClose(1001)).toBe(true);
    expect(isRecoverableLiveClose(1000)).toBe(false);
    expect(isRecoverableLiveClose(4003)).toBe(false);
    expect(isRecoverableLiveClose(4008)).toBe(false);
    expect(isRecoverableLiveClose(4009)).toBe(false);
  });

  it('caps video sender maxBitrate on peer connections', async () => {
    const setParameters = vi.fn().mockResolvedValue(undefined);
    const fakePc = {
      getSenders: () => [
        { track: { kind: 'audio' }, getParameters: () => ({}), setParameters: vi.fn() },
        {
          track: { kind: 'video' },
          getParameters: () => ({ encodings: [{}] }),
          setParameters,
        },
      ],
    } as unknown as RTCPeerConnection;

    await capVideoBitrate(fakePc, 450_000);
    expect(setParameters).toHaveBeenCalledWith({
      encodings: [{ maxBitrate: 450_000, maxFramerate: 15 }],
    });
  });

  it('asks the host camera for 360p portrait at 15 fps, and caps each viewer at 350 kbps', () => {
    expect(LIVE_CAMERA).toEqual({
      width: { ideal: 360 },
      height: { ideal: 640 },
      frameRate: { ideal: 15 },
    });
    expect(LIVE_MAX_VIDEO_BITRATE).toBe(350_000);
  });
});
