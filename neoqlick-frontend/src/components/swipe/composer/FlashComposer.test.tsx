// @vitest-environment happy-dom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UploadResult } from '@/lib/flash-composer/upload';

const spy = vi.hoisted(() => ({
  sends: [] as { path: string; form: FormData; resolve: (result: UploadResult) => void }[],
  cancelled: 0,
  released: 0,
  unwound: [] as number[],
  replaced: [] as string[],
}));

vi.mock('next-intl', () => ({
  useTranslations: (namespace: string) =>
    Object.assign(
      (key: string, values?: Record<string, unknown>) =>
        `${namespace}.${key}${values ? ` ${JSON.stringify(values)}` : ''}`,
      { rich: (key: string) => `${namespace}.${key}` },
    ),
}));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('./CameraStep', () => ({
  CameraStep: ({ onPicked }: { onPicked: (file: File) => void }) => (
    <button
      type="button"
      onClick={() => onPicked(new File(['x'], 'a.jpg', { type: 'image/jpeg' }))}
    >
      pick
    </button>
  ),
}));
vi.mock('./EditorStep', () => ({
  EditorStep: ({ onNext, announce }: { onNext: () => void; announce: (text: string) => void }) => (
    <>
      <button type="button" onClick={onNext}>
        next
      </button>
      <button type="button" onClick={() => announce('Crop changed')}>
        say
      </button>
    </>
  ),
}));
vi.mock('@/lib/flash-composer/photo-io', () => ({
  PhotoError: class extends Error {},
  readbackWorks: () => true,
  adoptPhoto: async () => ({}),
  preparePhoto: async () => ({
    blob: new Blob(['x']),
    url: 'blob:p',
    image: {},
    size: { width: 1080, height: 1920 },
  }),
  releasePhoto: () => {
    spy.released += 1;
  },
}));
vi.mock('@/lib/flash-composer/upload', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/flash-composer/upload')>()),
  sendFlash: (path: string, form: FormData) => {
    let resolve!: (result: UploadResult) => void;
    const done = new Promise<UploadResult>((r) => (resolve = r));
    spy.sends.push({ path, form, resolve });
    return {
      done,
      cancel: () => {
        spy.cancelled += 1;
        resolve({ kind: 'aborted' });
      },
    };
  },
}));
vi.mock('@/lib/flash-composer/history', () => ({
  unwind: (depth: number, _env: unknown, then: () => void) => {
    spy.unwound.push(depth);
    then();
  },
}));

import { FlashComposer } from './FlashComposer';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
const listMine = vi.fn();
const location = { replace: vi.fn(), assign: vi.fn() };

async function toShare() {
  await act(async () =>
    root.render(
      <FlashComposer
        uploadPath="/es/swipe/api/flash"
        liveCount={0}
        deckHref="/es/swipe/deck"
        viewerBase="/es/swipe/flash"
        completeHref="/es/swipe/deck"
        listMine={listMine}
      />,
    ),
  );
  await act(async () => container.querySelector<HTMLButtonElement>('button')!.click());
  await act(async () => {});
  await act(async () => container.querySelector<HTMLButtonElement>('button')!.click());
}
const submit = () =>
  [...container.querySelectorAll('button')].find(
    (b) => b.textContent === 'FlashComposer.share.submit',
  )!;
const text = () => container.textContent!;

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  Object.assign(spy, { sends: [], cancelled: 0, released: 0, unwound: [], replaced: [] });
  listMine.mockReset();
  location.replace.mockReset();
  location.assign.mockReset();
  Object.defineProperty(window, 'location', {
    value: {
      ...window.location,
      replace: location.replace,
      assign: location.assign,
      href: 'http://x/es/swipe/create',
    },
    configurable: true,
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
});

