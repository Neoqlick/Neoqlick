// @vitest-environment happy-dom
import { act, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FlashAudience, FlashMode } from '@/lib/swipe-flash';
import { ShareStep, type SendState } from './ShareStep';
import { click, mounted } from './test-support';

vi.mock('next-intl', async () => (await import('./test-support')).intlMock);
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, target, children }: { href: string; target?: string; children: ReactNode }) => (
    <a href={href} target={target}>
      {children}
    </a>
  ),
}));

const at = mounted();
const calls: string[] = [];
type Given = { alt?: string; mode?: FlashMode; audience?: FlashAudience };

async function render(
  state: SendState,
  { alt = '', mode = 'WINDOW', audience = 'DECK' }: Given = {},
) {
  await act(async () =>
    at.root.render(
      <ShareStep
        preview={(over) => <div data-photo>{over}</div>}
        audience={audience}
        mode={mode}
        alt={alt}
        onMode={(v) => calls.push(`mode ${v}`)}
        onAlt={(v) => calls.push(`alt ${v}`)}
        state={state}
        onShare={(v) => calls.push(`share ${v}`)}
        onCancel={() => calls.push('cancel')}
        onBack={() => calls.push('back')}
        announce={(v) => calls.push(`say ${v}`)}
      />,
    ),
  );
}
const idle: SendState = { phase: 'idle' };
const button = (key: string) =>
  [...at.container.querySelectorAll('button')].find((b) => {
    const name = b.getAttribute('aria-label') ?? b.textContent;
    return name === `FlashComposer.${key}` || name?.startsWith(`FlashComposer.${key} {`);
  })!;
const off = (one: HTMLButtonElement) =>
  one.disabled || one.getAttribute('aria-disabled') === 'true';
const sheet = () => at.container.querySelector<HTMLDialogElement>('dialog[open]');
const alerts = () => [...at.container.querySelectorAll('[role=alert]')].map((a) => a.textContent);
const error = (
  key: string,
  extra: Partial<Extract<SendState, { phase: 'error' }>> = {},
): SendState => ({
  phase: 'error',
  key: key as 'flashBusy',
  link: null,
  waitSeconds: null,
  retry: true,
  field: null,
  ...extra,
});

beforeEach(() => {
  calls.length = 0;
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
    value: function (this: HTMLDialogElement) {
      this.setAttribute('open', '');
    },
    configurable: true,
  });
  Object.defineProperty(HTMLDialogElement.prototype, 'close', {
    value: function (this: HTMLDialogElement) {
      this.removeAttribute('open');
    },
    configurable: true,
  });
});
describe('the two buttons', () => {
  it('publish at once, each to its own audience, and say whom they reach', async () => {
    await render(idle);
    await click(button('share.submit'));
    await click(button('share.matches'));
    expect(calls).toEqual(['share DECK', 'share MATCHES']);
    for (const [key, hint] of [
      ['share.submit', 'audience.DECK.hint'],
      ['share.matches', 'audience.MATCHES.hint'],
    ] as const) {
      const said = button(key)
        .getAttribute('aria-describedby')!
        .split(' ')
        .map((id) => document.getElementById(id)?.textContent)
        .join(' ');
      expect(said).toContain(`Swipe.flash.form.${hint}`);
      expect(said).toContain('FlashComposer.share.notice');
    }
  });

  it('do not have the focus on arrival: the key held on Next would publish', async () => {
    await render(idle);
    expect(document.activeElement?.tagName).toBe('H2');
  });

  it('are off while it goes out or is looked for, and keep the focus and their place', async () => {
    await render(idle);
    button('share.submit').focus();
    for (const state of [
      { phase: 'sending', fraction: 0, sent: false },
      { phase: 'sending', fraction: 1, sent: true },
      { phase: 'checking' },
    ] as SendState[]) {
      await render(state);
      for (const key of ['share.submit', 'share.matches', 'share.options', 'share.back']) {
        expect(off(button(key)), `${state.phase} ${key}`).toBe(true);
        await click(button(key));
      }
      expect(document.activeElement).toBe(button('share.submit'));
    }
    expect(calls).toEqual([]);
    expect(sheet()).toBeNull();
  });
});

describe('what is read before publishing', () => {
  it('has the declaration on the screen, with nothing to open', async () => {
    await render(idle);
    expect(sheet()).toBeNull();
    expect(at.container.textContent).toContain('FlashComposer.share.notice');
  });

  it('has the whole explanation in How it works, and gives the focus back', async () => {
    await render(idle);
    await click(button('share.facts'));
    const text = sheet()!.textContent!;
    for (const key of [
      'facts.ends',
      'facts.audience',
      'facts.unseen',
      'facts.capture',
      'facts.names',
      'teamNote',
      'archiveNote',
      'audience.DECK.hint',
      'audience.MATCHES.hint',
      'mode.ONCE.hint',
    ])
      expect(text, key).toContain(`Swipe.flash.form.${key}`);
    expect(text).toContain('Swipe.upload.declaration');
    await click(button('close'));
    expect(sheet()).toBeNull();
    expect(document.activeElement).toBe(button('share.facts'));
  });
});

