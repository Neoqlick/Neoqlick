// @vitest-environment happy-dom
import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { PreparedPhoto } from '@/lib/flash-composer/photo-io';

const env = vi.hoisted(() => ({ loaded: [] as unknown[][] }));

vi.mock('next-intl', async () => (await import('./test-support')).intlMock);
vi.mock('@/components/swipe/PhotoCropper', () => ({ PhotoCropper: () => <div /> }));
vi.mock('@/lib/flash-composer/preview', () => ({ drawFrame: () => true, workingWidth: () => 360 }));
vi.mock('@/lib/flash-composer/overlay-canvas', async (original) => {
  const { halfEm } = await import('@/lib/flash-composer/test-elements');
  return {
    ...(await original<typeof import('@/lib/flash-composer/overlay-canvas')>()),
    createMeasurer: () => halfEm,
    emojiMeasure: () => null,
    browserEnv: () => ({
      load: async (elements: unknown[]) => {
        env.loaded.push(elements);
        return true;
      },
      draw: () => ({ covered: 0, total: 1000, png: async () => new Blob(['x']) }),
    }),
  };
});

import { DEFAULT_TEXT_STYLE, type FlashElement } from '@/lib/flash-composer/elements';
import { MAX_INTERACTIVE } from '@/lib/flash-composer/limits';
import { DEFAULT_BRUSH } from '@/lib/flash-composer/strokes';
import { EditorStep } from './EditorStep';
import { click, key, mounted, NO_PLACES } from './test-support';
import { useElementHistory } from './useElementHistory';

const state = mounted();
const photo = { url: 'blob:x', image: {}, size: { width: 1080, height: 1920 } } as PreparedPhoto;
const T = (name: string) => `FlashComposer.${name}`;
const spies = { said: [] as string[], escape: { current: null as (() => boolean) | null } };
let matches: () => Promise<string[] | null> = async () => [];

function Harness({ initial = [] as FlashElement[] }) {
  const elements = useElementHistory();
  const seeded = elements.elements.length === 0 && initial.length > 0 && !elements.canUndo;
  if (seeded) queueMicrotask(() => elements.commit(initial));
  return (
    <EditorStep
      photo={photo}
      view={{ zoom: 1, cx: 0.5, cy: 0.5 }}
      onView={() => {}}
      filter="NONE"
      onFilter={() => {}}
      readable
      onRetake={() => {}}
      onClose={() => {}}
      onNext={() => {}}
      announce={(text) => spies.said.push(text)}
      elements={elements}
      brush={DEFAULT_BRUSH}
      onBrush={() => {}}
      textStyle={DEFAULT_TEXT_STYLE}
      onTextStyle={() => {}}
      note={null}
      escapeRef={spies.escape}
      listMatches={() => matches()}
      places={NO_PLACES}
    />
  );
}

async function show(initial?: FlashElement[]) {
  spies.said.length = 0;
  env.loaded.length = 0;
  matches = async () => [];
  await act(async () => state.root.render(<Harness initial={initial} />));
}
const named = (label: string) =>
  [...state.container.querySelectorAll<HTMLElement>('button')].find(
    (b) => b.getAttribute('aria-label') === label || b.textContent === label,
  )!;
const elementButtons = () => [
  ...state.container.querySelectorAll<HTMLElement>('[data-element-id]'),
];
const names = () => elementButtons().map((button) => button.getAttribute('aria-label'));
const layer = () =>
  state.container.querySelector('section[aria-label^="FlashComposer.sticker.layer"]');
const field = (label: string) =>
  state.container.querySelector<HTMLInputElement>(`input[aria-label^="${T(label)}"]`)!;
async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function openAsk(kind: string) {
  await click(named(T('editor.addSticker')));
  await click(named(T('stickers.tabs.ask')));
  await click(named(T(`stickers.ask.${kind}`)));
}
async function writePoll(prompt: string, first: string, second: string) {
  await openAsk('poll');
  await type(field('sticker.promptLabel.poll'), prompt);
  await type(field('sticker.optionLabel'), first);
  await type(layer()!.querySelectorAll<HTMLInputElement>('input')[2]!, second);
}

const seeded = (kind: 'poll' | 'question' | 'slider', id: string): FlashElement =>
  ({
    id,
    kind,
    prompt: `P${id}`,
    ...(kind === 'poll' ? { options: ['a', 'b'] } : {}),
    ...(kind === 'slider' ? { emoji: '🔥' } : {}),
    x: 0.5,
    y: 0.5,
    scale: 1,
    rotation: 0,
  }) as FlashElement;

