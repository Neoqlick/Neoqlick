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
  verified: 'Verified',
  profile: 'Profile',
  album: (n) => `${n} private`,
  unread: (n) => `${n} new`,
  viewProfileOf: (nick) => `View ${nick}`,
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
});
