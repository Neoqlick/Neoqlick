// @vitest-environment happy-dom
import { act, type ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { EMOJI } from '@/lib/flash-composer/emoji';

vi.mock('next-intl', async () => (await import('./test-support')).intlMock);

import { StickerTray } from './StickerTray';
import { click, mounted } from './test-support';

const state = mounted();
const T = (name: string) => `FlashComposer.${name}`;

async function open(
  measure: ((text: string) => number) | null = null,
  extra: {
    askBlocked?: ComponentProps<typeof StickerTray>['askBlocked'];
    bakedStopped?: boolean;
    placeBlocked?: 'room' | null;
  } = {},
) {
  const calls = {
    onEmoji: vi.fn(),
    onTime: vi.fn(),
    onAsk: vi.fn(),
    onPlace: vi.fn(),
    onClose: vi.fn(),
  };
  await act(async () =>
    state.root.render(
      <StickerTray
        measure={measure}
        askBlocked={extra.askBlocked ?? {}}
        bakedStopped={extra.bakedStopped ?? false}
        placeBlocked={extra.placeBlocked ?? null}
        {...calls}
      />,
    ),
  );
  return calls;
}
const buttons = () => [...state.container.querySelectorAll<HTMLButtonElement>('fieldset button')];
const tab = (name: string) =>
  [...state.container.querySelectorAll('button')].find(
    (b) => b.textContent === T(`stickers.tabs.${name}`),
  )!;

describe('the sticker tray', () => {
  it('disables Location with its note when there is no room, and sends nothing', async () => {
    const { onPlace } = await open(null, { placeBlocked: 'room', bakedStopped: true });
    const location = tab('place');
    expect(location.getAttribute('aria-disabled')).toBe('true');
    expect(location.getAttribute('aria-describedby')).toBe('place-blocked');
    expect(state.container.querySelector('#place-blocked')!.textContent).toBe(T('stickers.noRoom'));
    await click(location);
    expect(onPlace).not.toHaveBeenCalled();
  });

  it('sends the tap on Location when there is room', async () => {
    const { onPlace } = await open();
    expect(tab('place').getAttribute('aria-disabled')).toBeNull();
    await click(tab('place'));
    expect(onPlace).toHaveBeenCalledTimes(1);
  });

  it('opens on the faces with the first emoji focused, fifteen of them', async () => {
    await open();
    const faces = [...state.container.querySelectorAll('fieldset')[1]!.querySelectorAll('button')];
    expect(faces.map((button) => button.textContent)).toEqual(EMOJI.faces);
    expect(document.activeElement).toBe(faces[0]);
  });

  it('sends the emoji picked', async () => {
    const { onEmoji } = await open();
    await click(buttons().find((button) => button.textContent === EMOJI.faces[3])!);
    expect(onEmoji).toHaveBeenCalledWith(EMOJI.faces[3]);
  });

  it('has a tab for each category and for the time', async () => {
    await open();
    for (const name of ['faces', 'hearts', 'party', 'nature', 'time']) {
      expect(tab(name), name).toBeTruthy();
    }
    await click(tab('hearts'));
    expect(buttons().some((button) => button.textContent === EMOJI.hearts[0])).toBe(true);
  });

  it('leaves out an emoji the device cannot draw, when the measure is to be trusted', async () => {
    const lacking = new Set(EMOJI.faces.slice(0, 3));
    await open((text) => (lacking.has(text) || text === '\u{10FFFE}' ? 40 : 80));
    const shown = buttons()
      .map((button) => button.textContent)
      .filter((text) => EMOJI.faces.includes(text!));
    expect(shown).toEqual(EMOJI.faces.slice(3));
  });

  it('shows them all when nearly everything measures as missing', async () => {
    await open(() => 40);
    const shown = buttons()
      .map((button) => button.textContent)
      .filter((text) => EMOJI.faces.includes(text!));
    expect(shown).toEqual(EMOJI.faces);
  });

  it('offers the time in three styles, each named for a screen reader with the time it shows', async () => {
    const { onTime } = await open();
    await click(tab('time'));
    const choices = buttons().filter((choice) => choice.dataset.style);
    expect(choices.map((choice) => choice.dataset.style)).toEqual(['plain', 'pill', 'mono']);
    expect(choices[1]!.getAttribute('aria-label')).toMatch(/timeStyles\.pill/);
    await click(choices[1]!);
    expect(onTime).toHaveBeenCalledWith('pill', expect.stringMatching(/\d/));
  });

  describe('the Ask tab', () => {
    const ask = (name: string) =>
      buttons().find((button) => button.textContent === T(`stickers.ask.${name}`))!;

    it('has a plain button for a poll, a question, a slider and a mention', async () => {
      const { onAsk } = await open();
      await click(tab('ask'));
      expect(
        buttons()
          .map((button) => button.textContent)
          .filter((text) => text!.startsWith(T('stickers.ask.'))),
      ).toEqual(['poll', 'question', 'slider', 'mention'].map((name) => T(`stickers.ask.${name}`)));
      await click(ask('slider'));
      await click(ask('mention'));
      expect(onAsk.mock.calls).toEqual([['slider'], ['mention']]);
    });

    it('sends nothing for a kind that is at its limit and says why', async () => {
      const { onAsk } = await open(null, {
        askBlocked: { poll: 'asking', question: 'asking', slider: 'asking' },
      });
      await click(tab('ask'));
      expect(ask('poll').getAttribute('aria-disabled')).toBe('true');
      expect(ask('mention').getAttribute('aria-disabled')).toBeNull();
      await click(ask('poll'));
      expect(onAsk).not.toHaveBeenCalled();
      expect(state.container.textContent).toContain('stickers.askingFull');
    });

    it('opens on Ask, and leaves the emoji and the time alone, when there is no room for them', async () => {
      const { onEmoji, onTime, onAsk } = await open(null, { bakedStopped: true });
      expect(ask('poll')).toBeTruthy();
      await click(tab('faces'));
      expect(state.container.textContent).toContain('stickers.noRoom');
      await click(buttons().find((button) => button.textContent === EMOJI.faces[0])!);
      expect(onEmoji).not.toHaveBeenCalled();
      await click(tab('time'));
      await click(buttons().find((button) => button.dataset.style)!);
      expect(onTime).not.toHaveBeenCalled();
      await click(tab('ask'));
      await click(ask('question'));
      expect(onAsk).toHaveBeenCalledWith('question');
    });
  });

  it('closes with its button', async () => {
    const { onClose } = await open();
    await click(
      [...state.container.querySelectorAll('button')].find(
        (b) => b.textContent === T('stickers.close'),
      )!,
    );
    expect(onClose).toHaveBeenCalled();
  });
});
