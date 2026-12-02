import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { SwipeChat } from './SwipeChat';

vi.mock('next-intl', () => ({
  useTranslations: (namespace: string) => (key: string) => `${namespace}.${key}`,
}));
vi.mock('@/i18n/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));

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
