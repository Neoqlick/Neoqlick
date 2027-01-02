// @vitest-environment happy-dom
import { act, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SwipePerson } from '@/lib/api/swipe';
import { PersonPage } from './PersonPage';

const router = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock('next-intl', () => ({
  useTranslations: (namespace: string) => (key: string, values?: Record<string, unknown>) =>
    `${namespace}.${key}${values ? ` ${JSON.stringify(values)}` : ''}`,
}));
vi.mock('@/i18n/navigation', () => ({
  useRouter: () => router,
  Link: ({ href, children, ...props }: ComponentProps<'a'> & { href: string }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));
// The circles' editor reads and writes through Server Actions and refreshes the page.
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('@/app/[locale]/swipe/highlight/actions', () => ({
  readHighlightAction: async () => ({ ok: true, items: [] }),
  editHighlightAction: async () => ({ ok: true, deleted: false }),
  deleteHighlightAction: async () => ({ ok: true }),
}));
vi.mock('./ReportForm', () => ({
  ReportForm: ({ onSend }: { onSend: (reason: string, details: string) => Promise<void> }) => (
    <button type="button" data-testid="send-report" onClick={() => void onSend('SPAM', '')}>
      send
    </button>
  ),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const MATCH = '6a1f5c2e-3a4d-4e6f-8a9b-0c1d2e3f4a5b';

function base(extra: Partial<SwipePerson> = {}): SwipePerson {
  return {
    nickname: 'ana_88',
    verified: true,
    age: 34,
    gender: 'WOMAN',
    country: 'ES',
    interests: [],
    bio: 'Hola',
    lovesYou: false,
    canVote: true,
    matchId: null,
    photos: [
      { id: 'p1', ref: 'P1', width: 600, height: 800 },
      { id: 'p2', ref: 'P2', width: 600, height: 800 },
    ],
    ...extra,
  };
}

describe("PersonPage: a person's address", () => {
  let container: HTMLDivElement;
  let root: Root;
  const voteAction = vi.fn<ComponentProps<typeof PersonPage>['voteAction']>();
  const reportAction = vi.fn<ComponentProps<typeof PersonPage>['reportAction']>();
  const blockAction = vi.fn<ComponentProps<typeof PersonPage>['blockAction']>();

  async function render(
    person: SwipePerson,
    props: Partial<ComponentProps<typeof PersonPage>> = {},
  ) {
    await act(async () => {
      root.render(
        <PersonPage
          locale="en"
          person={person}
          base="/en"
          blur={false}
          voteAction={voteAction}
          reportAction={reportAction}
          blockAction={blockAction}
          {...props}
        />,
      );
    });
  }
  /** Another person's page: the previous one is gone, with what was open on it. */
  async function clear() {
    await act(async () => root.render(null));
  }
  async function click(element: Element | null) {
    expect(element, 'the element to click').not.toBeNull();
    await act(async () => {
      (element as HTMLElement).click();
    });
  }
  const button = (text: string) =>
    [...container.querySelectorAll('button')].find(
      (b) => b.textContent === text || b.textContent?.startsWith(`${text} {`),
    ) ?? null;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    router.push.mockReset();
    voteAction.mockReset().mockResolvedValue({ ok: true, match: null, recorded: true });
    reportAction.mockReset().mockResolvedValue({ ok: true });
    blockAction.mockReset().mockResolvedValue({ ok: true });
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('is the whole page: the name is the one h1, with no ad', async () => {
    await render(base());
    expect(container.querySelectorAll('h1')).toHaveLength(1);
    expect(container.querySelector('h1')?.textContent).toContain('ana_88');
    expect(container.innerHTML).not.toMatch(/AdZone|ad-zone|exoclick/i);
  });

  it('likes, loves and passes with the photo on screen, then goes back to the deck', async () => {
    await render(base());
    await click(container.querySelector('button[aria-label="Swipe.deck.photoNext"]'));
    await click(button('Swipe.deck.like'));
    expect(voteAction).toHaveBeenCalledWith('p2', true, false);
    expect(router.push).toHaveBeenCalledWith('/swipe/deck');
    await click(button('Swipe.deck.love'));
    expect(voteAction).toHaveBeenLastCalledWith('p2', true, true);
    await click(button('Swipe.profileView.pass'));
    expect(voteAction).toHaveBeenLastCalledWith('p2', false, false);
  });

  it('goes to the chat when the vote made a match', async () => {
    voteAction.mockResolvedValueOnce({ ok: true, match: { id: MATCH, nickname: 'ana_88' } });
    await render(base());
    await click(button('Swipe.deck.like'));
    expect(router.push).toHaveBeenCalledWith(`/swipe/matches/${MATCH}`);
  });

  it('stays, and says so, when the vote failed', async () => {
    voteAction.mockResolvedValueOnce({ ok: false });
    await render(base());
    await click(button('Swipe.deck.like'));
    expect(router.push).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Swipe.deck.voteError');
    voteAction.mockResolvedValueOnce({ ok: false });
    await click(button('Swipe.deck.love'));
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Swipe.deck.voteError');
  });

  it('says to wait a minute on a throttled vote, and stays on the person', async () => {
    voteAction.mockResolvedValueOnce({ ok: false, throttled: true });
    await render(base());
    await click(button('Swipe.deck.love'));
    expect(router.push).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Swipe.deck.waitAMinute');
  });

  it('goes on quietly when the vote did not count or the person is gone', async () => {
    voteAction.mockResolvedValueOnce({ ok: true, match: null, recorded: false });
    await render(base());
    await click(button('Swipe.deck.like'));
    expect(router.push).toHaveBeenLastCalledWith('/swipe/deck');
    voteAction.mockResolvedValueOnce({ ok: false, gone: true });
    await click(button('Swipe.deck.like'));
    expect(router.push).toHaveBeenCalledTimes(2);
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it('keeps the love button enabled after several loves', async () => {
    voteAction.mockResolvedValue({ ok: true, match: null, recorded: true });
    await render(base());
    for (let i = 0; i < 5; i += 1) {
      expect((button('Swipe.deck.love') as HTMLButtonElement).disabled, `love ${i + 1}`).toBe(
        false,
      );
      await click(button('Swipe.deck.love'));
    }
    expect(voteAction).toHaveBeenCalledTimes(5);
    expect(voteAction).toHaveBeenLastCalledWith(expect.any(String), true, true);
    expect((button('Swipe.deck.love') as HTMLButtonElement).disabled).toBe(false);
  });

  it('a living match is talked to and not voted on', async () => {
    await render(base({ canVote: false, matchId: MATCH }));
    expect(container.querySelector(`a[href="/swipe/matches/${MATCH}"]`)?.textContent).toBe(
      'Swipe.profileView.message',
    );
    for (const text of ['Swipe.deck.like', 'Swipe.deck.love', 'Swipe.profileView.pass']) {
      expect(button(text), text).toBeNull();
    }
    expect(button('Swipe.profileView.report')).not.toBeNull();
    expect(button('Swipe.profileView.block')).not.toBeNull();
  });

  it('reports the photo on screen; a match with no photo is reported by the match', async () => {
    await render(base());
    await click(container.querySelector('button[aria-label="Swipe.deck.photoNext"]'));
    await click(button('Swipe.profileView.report'));
    await click(container.querySelector('[data-testid="send-report"]'));
    expect(reportAction).toHaveBeenCalledWith({ photoId: 'p2', reason: 'SPAM', details: '' });
    expect(router.push).toHaveBeenCalledWith('/swipe/deck');
    await clear();
    await render(base({ canVote: false, matchId: MATCH, photos: [] }));
    await click(button('Swipe.profileView.report'));
    await click(container.querySelector('[data-testid="send-report"]'));
    expect(reportAction).toHaveBeenLastCalledWith({
      matchId: MATCH,
      reason: 'SPAM',
      details: '',
    });
    expect(router.push).toHaveBeenLastCalledWith('/swipe/matches');
  });

  it('asks before it blocks; by the photo, or by the match when there is one', async () => {
    await render(base());
    await click(button('Swipe.profileView.block'));
    expect(blockAction).not.toHaveBeenCalled();
    await click(button('Swipe.profileView.blockConfirm'));
    expect(blockAction).toHaveBeenCalledWith({ photoId: 'p1' });
    expect(router.push).toHaveBeenCalledWith('/swipe/deck');
    await clear();
    await render(base({ canVote: false, matchId: MATCH }));
    await click(button('Swipe.profileView.block'));
    await click(button('Swipe.profileView.blockConfirm'));
    expect(blockAction).toHaveBeenLastCalledWith({ matchId: MATCH });
    expect(router.push).toHaveBeenLastCalledWith('/swipe/matches');
  });

  it('says a failed block, and stays', async () => {
    blockAction.mockResolvedValueOnce({ ok: false });
    await render(base());
    await click(button('Swipe.profileView.block'));
    await click(button('Swipe.profileView.blockConfirm'));
    expect(router.push).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      'Swipe.profileView.blockError',
    );
  });

  describe('the Destacado circles above the photos', () => {
    const HIGHLIGHT = '7b2f5c2e-3a4d-4e6f-8a9b-0c1d2e3f4a5c';
    const circles = [{ id: HIGHLIGHT, title: 'Trip', count: 3 }];

    it("shows one circle for each of the person's Destacados, before the photos, as a plain link to the viewer", async () => {
      await render(base({ flashHighlights: circles }));
      const link = container.querySelector(`a[href="/en/highlight/${HIGHLIGHT}"]`);
      expect(link).not.toBeNull();
      expect(link?.getAttribute('aria-label')).toContain('"title":"Trip"');
      expect(link?.getAttribute('aria-label')).toContain('"count":3');
      // The cover goes through the BFF route, and the circle is above the photos.
      expect(link?.querySelector('img')?.getAttribute('src')).toBe(
        `/en/highlight-cover/${HIGHLIGHT}`,
      );
      const section = container.querySelector('section[aria-labelledby="swipe-highlights-title"]')!;
      expect(
        section.compareDocumentPosition(container.querySelector('h1')!) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    });

    it("draws nothing when the person has none, and gives another person's circles no New and no edit", async () => {
      await render(base());
      expect(
        container.querySelector('section[aria-labelledby="swipe-highlights-title"]'),
      ).toBeNull();
      await clear();
      await render(base({ flashHighlights: circles }));
      expect(container.querySelector('a[href^="/en/archive"]')).toBeNull();
      expect(container.querySelector('button[aria-haspopup="dialog"]')).toBeNull();
    });

    it('on my own page: a New circle to the Archive screen in selection mode, and a "…" to edit each', async () => {
      await render(base({ mine: true, canVote: false, flashHighlights: circles }));
      expect(container.querySelector('a[href="/en/archive?select=1"]')).not.toBeNull();
      const more = container.querySelector('button[aria-haspopup="dialog"]');
      expect(more?.getAttribute('aria-label')).toContain('"title":"Trip"');
      await click(more);
      expect(document.querySelector('dialog')).not.toBeNull();
      expect(document.querySelector('dialog')?.textContent).toContain('Swipe.highlights.saveName');
      expect(document.querySelector('dialog')?.textContent).toContain('Swipe.highlights.delete');
    });

    it('even with none yet, my own page has the New circle', async () => {
      await render(base({ mine: true, canVote: false }));
      expect(container.querySelector('a[href="/en/archive?select=1"]')).not.toBeNull();
    });
  });

  it('shows my own page as others see it, with a link to edit it and nothing to do to myself', async () => {
    await render(base({ mine: true, canVote: false, photos: [] }));
    expect(container.querySelector('[role="note"]')?.textContent).toBe(
      'Swipe.profileView.mineLead',
    );
    expect(container.querySelector('a[href="/swipe/me/profile"]')?.textContent).toBe(
      'Swipe.profileView.edit',
    );
    expect(container.textContent).toContain('Swipe.profileView.noPhotos');
    expect(container.querySelectorAll('button')).toHaveLength(0);
  });
});