describe('the layer', () => {
  const props = {
    uploadPath: '/es/swipe/api/flash',
    liveCount: 0,
    deckHref: '/es/swipe/deck',
    viewerBase: '/es/swipe/flash',
    completeHref: '/es/swipe/deck',
    listMine,
  };

  it('is a modal dialog, so the page under it is out of reach of a screen reader', async () => {
    const showModal = vi.fn(function (this: HTMLDialogElement) {
      this.setAttribute('open', '');
    });
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
      value: showModal,
      configurable: true,
    });
    try {
      await act(async () => root.render(<FlashComposer {...props} />));
      expect(showModal).toHaveBeenCalledTimes(1);
      expect(showModal.mock.contexts[0]).toBe(container.querySelector('dialog'));
    } finally {
      delete (HTMLDialogElement.prototype as { showModal?: unknown }).showModal;
    }
  });

  it('is modal again when the browser closes it, and asks as the close button does', async () => {
    const showModal = vi.fn(function (this: HTMLDialogElement) {
      this.setAttribute('open', '');
    });
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
      value: showModal,
      configurable: true,
    });
    Object.defineProperty(HTMLDialogElement.prototype, 'close', {
      value: function (this: HTMLDialogElement) {
        this.removeAttribute('open');
      },
      configurable: true,
    });
    try {
      await act(async () => root.render(<FlashComposer {...props} />));
      await act(async () => container.querySelector<HTMLButtonElement>('button')!.click());
      await act(async () => {});
      const layer = container.querySelector('dialog')!;
      const ofLayer = () => showModal.mock.contexts.filter((c) => c === layer).length;
      expect(ofLayer()).toBe(1);
      layer.removeAttribute('open');
      await act(async () => layer.dispatchEvent(new Event('close')));
      expect(ofLayer()).toBe(2);
      expect(layer.hasAttribute('open')).toBe(true);
      // A photo is at stake: the discard question is open.
      expect(container.textContent).toContain('FlashComposer.discard.title');
      await act(async () => root.render(<></>));
    } finally {
      delete (HTMLDialogElement.prototype as { showModal?: unknown }).showModal;
      delete (HTMLDialogElement.prototype as { close?: unknown }).close;
    }
  });

  it('does not repeat what the last step said when the next one opens', async () => {
    await act(async () => root.render(<FlashComposer {...props} />));
    await act(async () => container.querySelector<HTMLButtonElement>('button')!.click());
    await act(async () => {});
    const live = () => container.querySelector('output[aria-live]')!.textContent;
    await act(async () =>
      [...container.querySelectorAll('button')].find((b) => b.textContent === 'say')!.click(),
    );
    expect(live()).toBe('Crop changed');
    await act(async () =>
      [...container.querySelectorAll('button')].find((b) => b.textContent === 'next')!.click(),
    );
    expect(live()).toBe('');
  });
});

