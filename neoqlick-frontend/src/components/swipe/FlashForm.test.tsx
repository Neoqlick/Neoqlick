// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FormState } from '@/lib/forms';
import { FlashForm } from './FlashForm';

const state = vi.hoisted(() => ({
  compress: async (file: File): Promise<File> => file,
  compressed: [] as File[],
  // The photo as shown and as sent (the shrunk file is the one named photo.jpg).
  shown: { width: 1600, height: 1200 },
  sent: { width: 1600, height: 1200 },
}));

vi.mock('next-intl', () => ({
  useTranslations: (namespace: string) => (key: string) => `${namespace}.${key}`,
}));
vi.mock('./compress', () => ({
  compressPhoto: async (file: File) => {
    state.compressed.push(file);
    return state.compress(file);
  },
  readPhotoSize: async (file: File) => (file.name === 'photo.jpg' ? state.sent : state.shown),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const photo = () => new File(['original photo'], 'big.png', { type: 'image/png' });

describe('the form of a new Flash', () => {
  let container: HTMLDivElement;
  let root: Root;
  const sent: FormData[] = [];
  let answer: () => Promise<FormState>;

  const action = async (_previous: FormState, data: FormData): Promise<FormState> => {
    sent.push(data);
    return answer();
  };
  const form = () => container.querySelector('form')!;
  const field = (name: string) => container.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
  const checked = (name: string) =>
    [...container.querySelectorAll<HTMLInputElement>(`input[name="${name}"]`)].find(
      (input) => input.checked,
    )?.value;
  const text = () => container.textContent ?? '';

  async function render() {
    await act(async () => root.render(<FlashForm action={action} />));
  }

  async function choose(file: File) {
    const input = field('file');
    const transfer = new DataTransfer();
    transfer.items.add(file);
    input.files = transfer.files;
    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
  }

  async function tick(name: string) {
    await act(async () => field(name).click());
  }

  async function send() {
    await act(async () => {
      form().dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
  }

  beforeEach(() => {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    sent.length = 0;
    state.compressed = [];
    state.shown = { width: 1600, height: 1200 };
    state.sent = { width: 1600, height: 1200 };
    state.compress = async (file) => new File(['small'], 'photo.jpg', { type: file.type });
    answer = async () => ({ status: 'success', message: 'published' });
    URL.createObjectURL = vi.fn(() => 'blob:preview');
    URL.revokeObjectURL = vi.fn();
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  it('asks for the photo, who may open it, how, and the two ticks, each with a label', async () => {
    await render();
    for (const name of ['file', 'consent', 'ackScreenshots']) {
      const input = field(name);
      expect(container.querySelector(`label[for="${input.id}"]`), name).not.toBeNull();
    }
    const legends = [...container.querySelectorAll('fieldset > legend')].map((l) => l.textContent);
    expect(legends).toEqual([
      'Swipe.flash.form.audience.legend',
      'Swipe.flash.form.mode.legend',
      'Swipe.flash.form.ticks',
    ]);
    expect(checked('audience')).toBe('DECK');
    expect(checked('viewMode')).toBe('WINDOW');
    expect(field('consent').checked).toBe(false);
    expect(field('ackScreenshots').checked).toBe(false);
    // Every choice says in plain words what it means.
    for (const key of ['audience.DECK', 'audience.MATCHES', 'mode.WINDOW', 'mode.ONCE']) {
      expect(text()).toContain(`Swipe.flash.form.${key}.hint`);
    }
  });

  it('says the key facts before the photo, and the team’s next to the button', async () => {
    await render();
    for (const key of ['ends', 'audience', 'unseen', 'capture', 'names']) {
      expect(text()).toContain(`Swipe.flash.form.facts.${key}`);
    }
    const html = container.innerHTML;
    expect(html.indexOf('form.teamNote')).toBeGreaterThan(
      html.indexOf('>Swipe.flash.form.screenshots<'),
    );
    expect(html.indexOf('form.teamNote')).toBeLessThan(html.indexOf('>Swipe.flash.form.submit<'));
  });

  it('is a plain form that posts to its action: it also works without JavaScript', () => {
    const markup = renderToStaticMarkup(<FlashForm action={action} />);
    expect(markup).toContain('<form');
    expect(markup).toContain('type="file"');
    for (const name of ['file', 'audience', 'viewMode', 'consent', 'ackScreenshots']) {
      expect(markup, name).toContain(`name="${name}"`);
    }
    expect(markup).toContain('type="submit"');
    // The ticks are not pre-ticked: only the two default choices are checked.
    expect(markup.match(/checked=""/g)).toHaveLength(2);
    expect(markup).not.toMatch(/name="(consent|ackScreenshots)"[^>]*checked/);
    expect(markup).not.toMatch(/checked[^>]*name="(consent|ackScreenshots)"/);
  });

  it('uses an own localised file button instead of the browser’s native text and shows the chosen name', async () => {
    await render();
    const input = field('file');
    expect(input.className).toContain('visually-hidden');
    const label = container.querySelector<HTMLLabelElement>(`label[for="${input.id}"]`)!;
    expect(label.textContent).toBe('Swipe.flash.form.choosePhoto');

    await choose(photo());
    expect(label.textContent).toBe('Swipe.flash.form.changePhoto');
    expect(text()).toContain('big.png');

    await tick('consent');
    await tick('ackScreenshots');
    await send();
    expect(label.textContent).toBe('Swipe.flash.form.choosePhoto');
    expect(text()).not.toContain('big.png');
  });

  it('shows the 9:16 cropper as the preview of the chosen photo, not a plain picture', async () => {
    await render();
    await choose(photo());
    const cropWindow = container.querySelector<HTMLElement>('[data-testid="crop-window"]')!;
    expect(cropWindow).not.toBeNull();
    // A 9:16 window, as a Flash is.
    expect(cropWindow.style.getPropertyValue('--crop-w')).toBe('9');
    expect(cropWindow.style.getPropertyValue('--crop-h')).toBe('16');
    const images = container.querySelectorAll('img');
    expect(images).toHaveLength(1);
    expect(images[0]!.getAttribute('src')).toBe('blob:preview');
    expect(images[0]!.closest('[data-testid="crop-window"]')).not.toBeNull();
  });

  it('shrinks the photo once, when it is chosen, and sends that one', async () => {
    await render();
    await choose(photo());
    expect(state.compressed).toHaveLength(1);
    await tick('consent');
    await send();
    expect(state.compressed).toHaveLength(1);
    expect(await (sent[0]!.get('file') as File).text()).toBe('small');
  });

  it('sends the crop the person drew, in fractions of the photo', async () => {
    await render();
    await choose(photo());
    await send();
    // 4:3 photo, untouched: the full-height 9:16 window, centred.
    expect(JSON.parse(sent[0]!.get('crop') as string)).toEqual({
      x: 0.289063,
      y: 0,
      w: 0.421875,
      h: 1,
    });
    await choose(photo());
    await act(async () => {
      container
        .querySelector('[data-testid="crop-window"]')!
        .dispatchEvent(new KeyboardEvent('keydown', { key: '+', bubbles: true }));
    });
    await send();
    const zoomed = JSON.parse(sent[1]!.get('crop') as string) as Record<string, number>;
    expect(zoomed.w).toBeCloseTo(0.3375, 5);
    expect(zoomed.h).toBeCloseTo(0.8, 5);
    expect(zoomed.x).toBeCloseTo(0.33125, 5);
    expect(zoomed.y).toBeCloseTo(0.1, 5);
  });

  it('does not send a photo that is too small to crop, and says so', async () => {
    state.shown = { width: 200, height: 300 };
    state.sent = { width: 200, height: 300 };
    await render();
    await choose(photo());
    expect(container.querySelector('[data-testid="crop-window"]')).toBeNull();
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      'Swipe.flash.errors.cropTooSmall',
    );
    expect(container.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(
      true,
    );
    await send();
    expect(sent).toEqual([]);
  });

  it('turns the button off after a photo could not be read, until another is picked', async () => {
    state.compress = async () => {
      throw new Error('not an image');
    };
    await render();
    await choose(photo());
    const button = () => container.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
    expect(button().disabled).toBe(true);
    state.compress = async (file) => new File(['small'], 'photo.jpg', { type: file.type });
    await choose(photo());
    expect(button().disabled).toBe(false);
  });

  it('does not send a photo that is still being read', async () => {
    state.compress = () => new Promise(() => {});
    await render();
    await choose(photo());
    expect(container.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(
      true,
    );
    await send();
    expect(sent).toEqual([]);
  });

  it('shrinks the photo and sends it with what was chosen and the ticks', async () => {
    await render();
    await choose(photo());
    await tick('consent');
    await tick('ackScreenshots');
    await act(async () =>
      container.querySelector<HTMLInputElement>('input[name="viewMode"][value="ONCE"]')!.click(),
    );
    await send();
    expect(state.compressed).toHaveLength(1);
    expect(sent).toHaveLength(1);
    const data = sent[0]!;
    expect(data.get('crop')).toBe('{"x":0.289063,"y":0,"w":0.421875,"h":1}');
    const file = data.get('file') as File;
    expect(file.name).toBe('photo.jpg');
    expect(await file.text()).toBe('small');
    expect(data.get('consent')).toBe('on');
    expect(data.get('ackScreenshots')).toBe('on');
    expect(data.get('audience')).toBe('DECK');
    expect(data.get('viewMode')).toBe('ONCE');
  });

  it('shows tooBig when compression fails because the photo is too large', async () => {
    state.compress = async () => {
      throw new Error('Too big');
    };
    await render();
    await choose(photo());
    await send();
    expect(sent).toEqual([]);
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      'Swipe.flash.errors.tooBig',
    );
  });

  it('does not send a photo it could not read, and says so', async () => {
    state.compress = async () => {
      throw new Error('not an image');
    };
    await render();
    await choose(photo());
    await send();
    expect(sent).toEqual([]);
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      'Swipe.flash.errors.notImage',
    );
  });

  it('is busy while it sends: the button is off and the state is announced', async () => {
    let release: (value: FormState) => void = () => {};
    answer = () => new Promise((resolve) => (release = resolve));
    await render();
    await choose(photo());
    await send();
    const button = container.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(button.disabled).toBe(true);
    expect(button.textContent).toBe('Swipe.flash.form.sending');
    expect(form().getAttribute('aria-busy')).toBe('true');
    expect(container.querySelector('output')?.textContent).toBe('Swipe.flash.form.sending');
    await act(async () => release({ status: 'success', message: 'published' }));
    expect(container.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(
      false,
    );
  });

  it('keeps what the person chose, the photo too, after a refusal, and says it where it is read', async () => {
    answer = async () => ({
      status: 'error',
      message: 'Swipe.flash.errors.liveFull',
    });
    await render();
    await choose(photo());
    await tick('consent');
    await act(async () =>
      container.querySelector<HTMLInputElement>('input[name="audience"][value="MATCHES"]')!.click(),
    );
    await send();
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      'Swipe.flash.errors.liveFull',
    );
    expect(field('consent').checked).toBe(true);
    expect(checked('audience')).toBe('MATCHES');
    expect(container.querySelector('img')).not.toBeNull();
  });

  it('puts each field error under its field', async () => {
    answer = async () => ({
      status: 'error',
      fieldErrors: {
        file: 'Swipe.flash.errors.noFile',
        consent: 'Swipe.flash.errors.mustConsent',
        ackScreenshots: 'Swipe.flash.errors.mustAcknowledge',
      },
      values: {},
    });
    await render();
    await send();
    const file = field('file');
    expect(file.getAttribute('aria-invalid')).toBe('true');
    const described = file.getAttribute('aria-describedby')!.split(' ');
    expect(container.querySelector('#' + CSS.escape(described.at(-1)!))?.textContent).toBe(
      'Swipe.flash.errors.noFile',
    );
    expect(field('consent').getAttribute('aria-invalid')).toBe('true');
    expect(field('ackScreenshots').getAttribute('aria-invalid')).toBe('true');
    expect(text()).toContain('Swipe.flash.errors.mustConsent');
    expect(text()).toContain('Swipe.flash.errors.mustAcknowledge');
  });

  it('says it is published, empties the form and drops the preview', async () => {
    await render();
    await choose(photo());
    await tick('consent');
    await tick('ackScreenshots');
    await send();
    expect(container.querySelector('[role="status"]')?.textContent).toBe('published');
    expect(field('consent').checked).toBe(false);
    expect(container.querySelector('img')).toBeNull();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:preview');
  });
});
