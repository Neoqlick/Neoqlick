import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach } from 'vitest';

/** The same stand-in for `useTranslations` the composer's other tests use: namespace.key plus the values. */
export const intlMock = {
  useTranslations: (namespace: string) =>
    Object.assign(
      (key: string, values?: Record<string, unknown>) =>
        `${namespace}.${key}${values ? ` ${JSON.stringify(values)}` : ''}`,
      { rich: (key: string) => `${namespace}.${key}` },
    ),
  useLocale: () => 'en',
};

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** A container and root per test, unmounted after it. */
export function mounted() {
  const state = {} as { container: HTMLDivElement; root: Root };
  beforeEach(() => {
    state.container = document.createElement('div');
    document.body.append(state.container);
    state.root = createRoot(state.container);
  });
  afterEach(async () => {
    await act(async () => state.root.unmount());
    state.container.remove();
  });
  return state;
}

export const key = (target: Element, name: string, init: KeyboardEventInit = {}) =>
  act(async () => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, ...init }));
  });

export const click = (target: Element) =>
  act(async () => {
    (target as HTMLElement).click();
  });

/** The Location sticker's lookups for a test that does not use them: nothing is found. */
export const NO_PLACES = {
  nearby: async () => ({ ok: true as const, items: [] }),
  search: async () => ({ ok: true as const, items: [] }),
};
