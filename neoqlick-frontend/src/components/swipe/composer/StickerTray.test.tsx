// @vitest-environment happy-dom
import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { EMOJI } from '@/lib/flash-composer/emoji';

vi.mock('next-intl', async () => (await import('./test-support')).intlMock);

import { StickerTray } from './StickerTray';
import { click, mounted } from './test-support';

const state = mounted();
const T = (name: string) => `FlashComposer.${name}`;

async function open(measure: ((text: string) => number) | null = null) {
  const calls = { onEmoji: vi.fn(), onTime: vi.fn(), onClose: vi.fn() };
  await act(async () => state.root.render(<StickerTray measure={measure} {...calls} />));
  return calls;
}
const buttons = () => [...state.container.querySelectorAll<HTMLButtonElement>('fieldset button')];
const tab = (name: string) =>
  [...state.container.querySelectorAll('button')].find(
    (b) => b.textContent === T(`stickers.tabs.${name}`),
  )!;

describe('the sticker tray', () => {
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