describe('writing a poll on the sticker itself', () => {
  it('opens the sticker with its fields on it and the focus in the first, not a form', async () => {
    await show();
    await openAsk('poll');
    expect(layer()).not.toBeNull();
    expect(document.activeElement).toBe(field('sticker.promptLabel.poll'));
    // The prompt and the two options are the sticker's own three fields.
    expect(layer()!.querySelectorAll('input')).toHaveLength(3);
    expect(layer()!.querySelector('form')).toBeNull();
    expect(layer()!.textContent).toContain(T('sticker.byName'));
  });

  it('is not done until every field is valid: Done says the first thing missing and adds nothing', async () => {
    await show();
    await openAsk('poll');
    const done = named(T('sticker.done'));
    expect(done.getAttribute('aria-disabled')).toBe('true');
    await click(done);
    expect(layer()!.textContent).toContain(T('sticker.problem.prompt'));
    expect(elementButtons()).toHaveLength(0);
    await type(field('sticker.promptLabel.poll'), 'Tea or coffee?');
    await click(done);
    expect(layer()!.textContent).toContain(T('sticker.problem.option1'));
    await type(field('sticker.optionLabel'), 'Tea');
    await click(done);
    expect(layer()!.textContent).toContain(T('sticker.problem.option2'));
    expect(elementButtons()).toHaveLength(0);
  });

  it('refuses two options that differ only in case', async () => {
    await show();
    await writePoll('Which?', 'Tea', 'tEA');
    await click(named(T('sticker.done')));
    expect(layer()!.textContent).toContain(T('sticker.problem.sameOptions'));
    expect(elementButtons()).toHaveLength(0);
  });

  it('puts a finished poll at the centre, named by its prompt, selected, as one undo step', async () => {
    await show();
    await writePoll('Tea or coffee?', 'Tea', 'Coffee');
    await click(named(T('sticker.done')));
    expect(layer()).toBeNull();
    expect(names()).toEqual([`${T('editor.element.poll')} {"prompt":"Tea or coffee?"}`]);
    expect(elementButtons()[0]!.dataset.selected).toBe('true');
    expect(elementButtons()[0]!.style.left).toBe('50%');
    expect(spies.said).toContain(T('editor.announce.stickerAdded'));
    await click(named(T('editor.undo')));
    expect(elementButtons()).toHaveLength(0);
  });

  it('keeps what was there when it is cancelled, by its button or by Escape, and adds nothing', async () => {
    await show();
    await openAsk('question');
    await type(field('sticker.promptLabel.question'), 'Anything');
    await click(named(T('sticker.cancel')));
    expect(layer()).toBeNull();
    expect(elementButtons()).toHaveLength(0);
    await openAsk('slider');
    await act(async () => {
      field('sticker.promptLabel.slider').dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
    });
    expect(layer()).toBeNull();
    expect(elementButtons()).toHaveLength(0);
  });

  it('never keeps a tab or a bidirectional override: they become spaces as it is typed (a line break never gets into an input)', async () => {
    await show();
    await openAsk('question');
    await type(field('sticker.promptLabel.question'), 'a\tb\u202ec');
    expect(field('sticker.promptLabel.question').value).toBe('a b c');
  });

  it('stops at the limit without cutting what is shown', async () => {
    await show();
    await openAsk('question');
    await type(field('sticker.promptLabel.question'), 'x'.repeat(200));
    expect(Array.from(field('sticker.promptLabel.question').value)).toHaveLength(80);
  });

  it('writes a slider with one of the eight emoji', async () => {
    await show();
    await openAsk('slider');
    await type(field('sticker.promptLabel.slider'), 'How much?');
    const picks = [...layer()!.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')];
    expect(picks).toHaveLength(8);
    await click(picks[1]!);
    await click(named(T('sticker.done')));
    expect(elementButtons()[0]!.textContent).toContain('🔥');
  });
});

describe('changing a sticker that is on the frame', () => {
  it('reopens it with its fields from Enter and changes it as one undo step', async () => {
    await show([seeded('poll', 'p1')]);
    await act(async () => void (await Promise.resolve()));
    await key(elementButtons()[0]!, 'Enter');
    expect(field('sticker.promptLabel.poll').value).toBe('Pp1');
    await type(field('sticker.promptLabel.poll'), 'Changed');
    await click(named(T('sticker.done')));
    expect(names()).toEqual([`${T('editor.element.poll')} {"prompt":"Changed"}`]);
    expect(spies.said).toContain(T('editor.announce.stickerChanged'));
    await click(named(T('editor.undo')));
    expect(names()).toEqual([`${T('editor.element.poll')} {"prompt":"Pp1"}`]);
  });

  it('is left as it was when Cancel is pressed', async () => {
    await show([seeded('question', 'q1')]);
    await key(elementButtons()[0]!, 'Enter');
    await type(field('sticker.promptLabel.question'), 'Different');
    await click(named(T('sticker.cancel')));
    expect(names()).toEqual([`${T('editor.element.question')} {"prompt":"Pq1"}`]);
  });
});

describe('the limits', () => {
  it('allows four polls, questions and sliders and then turns the three off with a line that says why', async () => {
    const four = Array.from({ length: MAX_INTERACTIVE }, (_, at) => seeded('question', `q${at}`));
    await show(four);
    await click(named(T('editor.addSticker')));
    await click(named(T('stickers.tabs.ask')));
    for (const kind of ['poll', 'question', 'slider']) {
      expect(named(T(`stickers.ask.${kind}`)).getAttribute('aria-disabled')).toBe('true');
    }
    expect(named(T('stickers.ask.mention')).getAttribute('aria-disabled')).toBeNull();
    expect(state.container.textContent).toContain('stickers.askingFull');
    await click(named(T('stickers.ask.poll')));
    expect(layer()).toBeNull();
  });
});

describe('the meter and the overlay', () => {
  it('shows no meter for stickers alone and gives the overlay none of them to draw', async () => {
    await show([seeded('poll', 'p1'), seeded('slider', 's1')]);
    await act(async () => void (await new Promise((done) => setTimeout(done, 260))));
    expect(state.container.querySelector('meter')).toBeNull();
    // Whatever was asked to load fonts or draw got only baked elements: here, none.
    for (const asked of env.loaded) expect(asked).toEqual([]);
  });
});

describe('mentioning a person', () => {
  const open = async () => {
    await click(named(T('editor.addSticker')));
    await click(named(T('stickers.tabs.ask')));
    await click(named(T('stickers.ask.mention')));
    await act(async () => void (await Promise.resolve()));
  };

  it('offers only the people read as matches, says only they and the author see it, and adds one with a tap', async () => {
    await show();
    matches = async () => ['ana', 'bea'];
    await open();
    expect(state.container.textContent).toContain(T('mention.onlyThem'));
    const people = [...state.container.querySelectorAll<HTMLButtonElement>('ul button')];
    expect(people.map((button) => button.textContent)).toEqual(['@ana', '@bea']);
    await click(people[1]!);
    expect(names()).toEqual([`${T('editor.element.mention')} {"name":"bea"}`]);
    expect(elementButtons()[0]!.style.top).toBe('25%');
    expect(spies.said).toContain(T('editor.announce.mentionAdded'));
  });

  it('does not offer a person again once mentioned', async () => {
    await show();
    matches = async () => ['ana', 'bea'];
    await open();
    await click(state.container.querySelector<HTMLButtonElement>('ul button')!);
    await open();
    expect(
      [...state.container.querySelectorAll('ul button')].map((button) => button.textContent),
    ).toEqual(['@bea']);
  });

  it('says so when there are no matches, and lets an error be tried again', async () => {
    await show();
    await open();
    expect(state.container.textContent).toContain(T('mention.empty'));
    await click(named(T('stickers.close')));
    matches = async () => null;
    await open();
    expect(state.container.textContent).toContain(T('mention.error'));
    matches = async () => ['ana'];
    await click(named(T('mention.retry')));
    await act(async () => void (await Promise.resolve()));
    expect(state.container.querySelector('ul button')!.textContent).toBe('@ana');
  });

  it('shows a search box only above eight people', async () => {
    await show();
    matches = async () => Array.from({ length: 8 }, (_, at) => `p${at}`);
    await open();
    expect(state.container.querySelector('input[type="search"]')).toBeNull();
    await click(named(T('stickers.close')));
    matches = async () => Array.from({ length: 9 }, (_, at) => `p${at}`);
    await open();
    const search = state.container.querySelector<HTMLInputElement>('input[type="search"]')!;
    expect(search).not.toBeNull();
    await type(search, 'p3');
    expect(state.container.querySelectorAll('ul button')).toHaveLength(1);
  });

  it('has no Edit in the Adjust panel: to change a mention the person deletes it', async () => {
    await show();
    matches = async () => ['ana'];
    await open();
    await click(state.container.querySelector<HTMLButtonElement>('ul button')!);
    await click(named(T('editor.adjust')));
    expect(state.container.textContent).not.toContain(T('adjust.edit'));
  });
});