describe('sharing from the composer', () => {
  it('sends the plain shape to the route and goes to the Flash when it is published', async () => {
    await toShare();
    await act(async () => submit().click());
    expect(spy.sends).toHaveLength(1);
    expect(spy.sends[0]!.path).toBe('/es/swipe/api/flash');
    expect([...spy.sends[0]!.form.keys()].sort()).toEqual(['audience', 'crop', 'file', 'viewMode']);
    await act(async () => spy.sends[0]!.resolve({ kind: 'ok', id: 'f1' }));
    // The composer's entries are undone first (two: the editor and the share sheet), then a full load.
    expect(spy.unwound).toEqual([2]);
    expect(location.replace).toHaveBeenCalledWith('/es/swipe/flash/f1');
  });

  it('is one POST per press: a second tap in the same instant, before the screen catches up, sends nothing', async () => {
    await toShare();
    await act(async () => {
      submit().click();
      submit().click();
    });
    expect(spy.sends).toHaveLength(1);
  });

  it('lets the person press again after a refusal that can be tried again', async () => {
    await toShare();
    await act(async () => submit().click());
    await act(async () =>
      spy.sends[0]!.resolve({
        kind: 'refused',
        status: 500,
        code: undefined,
        retryAfter: undefined,
      }),
    );
    await act(async () => {
      [...container.querySelectorAll('button')]
        .find((b) => b.textContent?.includes('share.retry'))!
        .click();
    });
    expect(spy.sends).toHaveLength(2);
  });

  it('cancels before the body is out and goes back to the idle sheet, nothing published', async () => {
    await toShare();
    await act(async () => submit().click());
    await act(async () =>
      [...container.querySelectorAll('button')]
        .find((b) => b.textContent === 'FlashComposer.share.cancel')!
        .click(),
    );
    expect(spy.cancelled).toBe(1);
    expect(location.replace).not.toHaveBeenCalled();
    expect(submit().disabled).toBe(false);
  });

  it('after a lost answer looks in My Flashes, and finds the Flash that was published', async () => {
    const now = Date.now();
    listMine.mockResolvedValue([
      { id: 'late', expiresAt: new Date(now + 24 * 3600_000).toISOString() },
    ]);
    await toShare();
    await act(async () => submit().click());
    await act(async () => spy.sends[0]!.resolve({ kind: 'lost' }));
    await act(async () => {});
    expect(listMine).toHaveBeenCalledTimes(1);
    expect(location.replace).toHaveBeenCalledWith('/es/swipe/flash/late');
  });

  it('after a lost answer with nothing found, looks again about 20 s later, then offers to try again', async () => {
    listMine.mockResolvedValue([]);
    await toShare();
    await act(async () => submit().click());
    await act(async () => spy.sends[0]!.resolve({ kind: 'lost' }));
    await act(async () => {});
    expect(listMine).toHaveBeenCalledTimes(1);
    expect(text()).toContain('FlashComposer.share.checking');
    await act(async () => vi.advanceTimersByTimeAsync(20_000));
    expect(listMine).toHaveBeenCalledTimes(2);
    expect(text()).toContain('FlashComposer.share.notPublished');
    expect(location.replace).not.toHaveBeenCalled();
    expect(spy.sends).toHaveLength(1);
  });

  it('a 401 refreshes the session once through the page and sends once more', async () => {
    listMine.mockResolvedValue([]);
    await toShare();
    await act(async () => submit().click());
    await act(async () =>
      spy.sends[0]!.resolve({
        kind: 'refused',
        status: 401,
        code: undefined,
        retryAfter: undefined,
      }),
    );
    await act(async () => {});
    expect(listMine).toHaveBeenCalledTimes(1);
    expect(spy.sends).toHaveLength(2);
    await act(async () =>
      spy.sends[1]!.resolve({
        kind: 'refused',
        status: 401,
        code: undefined,
        retryAfter: undefined,
      }),
    );
    expect(spy.sends).toHaveLength(2);
    expect(text()).toContain('Swipe.flash.errors.sessionEnded');
  });

  it('tells a refusal by its code and sends nothing else', async () => {
    await toShare();
    await act(async () => submit().click());
    await act(async () =>
      spy.sends[0]!.resolve({ kind: 'refused', status: 503, code: 'FLASH_BUSY', retryAfter: 5 }),
    );
    expect(text()).toContain('Swipe.flash.errors.flashBusy');
    expect(text()).toContain('"seconds":5');
    expect(spy.sends).toHaveLength(1);
  });

  it('frees the photo when the composer is closed', async () => {
    await toShare();
    const before = spy.released;
    await act(async () => root.unmount());
    expect(spy.released).toBeGreaterThan(before);
    root = createRoot(container);
  });
});

const retry = () =>
  [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('share.retry'));