describe('Options', () => {
  it('is a named modal with the focus inside, and gives it back to its button', async () => {
    await render(idle);
    await click(button('share.options'));
    const open = sheet()!;
    expect(document.getElementById(open.getAttribute('aria-labelledby')!)!.textContent).toBe(
      'FlashComposer.share.options',
    );
    expect(open.contains(document.activeElement)).toBe(true);
    await act(async () => {
      open.dispatchEvent(new Event('cancel', { cancelable: true }));
    });
    expect(sheet()).toBeNull();
    expect(document.activeElement).toBe(button('share.options'));
  });

  it('turns View once on and off, and says it when the sheet closes', async () => {
    await render(idle);
    await click(button('share.options'));
    await click(sheet()!.querySelector('[role=switch]')!);
    expect(calls).toEqual(['mode ONCE']);
    await render(idle, { mode: 'ONCE' });
    await click(button('close'));
    expect(calls).toEqual(['mode ONCE', 'say FlashComposer.share.onceOn']);
    // Opened and closed with nothing changed: nothing to say.
    await click(button('share.options'));
    await click(button('close'));
    expect(calls).toHaveLength(2);
    await click(button('share.options'));
    await click(sheet()!.querySelector('[role=switch]')!);
    expect(calls.at(-1)).toBe('mode WINDOW');
  });

  it('marks the photo while View once is on, and the buttons say it too', async () => {
    const photo = () => at.container.querySelector('[data-photo]')!.textContent;
    await render(idle);
    expect(photo()).toBe('');
    await render(idle, { mode: 'ONCE' });
    expect(photo()).toBe('FlashComposer.share.once');
    const mark = at.container.querySelector('[data-photo] p')!.id;
    for (const key of ['share.submit', 'share.matches'])
      expect(button(key).getAttribute('aria-describedby')).toContain(mark);
  });

  it('has the description, counted in code points', async () => {
    await render(idle, { alt: 'a😀b' });
    await click(button('share.options'));
    const field = sheet()!.querySelector('textarea')!;
    expect(field.value).toBe('a😀b');
    expect(sheet()!.querySelector(`label[for="${field.id}"]`)).not.toBeNull();
    expect(sheet()!.textContent).toContain('"count":3');
  });

  it('refuses a description over the limit: the buttons say why and lead to the field', async () => {
    await render(idle, { alt: 'a'.repeat(200) });
    expect(off(button('share.submit'))).toBe(false);
    await render(idle, { alt: 'a'.repeat(201) });
    expect(off(button('share.submit'))).toBe(true);
    expect(off(button('share.matches'))).toBe(true);
    expect(alerts()).toEqual(['FlashComposer.share.altTooLong {"max":200}']);
    await click(button('share.matches'));
    expect(calls).toEqual([]);
    const field = sheet()!.querySelector('textarea')!;
    expect(document.activeElement).toBe(field);
    expect(field.getAttribute('aria-invalid')).toBe('true');
    // Nothing is cut from what was typed.
    expect(field.value).toHaveLength(201);
  });
});

describe('while it goes out', () => {
  it('keeps the photo, with the progress and Cancel until the body is out', async () => {
    await render({ phase: 'sending', fraction: 0.4, sent: false });
    expect(at.container.querySelector('[data-photo]')).not.toBeNull();
    expect(at.container.querySelector<HTMLProgressElement>('progress')!.value).toBe(40);
    button('share.cancel').focus();
    await click(button('share.cancel'));
    expect(calls).toEqual(['cancel']);
    await render({ phase: 'sending', fraction: 1, sent: true });
    expect(at.container.querySelector('progress')).toBeNull();
    expect(at.container.textContent).toContain('share.processing');
    expect(button('share.cancel')).toBeUndefined();
    // Cancel had the focus and is gone: it goes to the button that was pressed.
    expect(document.activeElement).toBe(button('share.submit'));
  });
});

describe('a refusal', () => {
  it('is told in its own words and gives the way out of the rules or the session', async () => {
    await render(error('rulesChanged', { link: 'rules' }));
    expect(alerts()[0]).toContain('Swipe.flash.errors.rulesChanged');
    expect(at.container.querySelector('a[target=_blank][href="/swipe/deck"]')).not.toBeNull();
    await render(error('sessionEnded', { link: 'signIn' }));
    expect(at.container.querySelector('a[target=_blank][href="/login"]')).not.toBeNull();
    await render(error('notPublished'));
    expect(alerts()[0]).toContain('FlashComposer.share.notPublished');
  });

  it('counts a busy server down: every button that publishes is off until it ends', async () => {
    await render(error('flashBusy', { waitSeconds: 4 }));
    expect(button('share.retryIn').textContent).toContain('"seconds":4');
    for (const key of ['share.retryIn', 'share.submit', 'share.matches'])
      expect(off(button(key)), key).toBe(true);
    // The countdown is not in the alert: it would be read out every second.
    expect(alerts()[0]).not.toContain('retryIn');
    await render(error('flashBusy'));
    await click(button('share.retry'));
    expect(calls).toEqual(['share DECK']);
  });

  it('repeats the audience of the press, and the button says when it is the matches', async () => {
    await render(error('error'), { audience: 'MATCHES' });
    expect(button('share.retry')).toBeUndefined();
    await click(button('share.retryMatches'));
    expect(calls).toEqual(['share MATCHES']);
  });

  it('gives no way to publish what a retry cannot change, and lets the person go back', async () => {
    await render(error('removedImage', { retry: false }));
    for (const key of ['share.submit', 'share.matches']) expect(off(button(key)), key).toBe(true);
    expect(button('share.retry')).toBeUndefined();
    await click(button('share.back'));
    expect(calls).toEqual(['back']);
  });

  it('about the description opens it with the reason, once, and the focus on the field', async () => {
    await render(idle);
    await render(error('contactSharing', { field: 'alt' }));
    const field = sheet()!.querySelector('textarea')!;
    expect(document.activeElement).toBe(field);
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(alerts()).toEqual(['Swipe.flash.errors.contactSharing']);
    expect(sheet()!.textContent).toContain('Swipe.flash.errors.contactSharing');
    // Closed with nothing changed: the reason stands over the photo, with Try again.
    await click(button('close'));
    expect(sheet()).toBeNull();
    expect(alerts()).toEqual(['Swipe.flash.errors.contactSharing']);
    expect(off(button('share.retry'))).toBe(false);
  });
});
