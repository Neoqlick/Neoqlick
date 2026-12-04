// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PhotoAvatar } from './PhotoAvatar';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

function show(props: Partial<Parameters<typeof PhotoAvatar>[0]> = {}) {
  act(() => {
    root.render(<PhotoAvatar locale="es" photoId="p1" name="ana" blur={false} {...props} />);
  });
}
const img = () => host.querySelector('img');

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('the one avatar of Flash', () => {
  it('draws the profile photo through the checked photo route of its locale', () => {
    show();
    expect(img()!.getAttribute('src')).toBe('/es/swipe/img/p1');
    expect(img()!.getAttribute('alt')).toBe('');
    expect(host.firstElementChild!.getAttribute('aria-hidden')).toBe('true');
  });

  it('shows the initial, capitalised, when there is no photo', () => {
    show({ photoId: null, name: 'ana' });
    expect(img()).toBeNull();
    expect(host.textContent).toBe('A');
  });

  it('falls back to the initial when the photo fails to load (a 404 of the route)', () => {
    show();
    act(() => {
      img()!.dispatchEvent(new Event('error'));
    });
    expect(img()).toBeNull();
    expect(host.textContent).toBe('A');
  });

  it('tries a different photo again after one failed', () => {
    show();
    act(() => {
      img()!.dispatchEvent(new Event('error'));
    });
    show({ photoId: 'p2' });
    expect(img()!.getAttribute('src')).toBe('/es/swipe/img/p2');
  });

  it('is blurred only when the viewer asked for it', () => {
    show({ blur: true });
    expect(img()!.dataset.blurred).toBe('true');
    expect(img()!.className).toContain('blur');
    show({ blur: false });
    expect(img()!.dataset.blurred).toBe('false');
    expect(img()!.className).not.toContain('blur');
  });

  it('loads at once unless it is asked to wait until scrolled to', () => {
    show();
    expect(img()!.getAttribute('loading')).toBe('eager');
    show({ lazy: true });
    expect(img()!.getAttribute('loading')).toBe('lazy');
  });

  it('is sized by the one length it is given', () => {
    show({ size: '2.5rem' });
    expect((host.firstElementChild as HTMLElement).style.getPropertyValue('--avatar-size')).toBe(
      '2.5rem',
    );
  });
});
