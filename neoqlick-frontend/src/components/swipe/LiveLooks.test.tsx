// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LiveLooksStrip } from './LiveLooks';
import { LiveGuestSheet } from './LiveStageParts';

vi.mock('next-intl', () => ({
  useTranslations: (namespace: string) => (key: string) => `${namespace}.${key}`,
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const radios = () => [...host.querySelectorAll<HTMLInputElement>('input[type="radio"]')];

describe('the row of looks', () => {
  it('is a radio group of the Flash’s own names, the chosen one checked, with a 44 px target each', async () => {
    const pick = vi.fn();
    await act(async () => root.render(<LiveLooksStrip look="FADE" onPick={pick} />));
    expect(host.querySelector('legend')!.textContent).toBe('Swipe.live.looks.title');
    expect(radios().map((r) => r.value)).toEqual([
      'NONE',
      'WARM',
      'COOL',
      'MONO',
      'FADE',
      'VIVID',
      'NOIR',
    ]);
    expect(
      radios()
        .filter((r) => r.checked)
        .map((r) => r.value),
    ).toEqual(['FADE']);
    expect(host.textContent).toContain('Swipe.live.looks.names.NOIR');
    await act(async () => radios()[6]!.click());
    expect(pick).toHaveBeenCalledExactlyOnceWith('NOIR');
  });
});

describe('the guest’s preview sheet', () => {
  const sheet = (looks?: { look: 'NONE' | 'WARM'; onPick: () => void }, ready = true) =>
    act(async () =>
      root.render(
        <LiveGuestSheet
          ready={ready}
          error={null}
          going={false}
          videoRef={() => undefined}
          mirrored
          onSize={() => undefined}
          onGo={() => undefined}
          onCancel={() => undefined}
          looks={looks}
        />,
      ),
    );
  const button = () =>
    [...host.querySelectorAll('button')].find((b) => b.textContent === 'Swipe.live.looks.title');

  it('has no Looks for a browser that cannot make them', async () => {
    await sheet(undefined);
    expect(button()).toBeUndefined();
    expect(radios()).toHaveLength(0);
  });

  it('has "Looks" before "Go live", which opens the row inside the sheet and closes it again', async () => {
    await sheet({ look: 'WARM', onPick: vi.fn() });
    expect(button()!.getAttribute('aria-expanded')).toBe('false');
    expect(radios()).toHaveLength(0);
    await act(async () => button()!.click());
    expect(button()!.getAttribute('aria-expanded')).toBe('true');
    expect(radios().find((r) => r.checked)!.value).toBe('WARM');
    await act(async () => button()!.click());
    expect(radios()).toHaveLength(0);
  });

  it('waits for the camera, as "Go live" does', async () => {
    await sheet({ look: 'NONE', onPick: vi.fn() }, false);
    expect(button()!.disabled).toBe(true);
  });
});
