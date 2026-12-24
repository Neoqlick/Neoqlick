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
  return { id, ref: id.toUpperCase(), width: 600, height: 800 };
}

function person(name: string, extra: Partial<SwipeCard>, ...ids: string[]): SwipeCard {
  const [first, ...rest] = ids;
  return {
    ...photo(first!),
    photos: [photo(first!), ...rest.map(photo)],
    nickname: name,
    gender: 'WOMAN',
    interests: [],
    bio: 'Hola',
    verified: true,
    lovesYou: true,
    ...extra,
  };
}

const OK: VoteResult = { ok: true, match: null, recorded: true };

describe('SwipeDeck: a person’s profile in a dialog, from the card', () => {
  let container: HTMLDivElement;
  let root: Root;

  const voteAction = vi.fn<ComponentProps<typeof SwipeDeck>['voteAction']>();
  const undoAction = vi.fn<ComponentProps<typeof SwipeDeck>['undoAction']>();
  const moreAction = vi.fn<ComponentProps<typeof SwipeDeck>['moreAction']>();
  const reportAction = vi.fn<ComponentProps<typeof SwipeDeck>['reportAction']>();
  const blockAction = vi.fn<ComponentProps<typeof SwipeDeck>['blockAction']>();
  const showModal = vi.fn<() => void>();
  const fetchSpy = vi.fn();
  const back = vi.spyOn(window.history, 'back');
  const push = vi.spyOn(window.history, 'pushState');

  const three = () => [
    person('Ana', { age: 34, country: 'ES' }, 'a1', 'a2', 'a3'),
    person('Bea', { age: 28, country: 'FR' }, 'b1', 'b2'),
    person('Cora', {}, 'c1'),
  ];

  async function render(props: Partial<ComponentProps<typeof SwipeDeck>> = {}) {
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
          superLikesLeft={3}
          blur={false}
          {...props}
        />,
      );
    });
  }

  async function click(element: Element | null) {
    expect(element, 'the element to click').not.toBeNull();
    await act(async () => {
      element!.dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }),
      );
    });
  }

  async function press(key: string, target: Element = document.body) {
    await act(async () => {
      target.dispatchEvent(new KeyboardEvent('keydown', { key, cancelable: true, bubbles: true }));
    });
  }

  /** A press and release on `target`, as the card sees them (the card captures the pointer). */
  async function tap(
    target: Element,
    {
      dx = 0,
      dy = 0,
      button = 0,
      primary = true,
      through = 0,
      clickOn = target as Element | null,
    } = {},
  ): Promise<void> {
    const at = (x: number, y: number) => ({
      bubbles: true,
      pointerId: 1,
      clientX: x,
      clientY: y,
      button,
      isPrimary: primary,
    });
    await act(async () => {
      target.dispatchEvent(new PointerEvent('pointerdown', at(100, 100)));
    });
    if (through > 0) {
      await act(async () => {
        target.dispatchEvent(new PointerEvent('pointermove', at(100 + through, 100)));
      });
    }
    await act(async () => {
      target.dispatchEvent(new PointerEvent('pointermove', at(100 + dx, 100 + dy)));
    });
    await act(async () => {
      target.dispatchEvent(new PointerEvent('pointerup', at(100 + dx, 100 + dy)));
    });
    // The browser's click comes after the release, on what is under the finger by then.
    if (clickOn && button === 0) {
      await act(async () => {
        clickOn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      });
    }
  }

  const dialog = () => container.querySelector('dialog');
  const link = (name = 'ana') => container.querySelector<HTMLAnchorElement>(`a[href="/${name}"]`);
  const frame = () => container.querySelector('[data-profile-tap]')!;
  const byLabel = (label: string) => container.querySelector(`button[aria-label^="${label}"]`);
  /** A button of the dialog by its text (a text with values is matched up to them). */
  const inDialog = (text: string) =>
    [...(dialog()?.querySelectorAll('button') ?? [])].find(
      (button) => button.textContent === text || button.textContent?.startsWith(`${text} {`),
    ) ?? null;
  const cardShown = () =>
    container
      .querySelector('div[style] img[src*="/swipe/img/"]:not([aria-hidden])')
      ?.getAttribute('src')
      ?.split('/')
      .pop();
  const undoDisabled = () => (byLabel('Swipe.deck.undo') as HTMLButtonElement).disabled;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    voteAction.mockReset().mockResolvedValue(OK);
    undoAction.mockReset();
    moreAction.mockReset().mockResolvedValue([]);
    reportAction.mockReset().mockResolvedValue({ ok: true });
    blockAction.mockReset().mockResolvedValue({ ok: true });
    showModal.mockReset().mockImplementation(function (this: HTMLDialogElement) {
      this.setAttribute('open', '');
    });
    HTMLDialogElement.prototype.showModal = showModal;
    Element.prototype.setPointerCapture = vi.fn();
    back.mockReset().mockImplementation(() => {});
    push.mockClear();
    fetchSpy.mockReset();
    vi.stubGlobal('fetch', fetchSpy);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  describe('the Live ring', () => {
    const LIVE = '33333333-3333-4333-8333-333333333333';
    const ringLinks = () =>
      Array.from(container.querySelectorAll<HTMLAnchorElement>('a[href*="/live/"]'));

    it('is a small ringed face in the name row of a card whose person is live, a link to the Live', async () => {
      await render({ initial: [person('Ana', { liveId: LIVE }, 'a1'), person('Bea', {}, 'b1')] });
      const links = ringLinks();
      expect(links).toHaveLength(1);
      expect(links[0]!.getAttribute('href')).toBe(`/en/live/${LIVE}`);
      expect(links[0]!.getAttribute('aria-label')).toBe('Swipe.live.ringLabel {"name":"Ana"}');
      // In the info below the photo, beside the name, never over the photo and never inside a link.
      const name = container.querySelector('p[class*="nickname"]')!;
      expect(name.parentElement!.contains(links[0]!)).toBe(true);
      expect(links[0]!.parentElement!.closest('a')).toBeNull();
      const frame = container.querySelector('img')!.parentElement!;
      expect(frame.contains(links[0]!)).toBe(false);
    });

    it('is not drawn for a person who is not live, with no liveId (an older API) or a null one', async () => {
      await render({ initial: [person('Ana', {}, 'a1')] });
      expect(ringLinks()).toHaveLength(0);
      await render({ initial: [person('Ana', { liveId: null }, 'a1')] });
      expect(ringLinks()).toHaveLength(0);
    });

    it('goes with the next card: Bea, who is not live, has none', async () => {
      await render({ initial: [person('Ana', { liveId: LIVE }, 'a1'), person('Bea', {}, 'b1')] });
      await press('ArrowLeft');
      expect(ringLinks()).toHaveLength(0);
    });
  });

  it('has a visible "View profile" link to the short address, and no dialog until it is used', async () => {
    await render();
    expect(link()?.textContent).toBe('Swipe.profileView.viewProfile');
    expect(container.querySelectorAll('dialog')).toHaveLength(0);
  });

  it('opens the dialog from the link with the card’s own data: no request, no navigation, no ad', async () => {
    await render();
    const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    await act(async () => {
      link()!.dispatchEvent(event);
    });
    expect(event.defaultPrevented).toBe(true);
    expect(showModal).toHaveBeenCalledTimes(1);
    const text = dialog()!.textContent!;
    expect(text).toContain('Ana');
    expect(text).toContain('Swipe.profileView.age {"age":34}');
    expect(text).toContain('Spain');
    expect(text).toContain('Swipe.deck.lovesYou');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(moreAction).not.toHaveBeenCalled();
    expect(dialog()!.innerHTML).not.toMatch(/ad-zone|exoclick|AdZone/i);
    expect(container.querySelector('link[rel="prefetch"]')).toBeNull();
  });

  it('leaves the browser its own ways with the link: a new tab, a middle click', async () => {
    await render();
    for (const init of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { button: 1 }]) {
      const event = new MouseEvent('click', {
        bubbles: true,
        cancelable: true,
        button: 0,
        ...init,
      });
      await act(async () => {
        link()!.dispatchEvent(event);
      });
      expect(event.defaultPrevented, JSON.stringify(init)).toBe(false);
    }
    expect(dialog()).toBeNull();
  });

  it('shows no age and no country for a card from an API from before the change', async () => {
    await render({ initial: [...three().reverse()] });
    await click(link('cora'));
    const text = dialog()!.textContent!;
    expect(text).toContain('Cora');
    expect(text).not.toContain('Swipe.profileView.age');
    expect(text).not.toContain('Spain');
  });

  it('opens on a tap on the photo, under 10 px of movement, with the primary button', async () => {
    await render();
    await tap(frame(), { dx: 9, dy: -9 });
    expect(dialog()).not.toBeNull();
  });

  it.each([
    ['a drag of 10 px', { dx: 10 }],
    ['a movement of 10 px up', { dy: -10 }],
    ['a right click', { button: 2 }],
    ['a middle click', { button: 1 }],
    ['a second finger', { primary: false }],
  ])('does not open on %s', async (_, movement) => {
    await render();
    await tap(frame(), movement);
    expect(dialog()).toBeNull();
  });

  it('does not open from a control over the photo, the same selector as the drag', async () => {
    await render();
    const next = byLabel('Swipe.deck.photoNext')!;
    expect(next.closest('[data-profile-tap]')).not.toBeNull();
    await tap(next);
    expect(dialog()).toBeNull();
  });

  it('opens on the click that follows the release, so a touch never falls on what opens under it', async () => {
    await render();
    await tap(frame(), { clickOn: null });
    expect(dialog()).toBeNull();
    await act(async () => {
      frame().dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    expect(dialog()).not.toBeNull();
  });

  it('does not open on a click that no tap came before (a control, a key, a drag)', async () => {
    await render();
    await tap(frame(), { clickOn: null });
    // Another press in between forgets the tap.
    await tap(byLabel('Swipe.deck.photoNext')!);
    expect(dialog()).toBeNull();
    await act(async () => {
      frame().dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    expect(dialog()).toBeNull();
  });

  it('a tap is used once: a click from the keyboard afterwards opens nothing', async () => {
    await render({ blur: true });
    await tap(frame());
    expect(dialog()).toBeNull();
    // Enter on a button of the card is a click with no press before it.
    await click(byLabel('Swipe.deck.photoNext'));
    await click(frame());
    expect(dialog()).toBeNull();
  });

  it('a drag that comes back to where it started is a drag', async () => {
    await render();
    await tap(frame(), { through: 90 });
    expect(dialog()).toBeNull();
    expect(voteAction).not.toHaveBeenCalled();
  });

  it('an undo that arrives while a profile is open closes it: no action goes to another person', async () => {
    let finish: (result: { ok: true; card: SwipeCard }) => void = () => {};
    undoAction.mockReturnValueOnce(
      new Promise((resolve) => (finish = resolve as typeof finish)) as never,
    );
    await render();
    await click(byLabel('Swipe.deck.like'));
    await click(byLabel('Swipe.deck.undo'));
    await click(link('bea'));
    expect(dialog()).not.toBeNull();
    await act(async () => finish({ ok: true, card: person('Ana', {}, 'a1', 'a2', 'a3') }));
    expect(cardShown()).toBe('a1');
    expect(dialog()).toBeNull();
  });

  it('a report of one person that arrives late does not close the profile of the next', async () => {
    let finish: (result: { ok: boolean }) => void = () => {};
    reportAction.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    await render();
    const open = [...container.querySelectorAll('button')].find(
      (button) => button.textContent === 'Swipe.deck.report',
    )!;
    await click(open);
    await click(container.querySelector('[data-testid="send-report"]'));
    await click(byLabel('Swipe.deck.skip'));
    await click(link('bea'));
    expect(dialog()).not.toBeNull();
    await act(async () => finish({ ok: true }));
    expect(dialog()).not.toBeNull();
  });

  it('does not open from the card outside the photo', async () => {
    await render();
    await tap(container.querySelector('p')!);
    expect(dialog()).toBeNull();
  });

  it('with the photo blurred, the first tap reveals it and the next opens the profile', async () => {
    await render({ blur: true });
    const blurred = () => /blurred/.test(container.querySelector('img')?.className ?? '');
    expect(blurred()).toBe(true);
    await tap(frame());
    expect(blurred()).toBe(false);
    expect(dialog()).toBeNull();
    await tap(frame());
    expect(dialog()).not.toBeNull();
  });

  it('votes from the dialog with the photo on screen, through the deck’s own vote', async () => {
    await render();
    await click(link());
    await click(dialog()!.querySelector('button[aria-label="Swipe.deck.photoNext"]'));
    await click(inDialog('Swipe.deck.like'));
    expect(voteAction).toHaveBeenCalledWith('a2', true, false);
    expect(dialog()).toBeNull();
    // The next person, at their first photo, and the undo is the deck's own.
    expect(cardShown()).toBe('b1');
    expect(undoDisabled()).toBe(false);
  });

  it('passes and loves from the dialog like the buttons of the card', async () => {
    await render();
    await click(link());
    await click(inDialog('Swipe.profileView.pass'));
    expect(voteAction).toHaveBeenLastCalledWith('a1', false, false);
    await click(link('bea'));
    await click(inDialog('Swipe.deck.love'));
    expect(voteAction).toHaveBeenLastCalledWith('b1', true, true);
  });

  it('keeps `recorded: false` and a vanished person quiet, as the deck does', async () => {
    voteAction.mockResolvedValueOnce({ ok: true, match: null, recorded: false });
    voteAction.mockResolvedValueOnce({ ok: false, gone: true });
    await render();
    await click(link());
    await click(inDialog('Swipe.deck.like'));
    await click(link('bea'));
    await click(inDialog('Swipe.deck.like'));
    expect(container.textContent).not.toContain('voteError');
    expect(undoDisabled()).toBe(true);
  });

  it('does not vote with the global keys while it is open, and does again once closed', async () => {
    await render();
    await click(link());
    for (const key of ['ArrowRight', 'ArrowLeft', 'ArrowUp', 'PageDown']) {
      await press(key);
      await press(key, dialog()!.querySelector('button')!);
    }
    expect(voteAction).not.toHaveBeenCalled();
    expect(cardShown()).toBe('a1');
    await click(inDialog('Swipe.profileView.close'));
    await press('ArrowRight');
    expect(voteAction).toHaveBeenCalledWith('a1', true, false);
  });

  it('puts the Close button first, so the focus goes in, and Escape and Close close it', async () => {
    await render();
    await click(link());
    expect(dialog()!.querySelector('button')!.textContent).toBe('Swipe.profileView.close');
    expect(document.activeElement).toBe(dialog()!.querySelector('button'));
    const escape = new Event('cancel', { cancelable: true });
    await act(async () => {
      dialog()!.dispatchEvent(escape);
    });
    // The page, not the browser, closes it (it may have to take the history entry back first).
    expect(escape.defaultPrevented).toBe(true);
    expect(dialog()).toBeNull();
    await click(link());
    expect(dialog()).not.toBeNull();
    await click(inDialog('Swipe.profileView.close'));
    expect(dialog()).toBeNull();
  });

  const pointerDown = async (element: Element | null) => {
    await act(async () => {
      element!.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    });
  };

  it('closes on a click on the backdrop and not on a click inside', async () => {
    await render();
    await click(link());
    await click(dialog()!.querySelector('h2'));
    expect(dialog()).not.toBeNull();
    await pointerDown(dialog());
    await click(dialog());
    expect(dialog()).toBeNull();
  });

  it('does not close when a press began inside and the click ends on the backdrop (a drag)', async () => {
    await render();
    await click(link());
    // As a drag that starts in the photo cropper and ends over the backdrop: the click lands on
    // the dialog, but the press began on its content.
    await pointerDown(dialog()!.querySelector('h2'));
    await click(dialog());
    expect(dialog()).not.toBeNull();
    // A later, real click on the backdrop still closes it.
    await pointerDown(dialog());
    await click(dialog());
    expect(dialog()).toBeNull();
  });

  it('returns the focus to the link when it closes, also when a tap opened it', async () => {
    await render();
    link()!.focus();
    await click(link());
    await click(inDialog('Swipe.profileView.close'));
    expect(document.activeElement).toBe(link());
    (document.activeElement as HTMLElement).blur();
    await tap(frame());
    await click(inDialog('Swipe.profileView.close'));
    expect(document.activeElement).toBe(link());
  });

  it('is one history entry: the phone’s back button closes it and stays on the deck', async () => {
    await render();
    await click(byLabel('Swipe.deck.photoNext'));
    await click(link());
    expect(push).toHaveBeenCalledTimes(1);
    // The address does not change: the third argument is absent.
    expect(push.mock.calls[0]![2]).toBeUndefined();
    await act(async () => {
      window.dispatchEvent(new Event('popstate'));
    });
    expect(dialog()).toBeNull();
    // It was the browser that went back: the deck must not go back a second time.
    expect(back).not.toHaveBeenCalled();
    // The deck is where it was: the same person, the same photo.
    expect(cardShown()).toBe('a2');
    expect(link()).not.toBeNull();
  });

  it('forgets the entry once the browser took it back: nothing else pops the history', async () => {
    await render();
    await click(link());
    await act(async () => {
      window.dispatchEvent(new Event('popstate'));
    });
    // A report from the card afterwards must not go back out of the deck either.
    await click(container.querySelector('button[class*="reportLink"]'));
    await click(container.querySelector('[data-testid="send-report"]'));
    expect(reportAction).toHaveBeenCalled();
    expect(back).not.toHaveBeenCalled();
  });

  it('takes its own history entry back when it is closed from the page', async () => {
    await render();
    await click(link());
    await click(inDialog('Swipe.profileView.close'));
    expect(back).toHaveBeenCalledTimes(1);
    await click(link());
    await click(inDialog('Swipe.deck.like'));
    expect(back).toHaveBeenCalledTimes(2);
  });

  it('reports the photo on screen from the dialog, then the person is gone', async () => {
    await render();
    await click(link());
    await click(dialog()!.querySelector('button[aria-label="Swipe.deck.photoNext"]'));
    await click(inDialog('Swipe.profileView.report'));
    await click(dialog()!.querySelector('[data-testid="send-report"]'));
    expect(reportAction).toHaveBeenCalledWith({ photoId: 'a2', reason: 'SPAM', details: '' });
    expect(dialog()).toBeNull();
    expect(link()).toBeNull();
    expect(link('bea')).not.toBeNull();
    expect(container.textContent).toContain('Swipe.deck.reported');
  });

  it('says in the dialog when a report could not be sent, and keeps the person', async () => {
    reportAction.mockResolvedValueOnce({ ok: false });
    await render();
    await click(link());
    await click(inDialog('Swipe.profileView.report'));
    await click(dialog()!.querySelector('[data-testid="send-report"]'));
    expect(dialog()!.querySelector('[role="alert"]')?.textContent).toBe(
      'Swipe.profileView.reportError',
    );
    expect(link()).not.toBeNull();
  });

  it('asks before it blocks, blocks the photo on screen and takes the person away', async () => {
    await render();
    await click(link());
    await click(dialog()!.querySelector('button[aria-label="Swipe.deck.photoNext"]'));
    await click(inDialog('Swipe.profileView.block'));
    // Only the question so far.
    expect(blockAction).not.toHaveBeenCalled();
    expect(dialog()!.textContent).toContain('Swipe.profileView.blockLead {"nickname":"Ana"}');
    await click(inDialog('Swipe.profileView.blockConfirm'));
    expect(blockAction).toHaveBeenCalledWith({ photoId: 'a2' });
    expect(dialog()).toBeNull();
    expect(link()).toBeNull();
    expect(container.textContent).toContain('Swipe.profileView.blocked');
    // A block, like a report, is not undone by the undo of the last vote.
    expect(undoDisabled()).toBe(true);
  });

  it('cancelling the question blocks nobody; a failed block says so and keeps the person', async () => {
    blockAction.mockResolvedValueOnce({ ok: false });
    await render();
    await click(link());
    await click(inDialog('Swipe.profileView.block'));
    await click(inDialog('Swipe.profileView.cancel'));
    expect(blockAction).not.toHaveBeenCalled();
    await click(inDialog('Swipe.profileView.block'));
    await click(inDialog('Swipe.profileView.blockConfirm'));
    expect(dialog()!.querySelector('[role="alert"]')?.textContent).toBe(
      'Swipe.profileView.blockError',
    );
    expect(link()).not.toBeNull();
  });

  it('shows the age and the country on the card too, and only what the API sent', async () => {
    await render();
    const line = () => container.querySelector('p')!.textContent!;
    expect(line()).toContain('Swipe.profileView.age {"age":34} · Swipe.genders.WOMAN · Spain');
    await act(async () => root.render(null));
    await render({ initial: [...three().reverse()] });
    expect(line()).not.toContain('Swipe.profileView.age');
    expect(line()).not.toContain('Spain');
    expect(line()).toContain('Swipe.genders.WOMAN');
  });

  it('keeps the deck as it was after it closes: same person, same photo, same undo', async () => {
    await render();
    await click(byLabel('Swipe.deck.photoNext'));
    await click(link());
    await click(inDialog('Swipe.profileView.close'));
    expect(cardShown()).toBe('a2');
    expect(undoDisabled()).toBe(true);
    expect(voteAction).not.toHaveBeenCalled();
  });
});
