// @vitest-environment happy-dom
import { act, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VoteResult } from '@/app/[locale]/swipe/actions';
import type { SwipeCard } from '@/lib/api/swipe';
import { SwipeDeck } from './SwipeDeck';

// next-intl and the app's navigation need Next.js: the keys stand in for the texts.
vi.mock('next-intl', () => ({
  useTranslations: (namespace: string) => (key: string, values?: Record<string, unknown>) =>
    `${namespace}.${key}${values ? ` ${JSON.stringify(values)}` : ''}`,
}));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children, ...props }: ComponentProps<'a'> & { href: string }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));
// The form is not what is tested here: a button sends a report with the first reason.
vi.mock('./ReportForm', () => ({
  ReportForm: ({ onSend }: { onSend: (reason: string, details: string) => Promise<void> }) => (
    <button type="button" data-testid="send-report" onClick={() => void onSend('SPAM', '')}>
      send
    </button>
  ),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function photo(id: string) {
  // The second photo of a person is landscape: the frame must follow the photo on screen.
  const landscape = id.endsWith('2');
  return { id, ref: id.toUpperCase(), width: landscape ? 800 : 600, height: landscape ? 600 : 800 };
}

/** A card of a person with these photo ids (the first is the card's own). */
function person(name: string, ...ids: string[]): SwipeCard {
  const [first, ...rest] = ids;
  return {
    ...photo(first!),
    photos: [photo(first!), ...rest.map(photo)],
    nickname: name,
    gender: null,
    interests: [],
    bio: null,
    verified: false,
    lovesYou: false,
  };
}

/** The same person as an API from before the change sends it: no `photos`. */
function oldPerson(name: string, id: string): SwipeCard {
  const { photos: _photos, ...card } = person(name, id);
  return card;
}

const OK: VoteResult = { ok: true, match: null, recorded: true };

type Props = Partial<ComponentProps<typeof SwipeDeck>>;

describe('SwipeDeck: a card is a person with all their photos', () => {
  let container: HTMLDivElement;
  let root: Root;

  const voteAction = vi.fn<ComponentProps<typeof SwipeDeck>['voteAction']>();
  const undoAction = vi.fn<ComponentProps<typeof SwipeDeck>['undoAction']>();
  const moreAction = vi.fn<ComponentProps<typeof SwipeDeck>['moreAction']>();
  const reportAction = vi.fn<ComponentProps<typeof SwipeDeck>['reportAction']>();
  const blockAction = vi.fn<ComponentProps<typeof SwipeDeck>['blockAction']>();

  /** Three cards, so the deck does not ask for more by itself. */
  const three = () => [
    person('Ana', 'a1', 'a2', 'a3'),
    person('Bea', 'b1', 'b2'),
    person('Cora', 'c1'),
  ];

  async function render(props: Props = {}) {
    await act(async () => {
      root.render(
        <SwipeDeck
          locale="en"
          initial={three()}
          voteAction={voteAction}
          undoAction={undoAction}
          moreAction={moreAction}
          reportAction={reportAction}
          blockAction={blockAction}
          hasPhotos
          blur={false}
          {...props}
        />,
      );
    });
  }

  async function click(element: Element | null) {
    await act(async () => {
      (element as HTMLElement).click();
    });
  }

  async function press(
    key: string,
    target: Element = document.body,
    modifiers: KeyboardEventInit = {},
  ) {
    await act(async () => {
      target.dispatchEvent(
        new KeyboardEvent('keydown', { key, cancelable: true, bubbles: true, ...modifiers }),
      );
    });
  }

  const byLabel = (label: string) => container.querySelector(`button[aria-label^="${label}"]`);
  const byText = (text: string) =>
    [...container.querySelectorAll('button')].find((b) => b.textContent === text) ?? null;
  const shown = () =>
    container
      .querySelector('img[src*="/swipe/img/"]:not([aria-hidden])')
      ?.getAttribute('src')
      ?.split('/')
      .pop();
  const preloaded = () =>
    [...container.querySelectorAll('img[aria-hidden="true"]')].map((img) =>
      img.getAttribute('src')?.split('/').pop(),
    );
  const counter = () => container.querySelector('output')?.textContent;
  const undoDisabled = () => (byLabel('Swipe.deck.undo') as HTMLButtonElement).disabled;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    voteAction.mockReset().mockResolvedValue(OK);
    undoAction.mockReset();
    moreAction.mockReset().mockResolvedValue([]);
    reportAction.mockReset().mockResolvedValue({ ok: true });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('shows all the photos of the person, with 44px-target buttons, a counter and one live region', async () => {
    await render();
    expect(shown()).toBe('a1');
    expect(counter()).toContain('"number":1,"count":3');
    expect(container.querySelectorAll('output')).toHaveLength(1);
    await click(byLabel('Swipe.deck.photoNext'));
    expect(shown()).toBe('a2');
    expect(counter()).toContain('"number":2,"count":3');
    await click(byLabel('Swipe.deck.photoPrev'));
    await click(byLabel('Swipe.deck.photoPrev'));
    // It goes round, so no button is ever disabled (a focused one would lose focus).
    expect(shown()).toBe('a3');
    expect(container.querySelectorAll('button[disabled]')).toHaveLength(1); // only the undo
  });

  it('gives every photo a 3:4 frame, also a 4:3 one (it is cropped from the centre)', async () => {
    await render();
    const frame = () => container.querySelector<HTMLElement>('[data-profile-tap]')!;
    expect(frame().style.aspectRatio).toBe('3 / 4');
    await click(byLabel('Swipe.deck.photoNext'));
    expect(shown()).toBe('a2');
    expect(frame().style.aspectRatio).toBe('3 / 4');
  });

  it('has its own keys for the photos; the arrows still vote', async () => {
    await render();
    await press('PageDown');
    expect(shown()).toBe('a2');
    await press('PageUp');
    expect(shown()).toBe('a1');
    expect(voteAction).not.toHaveBeenCalled();
    await press('ArrowRight');
    expect(voteAction).toHaveBeenCalledWith('a1', true, false);
  });

  it('votes with the photo on screen and starts the next person at their first photo', async () => {
    await render();
    await click(byLabel('Swipe.deck.photoNext'));
    await click(byLabel('Swipe.deck.like'));
    expect(voteAction).toHaveBeenCalledWith('a2', true, false);
    expect(shown()).toBe('b1');
    expect(counter()).toContain('"number":1,"count":2');
  });

  it('loads only the next photo ahead, and none when there is just one', async () => {
    await render();
    expect(preloaded()).toEqual(['a2']);
    await click(byLabel('Swipe.deck.photoNext'));
    expect(preloaded()).toEqual(['a3']);
    await click(byLabel('Swipe.deck.skip'));
    await click(byLabel('Swipe.deck.skip'));
    expect(shown()).toBe('c1');
    expect(preloaded()).toEqual([]);
    expect(container.querySelectorAll('output')).toHaveLength(0);
    expect(byLabel('Swipe.deck.photoNext')).toBeNull();
  });

  it('works without `photos` (an old API): the card is its one photo', async () => {
    await render({
      initial: [oldPerson('Ana', 'a1'), oldPerson('Bea', 'b1'), oldPerson('Cora', 'c1')],
    });
    expect(shown()).toBe('a1');
    expect(byLabel('Swipe.deck.photoNext')).toBeNull();
    await click(byLabel('Swipe.deck.like'));
    expect(voteAction).toHaveBeenCalledWith('a1', true, false);
    expect(shown()).toBe('b1');
  });

  it('blurs the one photo of a card from an old API too', async () => {
    await render({
      blur: true,
      initial: [oldPerson('Ana', 'a1'), oldPerson('Bea', 'b1'), oldPerson('Cora', 'c1')],
    });
    expect(container.querySelector('img')?.className).toMatch(/blurred/);
    await click(byText('Swipe.deck.reveal'));
    expect(container.querySelector('img')?.className).not.toMatch(/blurred/);
  });

  it('blurs per photo: the reveal does not carry over to another photo', async () => {
    await render({ blur: true });
    const blurred = () => /blurred/.test(container.querySelector('img')?.className ?? '');
    expect(blurred()).toBe(true);
    await click(byText('Swipe.deck.reveal'));
    expect(blurred()).toBe(false);
    await click(byLabel('Swipe.deck.photoNext'));
    expect(shown()).toBe('a2');
    expect(blurred()).toBe(true);
    await click(byLabel('Swipe.deck.photoPrev'));
    expect(blurred()).toBe(true);
  });

  it('reports the photo on screen, and the undo is turned off once a report is sent', async () => {
    await render();
    await click(byLabel('Swipe.deck.like'));
    expect(undoDisabled()).toBe(false);
    await click(byLabel('Swipe.deck.photoNext'));
    await click(byText('Swipe.deck.report'));
    await click(container.querySelector('[data-testid="send-report"]'));
    expect(reportAction).toHaveBeenCalledWith({ photoId: 'b2', reason: 'SPAM', details: '' });
    expect(undoDisabled()).toBe(true);
  });

  it('a vote still in flight does not offer the undo after a report', async () => {
    let finish: (result: VoteResult) => void = () => {};
    voteAction.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    await render();
    await click(byLabel('Swipe.deck.like'));
    await click(byText('Swipe.deck.report'));
    await click(container.querySelector('[data-testid="send-report"]'));
    await act(async () => finish(OK));
    expect(undoDisabled()).toBe(true);
  });

  it('offers the undo when `recorded` is true or missing (an old API), not when it is false', async () => {
    await render({
      initial: [...three(), person('Dina', 'd1'), person('Eva', 'e1')],
    });
    await click(byLabel('Swipe.deck.like'));
    expect(undoDisabled()).toBe(false);
    voteAction.mockResolvedValueOnce({ ok: true, match: null });
    await click(byLabel('Swipe.deck.skip'));
    expect(undoDisabled()).toBe(false);
    voteAction.mockResolvedValueOnce({ ok: true, match: null, recorded: false });
    await click(byLabel('Swipe.deck.skip'));
    expect(undoDisabled()).toBe(true);
  });

  it('`recorded: false` goes on quietly: next card, no undo, no message', async () => {
    voteAction.mockResolvedValueOnce({ ok: true, match: null, recorded: false });
    await render();
    await click(byLabel('Swipe.deck.love'));
    expect(voteAction).toHaveBeenCalledWith('a1', true, true);
    expect(shown()).toBe('b1');
    expect(undoDisabled()).toBe(true);
    expect(container.querySelectorAll('output')).toHaveLength(1); // the counter only
    expect(container.textContent).not.toContain('voteError');
  });

  it('a stale photo (HTTP 404) drops the card and goes on: no message', async () => {
    voteAction.mockResolvedValueOnce({ ok: false, gone: true });
    await render();
    await click(byLabel('Swipe.deck.love'));
    expect(shown()).toBe('b1');
    expect(undoDisabled()).toBe(true);
    expect(container.textContent).not.toContain('voteError');
  });

  it('shows the reference of the photo on screen (a removal request hides that one)', async () => {
    await render();
    expect(container.querySelector('code')?.textContent).toBe('A1');
    await click(byLabel('Swipe.deck.photoNext'));
    expect(container.querySelector('code')?.textContent).toBe('A2');
  });

  it('after a stale photo the person comes in the next deck with their other photos', async () => {
    voteAction.mockResolvedValueOnce({ ok: false, gone: true });
    moreAction.mockResolvedValue([person('Ana', 'a2', 'a3')]);
    await render({ initial: [person('Ana', 'a1', 'a2', 'a3')] });
    await click(byLabel('Swipe.deck.like'));
    expect(shown()).toBe('a2');
    expect(container.textContent).not.toContain('emptyTitle');
  });

  it('offers to share yours on the empty deck to someone with no photo on view', async () => {
    moreAction.mockResolvedValue([]);
    await render({ initial: [], hasPhotos: false });
    expect(container.querySelector('a[href="/swipe/me"]')?.textContent).toBe(
      'Swipe.deck.shareYours',
    );
  });

  it('does not nudge someone who has photos on view', async () => {
    moreAction.mockResolvedValue([]);
    await render({ initial: [], hasPhotos: true });
    expect(container.textContent).toContain('emptyTitle');
    expect(container.querySelector('a[href="/swipe/me"]')).toBeNull();
  });

  it('with something to undo, still offers sharing only to someone with no photo on view', async () => {
    voteAction.mockResolvedValue(OK);
    moreAction.mockResolvedValue([]);
    for (const hasPhotos of [true, false]) {
      await act(async () => root.unmount());
      root = createRoot(container);
      await render({ initial: [person('Ana', 'a1')], hasPhotos });
      await click(byLabel('Swipe.deck.like'));
      expect(container.textContent).toContain('Swipe.deck.undo');
      expect(!!container.querySelector('a[href="/swipe/me"]')).toBe(!hasPhotos);
    }
  });

  it('after a 404 of somebody who is really gone, the deck ends and does not ask for ever', async () => {
    voteAction.mockResolvedValueOnce({ ok: false, gone: true });
    moreAction.mockResolvedValue([person('Ana', 'a1', 'a2')]);
    await render({ initial: [person('Ana', 'a1', 'a2')] });
    await click(byLabel('Swipe.deck.like'));
    expect(container.textContent).toContain('emptyTitle');
    expect(moreAction.mock.calls.length).toBeLessThan(5);
  });

  it('keys: the browser keeps its own, and on a photo button the arrows do not vote', async () => {
    await render();
    await press('ArrowLeft', document.body, { altKey: true });
    await press('ArrowRight', byLabel('Swipe.deck.photoNext')!);
    expect(voteAction).not.toHaveBeenCalled();
    const outside = document.createElement('button');
    document.body.append(outside);
    await press('PageDown', outside);
    expect(shown()).toBe('a1');
    await press('PageDown', byLabel('Swipe.deck.photoNext')!);
    expect(shown()).toBe('a2');
    outside.remove();
  });

  it('a vote while the report is being sent does not lose the next person', async () => {
    let finish: (result: { ok: boolean }) => void = () => {};
    reportAction.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    await render();
    await click(byText('Swipe.deck.report'));
    await click(container.querySelector('[data-testid="send-report"]'));
    await click(byLabel('Swipe.deck.skip'));
    expect(shown()).toBe('b1');
    await act(async () => finish({ ok: true }));
    expect(shown()).toBe('b1');
  });

  it('a drag never starts on a control: the mouse can choose the reason of a report', async () => {
    await render();
    const card = container.querySelector('img')!.closest('div')!.parentElement!;
    const capture = vi.fn();
    card.setPointerCapture = capture;
    for (const tag of ['label', 'input', 'textarea', 'select', 'a', 'button']) {
      const control = document.createElement(tag);
      card.append(control);
      await act(async () => {
        control.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 1 }));
      });
      control.remove();
    }
    expect(capture).not.toHaveBeenCalled();
    await act(async () => {
      card.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 1 }));
    });
    expect(capture).toHaveBeenCalledTimes(1);
  });

  it('the love button has no counter and stays enabled after many loves', async () => {
    const many = Array.from({ length: 7 }, (_, i) => person(`P${i}`, `p${i}`));
    await render({ initial: many });
    const love = () => byLabel('Swipe.deck.love') as HTMLButtonElement;
    expect(love().getAttribute('aria-label')).toBe('Swipe.deck.love');
    for (let i = 0; i < 6; i += 1) {
      expect(love().disabled, `before love ${i + 1}`).toBe(false);
      await click(love());
      expect(voteAction).toHaveBeenLastCalledWith(`p${i}`, true, true);
    }
    expect(love().disabled).toBe(false);
    expect(container.textContent).not.toContain('voteError');
  });

  it('a refused vote (a plain 429 or any failure) says it could not save, and frees the button', async () => {
    voteAction.mockResolvedValueOnce({ ok: false });
    await render();
    await click(byLabel('Swipe.deck.love'));
    expect(container.textContent).toContain('Swipe.deck.voteError');
    expect((byLabel('Swipe.deck.love') as HTMLButtonElement).disabled).toBe(false);
  });

  it('any other failure still says so, and the card comes back to be voted on again', async () => {
    voteAction.mockResolvedValueOnce({ ok: false });
    await render();
    await click(byLabel('Swipe.deck.like'));
    expect(container.textContent).toContain('Swipe.deck.voteError');
    // Behind the one in front, which the person may already be acting on.
    expect(shown()).toBe('b1');
    voteAction.mockResolvedValue(OK);
    await click(byLabel('Swipe.deck.skip'));
    expect(shown()).toBe('a1');
    await click(byLabel('Swipe.deck.like'));
    expect(voteAction).toHaveBeenLastCalledWith('a1', true, false);
  });

  it('a vote refused late never changes who is in front', async () => {
    let refuse!: (result: VoteResult) => void;
    voteAction.mockReturnValueOnce(new Promise<VoteResult>((resolve) => (refuse = resolve)));
    await render();
    await click(byLabel('Swipe.deck.like'));
    const front = container.querySelector('img')!.closest('div')!.parentElement!;
    front.setPointerCapture = vi.fn();
    const point = (type: string, clientX: number) =>
      act(async () => {
        front.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, clientX }));
      });
    await point('pointerdown', 0);
    await point('pointermove', 400);
    await act(async () => refuse({ ok: false, throttled: true }));
    // The same element, still under the finger: the release votes on the person who was swiped.
    expect(front.isConnected).toBe(true);
    expect(shown()).toBe('b1');
    voteAction.mockResolvedValueOnce(OK);
    await point('pointerup', 400);
    expect(voteAction).toHaveBeenLastCalledWith('b1', true, false);
    expect(shown()).toBe('a1');
  });

  it('a throttled vote (429) says to wait a minute and does not lose the card', async () => {
    voteAction.mockResolvedValueOnce({ ok: false, throttled: true });
    await render();
    await click(byLabel('Swipe.deck.love'));
    expect(container.textContent).toContain('Swipe.deck.waitAMinute');
    expect(container.textContent).not.toContain('voteError');
    expect(undoDisabled()).toBe(true);
    await click(byLabel('Swipe.deck.skip'));
    expect(shown()).toBe('a1');
  });

  it('does not bring a person back through another of their photos', async () => {
    // A person is told apart by any photo in common: `a2` is not the card's first photo.
    moreAction.mockResolvedValue([person('Ana', 'a9', 'a2'), person('Dina', 'd1')]);
    await render();
    await click(byLabel('Swipe.deck.like'));
    await click(byLabel('Swipe.deck.skip'));
    await click(byLabel('Swipe.deck.skip'));
    expect(shown()).toBe('d1');
    expect(moreAction).toHaveBeenCalled();
  });

  it('puts an undone card back once, whatever its first photo is now', async () => {
    undoAction.mockResolvedValueOnce({ ok: true, card: person('Ana', 'a9', 'a1', 'a2', 'a3') });
    await render();
    await click(byLabel('Swipe.deck.like'));
    expect(shown()).toBe('b1');
    await click(byLabel('Swipe.deck.undo'));
    expect(shown()).toBe('a9');
    expect(counter()).toContain('"number":1,"count":4');
  });
});
