import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { SwipeChat } from './SwipeChat';

vi.mock('next-intl', () => ({
  useTranslations: (namespace: string) => (key: string) => `${namespace}.${key}`,
}));
vi.mock('@/i18n/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  Link: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

const noop = vi.fn();
const html = (
  nickname: string,
  extra: { safetyUntil?: string | null; safetyTimerHref?: string } = {},
) =>
  renderToStaticMarkup(
    <SwipeChat
      locale="es"
      matchId="m1"
      nickname={nickname}
      bio={null}
      verified={false}
      safetyUntil={extra.safetyUntil}
      safetyTimerHref={extra.safetyTimerHref}
      initial={[]}
      loadAction={noop}
      sendAction={noop}
      endAction={noop}
      reportAction={noop}
    />,
  );

describe("the match's header links to their profile", () => {
  it('with the short address and a plain link, which is never prefetched', () => {
    const out = html('Ana_88');
    expect(out).toContain('<h1');
    expect(out).toMatch(/<a href="\/ana_88"[^>]*>Ana_88<\/a>/);
    expect(out).not.toContain('Swipe.chat.nowSafety.title');
  });

  it('with the long route and the language for a name that is a page of the host', () => {
    expect(html('deck')).toContain('<a href="/es/swipe/people/deck"');
  });

  it('renders the Now safety card with a same-tab Cruising timer link while safetyUntil is in the future', () => {
    const future = new Date(Date.now() + 3_600_000).toISOString();
    const out = html('Ana_88', {
      safetyUntil: future,
      safetyTimerHref: 'https://cruising.neoqlick.com/es/me/safety#timer',
    });
    expect(out).toContain('Swipe.chat.nowSafety.title');
    expect(out).toContain('href="https://cruising.neoqlick.com/es/me/safety#timer"');
    expect(out).not.toContain('target="_blank"');
  });

  it('hides the Now safety card once safetyUntil has passed', () => {
    const past = new Date(Date.now() - 60_000).toISOString();
    const out = html('Ana_88', {
      safetyUntil: past,
      safetyTimerHref: 'https://cruising.neoqlick.com/es/me/safety#timer',
    });
    expect(out).not.toContain('Swipe.chat.nowSafety.title');
  });
});

describe('the header of a match who is live', () => {
  const withLive = (liveId: string | null) =>
    renderToStaticMarkup(
      <SwipeChat
        locale="es"
        matchId="m1"
        nickname="Ana_88"
        bio={null}
        verified
        liveId={liveId}
        photoId="p1"
        initial={[]}
        loadAction={noop}
        sendAction={noop}
        endAction={noop}
        reportAction={noop}
      />,
    );

  it('has the ring and the word LIVE on the face, which is its own link, beside the name’s link', () => {
    const out = withLive('L1');
    expect(out).toMatch(/<a href="\/es\/live\/L1"[^>]*aria-label="Swipe.live.ringLabel"/);
    expect(out).toContain('Swipe.live.liveBadge');
    expect(out).toMatch(/<a href="\/ana_88"[^>]*>Ana_88<\/a>/);
    expect(/<a\b(?:(?!<\/a>)[\s\S])*<a\b/.test(out)).toBe(false);
  });

  it('has no ring and no extra link when they are not live', () => {
    for (const out of [withLive(null), html('Ana_88')]) {
      expect(out).not.toContain('/live/');
      expect(out).not.toContain('Swipe.live.liveBadge');
    }
  });
});
