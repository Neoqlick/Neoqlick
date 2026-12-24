import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { SwipeShareCard } from '@/lib/api/swipe';

vi.mock('next-intl', () => ({
  useTranslations: (namespace: string) => (key: string, values?: Record<string, unknown>) =>
    `${namespace}.${key}${values ? ` ${JSON.stringify(values)}` : ''}`,
}));
const own = vi.hoisted(() => ({ host: false }));
vi.mock('@/i18n/webapp-context', () => ({ useOwnHost: () => own.host }));

import { LiveShareCard } from './LiveShareCard';

const live: SwipeShareCard = {
  messageId: 's',
  state: 'live',
  live: { id: 'L1', title: 'Late', host: { nickname: 'ana', verified: true, photoId: 'p1' } },
};
const html = (card: SwipeShareCard | undefined, blur = false) =>
  renderToStaticMarkup(<LiveShareCard locale="es" card={card} blur={blur} />);

describe('the card of a Live shared in a chat', () => {
  it('is one link to the room, named by who is live, with the face, name, title and LIVE', () => {
    const out = html(live);
    expect(out.match(/<a /g)).toHaveLength(1);
    expect(out).toContain('href="/es/swipe/live/L1"');
    expect(out).toContain(
      'aria-label="Swipe.chat.liveCard.by {&quot;nickname&quot;:&quot;ana&quot;}"',
    );
    expect(out).toContain('ana');
    expect(out).toContain('Late');
    expect(out).toContain('/es/swipe/img/p1');
    expect(out).toContain('Swipe.chat.liveCard.live');
    expect(out).toContain('Swipe.chat.liveCard.watch');
  });

  it('links to the room of the host of the Swipe site on its own host', () => {
    own.host = true;
    expect(html(live)).toContain('href="/es/live/L1"');
    own.host = false;
  });

  it('has no title line for a Live with none', () => {
    const bare = {
      ...live,
      live: { ...(live as { live: object }).live, title: null },
    } as SwipeShareCard;
    expect(html(bare)).not.toContain('null');
  });

  it('blurs the face as every face is, when the person asked for it', () => {
    expect(html(live, true)).not.toBe(html(live, false));
  });

  it('is plain text with the name once it ended, and no link', () => {
    const out = html({ messageId: 's', state: 'ended', live: { host: { nickname: 'ana' } } });
    expect(out).not.toContain('<a ');
    expect(out).toContain('ana');
    expect(out).toContain('Swipe.chat.liveCard.ended');
  });

  it('says it is not available, with no link and no name, for an unavailable one or none', () => {
    for (const card of [{ messageId: 's', state: 'unavailable' } as SwipeShareCard, undefined]) {
      const out = html(card);
      expect(out).not.toContain('<a ');
      expect(out).toContain('Swipe.chat.liveCard.unavailable');
    }
  });
});
