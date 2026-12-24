import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ usePathname: () => '/en/swipe/matches/m2' }));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

import type { SwipeMatch } from '@/lib/api/swipe';
import { MatchList, type MatchLabels } from './MatchList';

const labels: MatchLabels = {
  you: 'You',
  noMessages: 'None yet',
  sharedLive: 'Shared a Live',
  verified: 'Verified',
  profile: 'Profile',
  album: (n) => `${n} private`,
  unread: (n) => `${n} new`,
  viewProfileOf: (nick) => `View ${nick}`,
  live: 'LIVE',
  liveOf: (nick) => `${nick} is live`,
};
const match = (id: string, nickname: string) =>
  ({
    id,
    partner: { nickname, photoId: null, verified: false, albumPhotos: 0 },
    lastMessage: null,
    unread: 0,
  }) as unknown as SwipeMatch;
const withPhoto = (id: string, nickname: string) => {
  const one = match(id, nickname);
  return { ...one, partner: { ...one.partner, photoId: `photo-${id}` } } as SwipeMatch;
};
const matches = [match('m1', 'ana'), match('m2', 'ben')];
const html = (compact: boolean) =>
  renderToStaticMarkup(
    <MatchList locale="en" matches={matches} blur={false} compact={compact} labels={labels} />,
  );

describe('MatchList', () => {
  it('marks only the open chat with aria-current', () => {
    const out = html(true);
    expect(out.match(/aria-current="page"/g)).toHaveLength(1);
    expect(out).toMatch(
      /href="\/swipe\/matches\/m2"[^>]*aria-current="page"|aria-current="page"[^>]*href="\/swipe\/matches\/m2"/,
    );
  });

  it('keeps the separate profile link on the page and drops it beside a chat', () => {
    expect(html(false)).toContain('View ana');
    expect(html(true)).not.toContain('View ana');
  });

  it('loads the avatars of the list beside a chat lazily, and the page list as usual', () => {
    const photos = [withPhoto('m1', 'ana')];
    const out = (compact: boolean) =>
      renderToStaticMarkup(
        <MatchList locale="en" matches={photos} blur={false} compact={compact} labels={labels} />,
      );
    expect(out(true)).toContain('loading="lazy"');
    expect(out(false)).not.toContain('loading=');
  });

  describe('the last message of a shared Live', () => {
    const last = (lastMessage: unknown) =>
      renderToStaticMarkup(
        <MatchList
          locale="en"
          matches={[{ ...match('m1', 'ana'), lastMessage } as SwipeMatch]}
          blur={false}
          labels={labels}
        />,
      );

    it('says "Shared a Live", never the empty text, and with "You:" when it is mine', () => {
      const theirs = last({ text: '', mine: false, at: 'x', liveShare: true });
      expect(theirs).toContain('<span>Shared a Live</span>');
      expect(last({ text: '', mine: true, at: 'x', liveShare: true })).toContain(
        'You: Shared a Live',
      );
    });

    it('shows the text of any other message, also from an API that sends no liveShare', () => {
      expect(last({ text: 'hola', mine: false, at: 'x' })).toContain('<span>hola</span>');
      expect(last({ text: 'hola', mine: false, at: 'x', liveShare: false })).not.toContain(
        'Shared a Live',
      );
    });
  });

  describe('a match who is live', () => {
    const live = (id: string, nickname: string, liveId: string | null | undefined) => {
      const one = withPhoto(id, nickname);
      return { ...one, partner: { ...one.partner, liveId } } as SwipeMatch;
    };
    const out = (list: SwipeMatch[], compact = false) =>
      renderToStaticMarkup(
        <MatchList locale="en" matches={list} blur={false} compact={compact} labels={labels} />,
      );
    const nested = (markup: string) => /<a\b(?:(?!<\/a>)[\s\S])*<a\b/.test(markup);

    it('has the ring, the text LIVE and a face that is its own link to the Live, beside the chat link', () => {
      const markup = out([live('m1', 'ana', 'L1')]);
      expect(markup).toMatch(/<a href="\/en\/live\/L1"[^>]*aria-label="ana is live"/);
      expect(markup).toContain('>LIVE<');
      expect(markup).toContain('href="/swipe/matches/m1"');
      expect(nested(markup)).toBe(false);
      // The chat link has no second avatar of its own.
      expect(markup.match(/<img /g)).toHaveLength(1);
    });

    it('does the same in the list beside a chat', () => {
      const markup = out([live('m1', 'ana', 'L1')], true);
      expect(markup).toContain('href="/en/live/L1"');
      expect(nested(markup)).toBe(false);
    });

    it('has nothing of it for a match who is not live, or an API that sends no liveId', () => {
      for (const liveId of [null, undefined]) {
        const markup = out([live('m1', 'ana', liveId)]);
        expect(markup).not.toContain('/live/');
        expect(markup).not.toContain('LIVE');
        expect(markup).toContain('/en/swipe/img/photo-m1');
      }
    });
  });
});
