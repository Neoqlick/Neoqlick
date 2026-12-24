// @vitest-environment happy-dom
import { act, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';
import { useFullScreenLayer } from './full-screen-layer';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function Layer() {
  const ref = useRef<HTMLElement>(null);
  useFullScreenLayer(ref);
  return <section ref={ref}>layer</section>;
}

describe('a full-screen layer', () => {
  it('puts the page around it out of reach, but never the route announcer', async () => {
    document.body.innerHTML =
      '<header>page</header><div id="app"></div><next-route-announcer></next-route-announcer>';
    const header = document.querySelector<HTMLElement>('header')!;
    const announcer = document.querySelector<HTMLElement>('next-route-announcer')!;
    const root = createRoot(document.getElementById('app')!);
    await act(async () => root.render(<Layer />));
    expect(header.inert).toBe(true);
    expect(header.getAttribute('aria-hidden')).toBe('true');
    expect(announcer.inert).toBeFalsy();
    expect(announcer.hasAttribute('aria-hidden')).toBe(false);
    await act(async () => root.unmount());
    expect(header.inert).toBe(false);
    expect(header.hasAttribute('aria-hidden')).toBe(false);
  });
});
