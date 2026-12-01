// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MeFragmentRedirect } from './MeFragmentRedirect';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const map = {
  'swipe-push': { section: 'notifications', anchor: 'swipe-push' },
  'swipe-album': { section: '', search: 'tab=album', anchor: 'swipe-album' },
};

describe('MeFragmentRedirect: the old anchors, moved by the browser', () => {
  let container: HTMLDivElement;
  let root: Root;
  const replace = vi.fn();

  function at(pathname: string, hash: string) {
    vi.stubGlobal('location', { pathname, hash, replace });
  }

  async function mount(sections = ['notifications']) {
    await act(async () => {
      root.render(<MeFragmentRedirect map={map} sections={sections} />);
    });
  }

  beforeEach(() => {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    replace.mockReset();
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it('moves the browser to the section that holds the anchor now', async () => {
    at('/es/me', '#swipe-push');
    await mount();
    expect(replace).toHaveBeenCalledWith('/es/me/notifications#swipe-push');
  });

  it('moves to a tab of the home with its query', async () => {
    at('/es/me', '#swipe-album');
    await mount();
    expect(replace).toHaveBeenCalledWith('/es/me?tab=album#swipe-album');
  });

  it('stays without a fragment, with an unknown one, or when the page has the element', async () => {
    at('/es/me', '');
    await mount();
    at('/es/me', '#nothing');
    await mount();
    document.body.insertAdjacentHTML('beforeend', '<div id="swipe-push"></div>');
    at('/es/me', '#swipe-push');
    await mount();
    document.getElementById('swipe-push')?.remove();
    expect(replace).not.toHaveBeenCalled();
  });

  it('stays when the person cannot open that section', async () => {
    at('/es/me', '#swipe-push');
    await mount([]);
    expect(replace).not.toHaveBeenCalled();
  });

  it('follows the fragment when it changes on the same page', async () => {
    at('/es/me', '');
    await mount();
    at('/es/me', '#swipe-push');
    await act(async () => {
      window.dispatchEvent(new Event('hashchange'));
    });
    expect(replace).toHaveBeenCalledWith('/es/me/notifications#swipe-push');
  });

  it('draws nothing', async () => {
    at('/es/me', '');
    await mount();
    expect(container.innerHTML).toBe('');
  });
});
