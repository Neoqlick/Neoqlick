// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next-intl', () => ({
  useTranslations: (namespace: string) => (key: string) => `${namespace}.${key}`,
}));

import { LiveGuestSheet } from './LiveStageParts';

let host: HTMLElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const render = (recorded?: boolean) =>
  act(async () =>
    root.render(
      <LiveGuestSheet
        ready
        error={null}
        going={false}
        videoRef={() => undefined}
        mirrored={false}
        onSize={() => undefined}
        onGo={() => undefined}
        onCancel={() => undefined}
        {...(recorded === undefined ? {} : { recorded })}
      />,
    ),
  );
const paragraphs = () => [...host.querySelectorAll('p')].map((p) => p.textContent);
const go = () =>
  [...host.querySelectorAll('button')].find((b) => b.textContent === 'Swipe.live.guest.goLive')!;

describe('a guest’s step before "Go live"', () => {
  it('says one more line, before the button, when the Live is recorded', async () => {
    await render(true);
    expect(paragraphs()).toEqual(['Swipe.live.guest.notice', 'Swipe.live.guest.recordedNote']);
    const line = host.querySelector('#live-guest-recorded')!;
    expect(go().getAttribute('aria-describedby')).toContain(line.id);
    // The line comes before the button in the page.
    expect(line.compareDocumentPosition(go()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it.each([false, undefined])(
    'says nothing more when the Live is not recorded (%s)',
    async (recorded) => {
      await render(recorded);
      expect(paragraphs()).toEqual(['Swipe.live.guest.notice']);
      expect(go().getAttribute('aria-describedby')).toBe('live-guest-notice');
    },
  );
});
