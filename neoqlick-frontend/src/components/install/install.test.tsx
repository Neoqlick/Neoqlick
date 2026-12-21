// @vitest-environment happy-dom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InstallNeoqlick } from './InstallNeoqlick';
import { OldAppNotice } from './OldAppNotice';

const pwa = vi.hoisted(() => ({ installed: false, ios: false }));
vi.mock('@/components/videochat/pwa', () => ({
  isInstalled: () => pwa.installed,
  isIosNotInstalled: () => pwa.ios && !pwa.installed,
}));
vi.mock('@/i18n/navigation', () => ({ Link: () => null }));

const TEXTS = { title: 'Install Neoqlick', ios: 'Tap Share', button: 'Install', close: 'Close' };
const invitation = <InstallNeoqlick texts={TEXTS} />;
const notice = (
  <OldAppNotice
    href="https://app.neoqlick.com/es"
    texts={{ notice: 'One app now', open: 'Open Neoqlick', close: 'Close' }}
  />
);

let container: HTMLDivElement;
let root: Root;
const text = () => container.textContent;
const buttons = () => [...container.querySelectorAll('button')];
const press = (name: string) =>
  act(async () => {
    buttons()
      .find((button) => (button.getAttribute('aria-label') ?? button.textContent) === name)!
      .click();
  });

async function show(node: ReactNode) {
  await act(async () => root.unmount());
  root = createRoot(container);
  await act(async () => root.render(node));
}

/** The browser says the page can be installed; `answer` is what the person tells its prompt. */
async function offer(answer: 'accepted' | 'dismissed') {
  const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
    prompt: vi.fn(async () => {}),
    userChoice: Promise.resolve({ outcome: answer }),
  });
  await act(async () => {
    window.dispatchEvent(event);
  });
  return event;
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  Object.assign(pwa, { installed: false, ios: false });
  localStorage.clear();
  sessionStorage.clear();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe('the invitation to install Neoqlick', () => {
  it('is nothing where the browser offers no prompt, and on the server', async () => {
    pwa.ios = true;
    expect(renderToString(invitation)).toBe('');
    pwa.ios = false;
    await show(invitation);
    expect(text()).toBe('');
  });

  it('uses the browser’s prompt, once, and goes away when it is accepted', async () => {
    await show(invitation);
    const event = await offer('accepted');
    // Chrome's own banner does not come up over the bar.
    expect(event.defaultPrevented).toBe(true);
    expect(text()).toContain('Install Neoqlick');
    expect(text()).not.toContain('Tap Share');
    await press('Install');
    expect(event.prompt).toHaveBeenCalledTimes(1);
    expect(text()).toBe('');
    // Accepted: not offered again on this page.
    await offer('accepted');
    expect(text()).toBe('');
  });

  it('comes back with the next prompt when the first was refused', async () => {
    await show(invitation);
    await offer('dismissed');
    await press('Install');
    expect(text()).toBe('');
    await offer('dismissed');
    expect(text()).toContain('Install Neoqlick');
  });

  it('gives the steps on an iPhone, with no button that would do nothing', async () => {
    pwa.ios = true;
    await show(invitation);
    expect(text()).toContain('Tap Share');
    expect(buttons().map((button) => button.getAttribute('aria-label'))).toEqual(['Close']);
  });

  it('once closed does not come back on this browser', async () => {
    pwa.ios = true;
    await show(invitation);
    await press('Close');
    expect(text()).toBe('');
    await show(invitation);
    expect(text()).toBe('');
    await offer('accepted');
    expect(text()).toBe('');
  });

  it('is nothing in the installed app', async () => {
    Object.assign(pwa, { installed: true, ios: true });
    await show(invitation);
    await offer('accepted');
    expect(text()).toBe('');
  });
});

describe('the notice in an older installed app', () => {
  it('is nothing in a browser tab', async () => {
    await show(notice);
    expect(text()).toBe('');
  });

  it('says it and leads to Neoqlick, and closes until the app is opened again', async () => {
    pwa.installed = true;
    await show(notice);
    expect(text()).toContain('One app now');
    expect(container.querySelector('a')!.getAttribute('href')).toBe('https://app.neoqlick.com/es');
    await press('Close');
    expect(text()).toBe('');
    await show(notice);
    expect(text()).toBe('');
    // Opened again: a session of its own.
    sessionStorage.clear();
    await show(notice);
    expect(text()).toContain('One app now');
  });
});