describe('after an answer that was lost', () => {
  it('never sends a second time by itself, and sends again only when the person presses Retry after two empty looks', async () => {
    listMine.mockResolvedValue([]);
    await toShare();
    await act(async () => submit().click());
    await act(async () => spy.sends[0]!.resolve({ kind: 'lost' }));
    await act(async () => {});
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(listMine).toHaveBeenCalledTimes(2);
    expect(spy.sends).toHaveLength(1);
    await act(async () => retry()!.click());
    expect(spy.sends).toHaveLength(2);
  });

  it('counts a look that fails as an empty one, still looks twice, and does not leave', async () => {
    listMine.mockRejectedValue(new Error('offline'));
    await toShare();
    await act(async () => submit().click());
    await act(async () => spy.sends[0]!.resolve({ kind: 'lost' }));
    await act(async () => {});
    await act(async () => vi.advanceTimersByTimeAsync(20_000));
    expect(listMine).toHaveBeenCalledTimes(2);
    expect(text()).toContain('FlashComposer.share.notPublished');
    expect(location.replace).not.toHaveBeenCalled();
  });

  it('finds the Flash on the second look when the first came too early', async () => {
    listMine
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { id: 'slow', expiresAt: new Date(Date.now() + 24 * 3600_000).toISOString() },
      ]);
    await toShare();
    await act(async () => submit().click());
    await act(async () => spy.sends[0]!.resolve({ kind: 'lost' }));
    await act(async () => {});
    expect(location.replace).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(20_000));
    expect(location.replace).toHaveBeenCalledWith('/es/swipe/flash/slow');
  });

  it('does not take a Flash that was already there for the new one', async () => {
    listMine.mockResolvedValue([
      { id: 'old', expiresAt: new Date(Date.now() + 3 * 3600_000).toISOString() },
    ]);
    await toShare();
    await act(async () => submit().click());
    await act(async () => spy.sends[0]!.resolve({ kind: 'lost' }));
    await act(async () => {});
    await act(async () => vi.advanceTimersByTimeAsync(20_000));
    expect(location.replace).not.toHaveBeenCalled();
    expect(text()).toContain('FlashComposer.share.notPublished');
  });

  it('ignores a second press while it is looking', async () => {
    listMine.mockResolvedValue([]);
    await toShare();
    await act(async () => submit().click());
    await act(async () => spy.sends[0]!.resolve({ kind: 'lost' }));
    await act(async () => {});
    expect(text()).toContain('FlashComposer.share.checking');
    await act(async () => submit()?.click());
    expect(spy.sends).toHaveLength(1);
  });
});

describe('a 401 and what follows', () => {
  const refused401 = { kind: 'refused', status: 401, code: undefined, retryAfter: undefined };

  it('goes to the Flash when the second send, after the refresh, is published', async () => {
    listMine.mockResolvedValue([]);
    await toShare();
    await act(async () => submit().click());
    await act(async () => spy.sends[0]!.resolve(refused401 as UploadResult));
    await act(async () => {});
    await act(async () => spy.sends[1]!.resolve({ kind: 'ok', id: 'again' }));
    expect(location.replace).toHaveBeenCalledWith('/es/swipe/flash/again');
    expect(spy.sends).toHaveLength(2);
  });

  it('sends once more even when the refresh call itself fails', async () => {
    listMine.mockRejectedValue(new Error('down'));
    await toShare();
    await act(async () => submit().click());
    await act(async () => spy.sends[0]!.resolve(refused401 as UploadResult));
    await act(async () => {});
    expect(spy.sends).toHaveLength(2);
  });

  it('lets the person press Retry after the session ended, and that is a new first send', async () => {
    listMine.mockResolvedValue([]);
    await toShare();
    await act(async () => submit().click());
    await act(async () => spy.sends[0]!.resolve(refused401 as UploadResult));
    await act(async () => {});
    await act(async () => spy.sends[1]!.resolve(refused401 as UploadResult));
    expect(text()).toContain('Swipe.flash.errors.sessionEnded');
    await act(async () => retry()!.click());
    expect(spy.sends).toHaveLength(3);
  });
});

describe('the leaving of the page', () => {
  it('asks before a tab close from the editor on, and never at the camera or after leaving', async () => {
    await act(async () =>
      root.render(
        <FlashComposer
          uploadPath="/es/swipe/api/flash"
          liveCount={0}
          deckHref="/es/swipe/deck"
          viewerBase="/es/swipe/flash"
          completeHref="/es/swipe/deck"
          listMine={listMine}
        />,
      ),
    );
    const ask = () => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(ask()).toBe(false);
    await act(async () => container.querySelector<HTMLButtonElement>('button')!.click());
    await act(async () => {});
    expect(ask()).toBe(true);
    // Once it is leaving (published), the browser's question must not stand in the way.
    await act(async () => container.querySelector<HTMLButtonElement>('button')!.click());
    await act(async () => submit().click());
    await act(async () => spy.sends[0]!.resolve({ kind: 'ok', id: 'f1' }));
    expect(ask()).toBe(false);
  });

  it('turns a click on a link outside the composer into the discard question once there is a photo', async () => {
    await toShare();
    const link = document.createElement('a');
    link.href = '/es/swipe/deck';
    document.body.append(link);
    const click = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    link.dispatchEvent(click);
    link.remove();
    expect(click.defaultPrevented).toBe(true);
  });
});
