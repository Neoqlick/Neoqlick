// @vitest-environment happy-dom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ShareSheet, type SendState } from './ShareSheet';

vi.mock('next-intl', () => ({
  useTranslations: (namespace: string) =>
    Object.assign(
      (key: string, values?: Record<string, unknown>) =>
        `${namespace}.${key}${values ? ` ${JSON.stringify(values)}` : ''}`,
      { rich: (key: string) => `${namespace}.${key}` },
    ),
}));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, target, children }: { href: string; target?: string; children: ReactNode }) => (
    <a href={href} target={target}>
      {children}
    </a>
  ),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
const calls: string[] = [];

async function render(state: SendState, alt = '') {
  await act(async () =>
    root.render(
      <ShareSheet
        audience="DECK"
        mode="WINDOW"
        alt={alt}
        onAudience={(v) => calls.push(`audience ${v}`)}
        onMode={(v) => calls.push(`mode ${v}`)}
        onAlt={(v) => calls.push(`alt ${v}`)}
        state={state}
        onShare={() => calls.push('share')}
        onCancel={() => calls.push('cancel')}
        onBack={() => calls.push('back')}
      />,
    ),
  );
}
const button = (text: string) =>
  [...container.querySelectorAll('button')].find((b) => b.textContent?.includes(text))!;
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
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe('the share sheet', () => {
  it('has a labelled radio for each audience and each way of opening, and the description field', async () => {
    await render({ phase: 'idle' });
    const radios = [...container.querySelectorAll<HTMLInputElement>('input[type=radio]')];
    expect(radios).toHaveLength(4);
    for (const radio of radios)
      expect(container.querySelector(`label[for="${radio.id}"]`)).not.toBeNull();
    const field = container.querySelector('textarea')!;
    expect(container.querySelector(`label[for="${field.id}"]`)).not.toBeNull();
    await act(async () => radios[1]!.click());
    expect(calls).toEqual(['audience MATCHES']);
  });

  it('says the sentences the person must read before sharing', async () => {
    await render({ phase: 'idle' });
    const text = container.textContent!;
    for (const key of ['teamNote', 'archiveNote', 'facts.ends', 'facts.capture'])
      expect(text, key).toContain(`Swipe.flash.form.${key}`);
    expect(text).toContain('Swipe.upload.declaration');
  });

  it('counts the description in code points', async () => {
    await render({ phase: 'idle' }, 'a😀b');
    expect(container.textContent).toContain('"count":3');
  });

  it('refuses a description over the limit with a message, and Share waits', async () => {
    await render({ phase: 'idle' }, 'a'.repeat(200));
    expect(container.textContent).not.toContain('share.altTooLong');
    expect(button('share.submit').disabled).toBe(false);
    await render({ phase: 'idle' }, 'a'.repeat(201));
    expect(container.textContent).toContain('share.altTooLong {"max":200}');
    expect(button('share.submit').disabled).toBe(true);
    expect(container.querySelector('textarea')!.getAttribute('aria-invalid')).toBe('true');
    // Nothing is cut from what was typed.
    expect(container.querySelector('textarea')!.value).toHaveLength(201);
  });

  it('shows the progress and Cancel while the body goes out, then neither once it is out', async () => {
    await render({ phase: 'sending', fraction: 0.4, sent: false });
    expect(container.querySelector<HTMLProgressElement>('progress')!.value).toBe(40);
    await act(async () => button('share.cancel').click());
    expect(calls).toEqual(['cancel']);
    await render({ phase: 'sending', fraction: 1, sent: true });
    expect(container.querySelector('progress')).toBeNull();
    expect(container.textContent).toContain('share.processing');
    expect(button('share.cancel')).toBeUndefined();
  });

  it('locks Share and the inputs while it is sending or looking for the Flash', async () => {
    for (const state of [
      { phase: 'sending', fraction: 0, sent: false },
      { phase: 'checking' },
    ] as SendState[]) {
      await render(state);
      expect(button('share.submit').disabled).toBe(true);
      expect(container.querySelector('textarea')!.disabled).toBe(true);
      expect(button('share.back').disabled).toBe(true);
    }
  });

  it('names a refusal with its own words and gives the way out of the rules or the session', async () => {
    await render(error('rulesChanged', { link: 'rules' }));
    expect(container.querySelector('[role=alert]')!.textContent).toContain(
      'Swipe.flash.errors.rulesChanged',
    );
    expect(container.querySelector('a[target=_blank][href="/swipe/deck"]')).not.toBeNull();
    await render(error('sessionEnded', { link: 'signIn' }));
    expect(container.querySelector('a[target=_blank][href="/login"]')).not.toBeNull();
  });

  it('counts a busy server down: the button is off while it counts and on after', async () => {
    await render(error('flashBusy', { waitSeconds: 4 }));
    const wait = button('share.retryIn');
    expect(wait.disabled).toBe(true);
    expect(wait.textContent).toContain('"seconds":4');
    await render(error('flashBusy'));
    expect(button('share.retry').disabled).toBe(false);
    await act(async () => button('share.retry').click());
    expect(calls).toEqual(['share']);
  });

  it('gives no retry for what a retry cannot change, and puts the focus on a refused description', async () => {
    await render(error('removedImage', { retry: false }));
    expect(button('share.submit').disabled).toBe(true);
    await render(error('contactSharing', { field: 'alt' }));
    expect(document.activeElement).toBe(container.querySelector('textarea'));
    expect(container.querySelector('textarea')!.getAttribute('aria-invalid')).toBe('true');
  });

  it('says the Flash was not found when a lost answer checked out empty', async () => {
    await render(error('notPublished'));
    expect(container.textContent).toContain('FlashComposer.share.notPublished');
  });
});
