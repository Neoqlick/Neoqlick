import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string) => key,
  useLocale: () => 'en',
}));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock('./AdZone', () => ({ AdZone: () => <aside>ad</aside> }));
vi.mock('./GroupCall', () => ({ GroupCall: () => <div>group</div> }));

import { VideochatRoom } from './VideochatRoom';

const html = () =>
  renderToStaticMarkup(
    <VideochatRoom wsUrl="ws://x" getTicketAction={vi.fn()} locale="en" myInterests={[]} />,
  );

describe('VideochatRoom before the camera is on', () => {
  it('shows the start panel and a way to the filters', () => {
    const out = html();
    expect(out).toContain('startTitle');
    expect(out).toContain('start</button>');
    expect(out).toContain('href="/videochat/me/search"');
    expect(out).not.toContain('/videochat/settings');
  });

  it('shows no controls, reactions, chat or self view to use', () => {
    const out = html();
    for (const word of [
      'stop</button>',
      'mute</button>',
      'cameraOff',
      'fullScreen',
      'chatSend',
      'reactions',
      'chatLabel',
    ]) {
      expect(out).not.toContain(word);
    }
    expect(out).not.toContain('<form');
    // The camera's video element is there (it holds the stream) but hidden.
    expect(out).toMatch(/<div class="[^"]*local[^"]*" hidden="">/);
    expect(out).not.toContain('role="group"');
  });
});
