// @vitest-environment happy-dom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UploadResult } from '@/lib/flash-composer/upload';

const spy = vi.hoisted(() => ({
  sends: [] as {
    path: string;
    form: FormData;
    resolve: (result: UploadResult) => void;
    onSent: () => void;
  }[],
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
  EditorStep: ({
    onNext,
    onRetake,
    announce,
  }: {
    onNext: () => void;
    onRetake: () => void;
    announce: (text: string) => void;
  }) => (
    <>
      <button type="button" onClick={onNext}>
        next
      </button>
      <button type="button" onClick={() => announce('Crop changed')}>
        say
      </button>
      <button type="button" onClick={onRetake}>
        retake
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
  sendFlash: (path: string, form: FormData, handlers: { onSent: () => void }) => {
    let resolve!: (result: UploadResult) => void;
    const done = new Promise<UploadResult>((r) => (resolve = r));
    let out = false;
    spy.sends.push({
      path,
      form,
      resolve,
      onSent: () => {
        out = true;
        handlers.onSent();
      },
    });
    return {
      done,
      cancel: () => {
        // As the real one: once the body is out there is nothing to cancel.
        if (out) return;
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

vi.mock('./FlashPreview', () => ({
  FlashPreview: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

import { FlashComposer } from './FlashComposer';
import { NO_PLACES } from './test-support';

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
        deckHref="/es/swipe/deck"
        viewerBase="/es/swipe/flash"
        completeHref="/es/swipe/deck"
        listMine={listMine}
        listMatches={async () => []}
        places={NO_PLACES}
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
    deckHref: '/es/swipe/deck',
    viewerBase: '/es/swipe/flash',
    completeHref: '/es/swipe/deck',
    listMine,
    listMatches: async () => [],
    places: NO_PLACES,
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
    // The composer's entries are undone first (two: the editor and the share step), then a full load.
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

  it('cancels before the body is out and goes back to the idle step, nothing published', async () => {
    await toShare();
    await act(async () => submit().click());
    await act(async () =>
      [...container.querySelectorAll('button')]
        .find((b) => b.textContent === 'FlashComposer.share.cancel')!
        .click(),
    );
    expect(spy.cancelled).toBe(1);
    expect(location.replace).not.toHaveBeenCalled();
    expect(submit().getAttribute('aria-disabled')).toBeNull();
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
          deckHref="/es/swipe/deck"
          viewerBase="/es/swipe/flash"
          completeHref="/es/swipe/deck"
          listMine={listMine}
          listMatches={async () => []}
          places={NO_PLACES}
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

describe('whom each button reaches, and how it opens', () => {
  const named = (name: string) =>
    [...container.querySelectorAll('button')].find(
      (b) => b.textContent === name || b.getAttribute('aria-label') === name,
    )!;
  const tap = (name: string) => act(async () => named(name).click());
  const sent = (at = 0) => {
    const { form } = spy.sends[at]!;
    return [form.get('audience'), form.get('viewMode')];
  };
  const busyServer = {
    kind: 'refused',
    status: 500,
    code: undefined,
    retryAfter: undefined,
  } as const;

  beforeEach(() => {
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
    return () => {
      delete (HTMLDialogElement.prototype as { showModal?: unknown }).showModal;
      delete (HTMLDialogElement.prototype as { close?: unknown }).close;
    };
  });

  it('Share goes to the deck, as many times as they like', async () => {
    await toShare();
    await tap('FlashComposer.share.submit');
    expect(sent()).toEqual(['DECK', 'WINDOW']);
  });

  it('Matches only goes to the matches', async () => {
    await toShare();
    await tap('FlashComposer.share.matches');
    expect(sent()).toEqual(['MATCHES', 'WINDOW']);
  });

  it('View once goes out with either button, and off again it does not', async () => {
    await toShare();
    const toggle = async () => {
      await tap('FlashComposer.share.options');
      await act(async () => container.querySelector<HTMLInputElement>('[role=switch]')!.click());
      await act(async () =>
        container
          .querySelector<HTMLButtonElement>(
            'dialog dialog[open] button[aria-label="FlashComposer.close"]',
          )!
          .click(),
      );
    };
    await toggle();
    await tap('FlashComposer.share.matches');
    expect(sent()).toEqual(['MATCHES', 'ONCE']);
    await act(async () => spy.sends[0]!.resolve({ kind: 'aborted' }));
    await tap('FlashComposer.share.submit');
    expect(sent(1)).toEqual(['DECK', 'ONCE']);
    await act(async () => spy.sends[1]!.resolve({ kind: 'aborted' }));
    await toggle();
    await tap('FlashComposer.share.submit');
    expect(sent(2)).toEqual(['DECK', 'WINDOW']);
  });

  it('Escape in a sheet closes the sheet only: the discard question does not open', async () => {
    await toShare();
    const asking = () =>
      container
        .querySelector('dialog[aria-labelledby="flash-discard-title"]')!
        .hasAttribute('open');
    const escape = (target: Element) =>
      act(async () => {
        target.dispatchEvent(new Event('cancel', { cancelable: true }));
      });
    for (const name of ['FlashComposer.share.options', 'FlashComposer.share.facts']) {
      await tap(name);
      await escape(container.querySelector('dialog dialog[open]')!);
      expect(container.querySelector('dialog dialog[open]'), name).toBeNull();
      expect(asking(), name).toBe(false);
    }
    await escape(container.querySelector('dialog')!);
    expect(asking()).toBe(true);
  });

  it('a new photo starts with View once off, and Retake asks first when it was on', async () => {
    await toShare();
    await tap('FlashComposer.share.options');
    await act(async () => container.querySelector<HTMLInputElement>('[role=switch]')!.click());
    await act(async () => {
      window.history.replaceState({ flash: 1 }, '');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await tap('retake');
    await tap('FlashComposer.discard.discard');
    await tap('pick');
    await act(async () => {});
    await tap('next');
    await tap('FlashComposer.share.submit');
    expect(sent()).toEqual(['DECK', 'WINDOW']);
  });

  it('the two buttons in the same instant publish once, to the first one pressed', async () => {
    await toShare();
    await act(async () => {
      named('FlashComposer.share.matches').click();
      named('FlashComposer.share.submit').click();
    });
    expect(spy.sends).toHaveLength(1);
    expect(sent()).toEqual(['MATCHES', 'WINDOW']);
  });

  it('Try again repeats the audience that was refused, never the wider one', async () => {
    await toShare();
    await tap('FlashComposer.share.matches');
    await act(async () => spy.sends[0]!.resolve(busyServer));
    await tap('FlashComposer.share.retryMatches');
    expect(sent(1)).toEqual(['MATCHES', 'WINDOW']);
  });

  it('the send after a refreshed session keeps the audience', async () => {
    listMine.mockResolvedValue([]);
    await toShare();
    await tap('FlashComposer.share.matches');
    await act(async () => spy.sends[0]!.resolve({ ...busyServer, status: 401 }));
    await act(async () => {});
    expect(sent(1)).toEqual(['MATCHES', 'WINDOW']);
  });
});

describe('Back while the Flash goes out', () => {
  const goBack = () =>
    act(async () => {
      window.history.replaceState({ flash: 1 }, '');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });

  it('cancels it while the body is on its way, and the next press sends again', async () => {
    await toShare();
    await act(async () => submit().click());
    await goBack();
    expect(spy.cancelled).toBe(1);
    expect(submit()).toBeUndefined();
    await act(async () => container.querySelector<HTMLButtonElement>('button')!.click());
    await act(async () => submit().click());
    expect(spy.sends).toHaveLength(2);
  });

  it('stays once the body is out, since the Flash may be published', async () => {
    await toShare();
    await act(async () => submit().click());
    await act(async () => spy.sends[0]!.onSent());
    await goBack();
    expect(spy.cancelled).toBe(0);
    expect(text()).toContain('FlashComposer.share.processing');
    await act(async () => spy.sends[0]!.resolve({ kind: 'ok', id: 'f1' }));
    expect(location.replace).toHaveBeenCalledWith('/es/swipe/flash/f1');
  });
});

describe('leaving while the Flash goes out', () => {
  const refused401 = {
    kind: 'refused',
    status: 401,
    code: undefined,
    retryAfter: undefined,
  } as const;
  const asking = () =>
    container.querySelector('dialog[aria-labelledby="flash-discard-title"]')!.hasAttribute('open');
  const escape = () =>
    act(async () => {
      container.querySelector('dialog')!.dispatchEvent(new Event('cancel', { cancelable: true }));
    });
  const discard = () =>
    act(async () =>
      [...container.querySelectorAll('button')]
        .find((b) => b.textContent === 'FlashComposer.discard.discard')!
        .click(),
    );
  /** A press on a link of the page around the composer. */
  const outsideLink = async () => {
    const link = document.createElement('a');
    link.href = '/es/swipe/deck';
    document.body.append(link);
    const click = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    await act(async () => void link.dispatchEvent(click));
    link.remove();
    return click.defaultPrevented;
  };
  const said = () => container.querySelector('output[aria-live]')!.textContent;
  const nobodySent = () => {
    expect(location.replace).not.toHaveBeenCalled();
    expect(location.assign).not.toHaveBeenCalled();
  };
  /** An answer of the page that the test gives when it wants. */
  const heldList = () => {
    let answer!: (mine: { id: string; expiresAt: string }[]) => void;
    listMine.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    return (mine: { id: string; expiresAt: string }[]) => act(async () => answer(mine));
  };
  const published = () => [
    { id: 'late', expiresAt: new Date(Date.now() + 24 * 3600_000).toISOString() },
  ];

  beforeEach(() => {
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
    return () => {
      delete (HTMLDialogElement.prototype as { showModal?: unknown }).showModal;
      delete (HTMLDialogElement.prototype as { close?: unknown }).close;
    };
  });

  it('while the body is on its way Discard cancels it, and nothing goes on after', async () => {
    await toShare();
    await act(async () => submit().click());
    await escape();
    expect(asking()).toBe(true);
    await discard();
    expect(spy.cancelled).toBe(1);
    expect(location.assign).toHaveBeenCalledTimes(1);
    expect(location.assign).toHaveBeenCalledWith('/es/swipe/deck');
    expect(location.replace).not.toHaveBeenCalled();
    expect(spy.sends).toHaveLength(1);
  });

  it.each([
    ['Escape', escape],
    ['a link outside', async () => expect(await outsideLink()).toBe(true)],
  ])(
    '%s once the body is out offers no Discard: the person stays for the answer',
    async (_n, go) => {
      await toShare();
      await act(async () => submit().click());
      await act(async () => spy.sends[0]!.onSent());
      await go();
      expect(asking()).toBe(false);
      expect(said()).toBe('FlashComposer.share.processing');
      nobodySent();
      expect(spy.sends).toHaveLength(1);
      // The answer still counts: a refusal is told, and from there the question is back.
      await act(async () =>
        spy.sends[0]!.resolve({ ...refused401, status: 429, code: 'FLASH_SERVER_FULL' }),
      );
      expect(text()).toContain('Swipe.flash.errors.busy');
      await escape();
      expect(asking()).toBe(true);
    },
  );

  it.each([
    ['Escape', escape],
    ['a link outside', async () => expect(await outsideLink()).toBe(true)],
  ])('%s while it is looked for offers no Discard either', async (_n, go) => {
    const answer = heldList();
    await toShare();
    await act(async () => submit().click());
    await act(async () => spy.sends[0]!.onSent());
    await act(async () => spy.sends[0]!.resolve({ kind: 'lost' }));
    await go();
    expect(asking()).toBe(false);
    expect(said()).toBe('FlashComposer.share.checking');
    nobodySent();
    await answer(published());
    expect(location.replace).toHaveBeenCalledWith('/es/swipe/flash/late');
    expect(spy.sends).toHaveLength(1);
  });

  it('a question that was open when the body went out goes away', async () => {
    await toShare();
    await act(async () => submit().click());
    await escape();
    expect(asking()).toBe(true);
    await act(async () => spy.sends[0]!.onSent());
    expect(asking()).toBe(false);
    // Pressed in the instant before it goes: too late to discard.
    await discard();
    nobodySent();
  });

  it('Back over two steps once the body is out stays on the step', async () => {
    await toShare();
    await act(async () => submit().click());
    await act(async () => spy.sends[0]!.onSent());
    await act(async () => {
      window.history.replaceState({ flash: 0 }, '');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(asking()).toBe(false);
    expect((window.history.state as { flash: number }).flash).toBe(2);
    expect(text()).toContain('FlashComposer.share.processing');
  });

  it('Discard while the session is refreshed: the second upload never starts', async () => {
    const answer = heldList();
    await toShare();
    await act(async () => submit().click());
    await act(async () => spy.sends[0]!.onSent());
    await act(async () => spy.sends[0]!.resolve(refused401));
    // Nothing was stored: the person can leave.
    await escape();
    expect(asking()).toBe(true);
    await discard();
    expect(location.assign).toHaveBeenCalledTimes(1);
    await answer([]);
    expect(spy.sends).toHaveLength(1);
    expect(location.assign).toHaveBeenCalledTimes(1);
    expect(location.replace).not.toHaveBeenCalled();
  });

  it('Cancel while the session is refreshed stops it too, and the next press sends', async () => {
    const answer = heldList();
    await toShare();
    await act(async () => submit().click());
    await act(async () => spy.sends[0]!.resolve(refused401));
    await act(async () =>
      [...container.querySelectorAll('button')]
        .find((b) => b.textContent === 'FlashComposer.share.cancel')!
        .click(),
    );
    await answer([]);
    expect(spy.sends).toHaveLength(1);
    await act(async () => submit().click());
    expect(spy.sends).toHaveLength(2);
  });

  it('the page gone while the session is refreshed: nothing is sent', async () => {
    const answer = heldList();
    await toShare();
    await act(async () => submit().click());
    await act(async () => spy.sends[0]!.resolve(refused401));
    await act(async () => root.unmount());
    await answer([]);
    expect(spy.sends).toHaveLength(1);
    nobodySent();
    root = createRoot(container);
  });

  it('the page gone while it is looked for: nobody is sent to the Flash', async () => {
    const answer = heldList();
    await toShare();
    await act(async () => submit().click());
    await act(async () => spy.sends[0]!.resolve({ kind: 'lost' }));
    await act(async () => root.unmount());
    await answer(published());
    nobodySent();
    expect(spy.sends).toHaveLength(1);
    root = createRoot(container);
  });

  it('the page gone before the second look: there is no second look', async () => {
    listMine.mockResolvedValue([]);
    await toShare();
    await act(async () => submit().click());
    await act(async () => spy.sends[0]!.resolve({ kind: 'lost' }));
    await act(async () => {});
    await act(async () => root.unmount());
    listMine.mockResolvedValue(published());
    await act(async () => vi.advanceTimersByTimeAsync(20_000));
    expect(listMine).toHaveBeenCalledTimes(1);
    nobodySent();
    root = createRoot(container);
  });

  it('a look-up that found nothing gives the question back', async () => {
    listMine.mockResolvedValue([]);
    await toShare();
    await act(async () => submit().click());
    await act(async () => spy.sends[0]!.onSent());
    await act(async () => spy.sends[0]!.resolve({ kind: 'lost' }));
    await act(async () => {});
    await act(async () => vi.advanceTimersByTimeAsync(20_000));
    expect(text()).toContain('FlashComposer.share.notPublished');
    await escape();
    expect(asking()).toBe(true);
  });

  it('the page gone before the answer: a Flash that was published takes nobody anywhere', async () => {
    await toShare();
    await act(async () => submit().click());
    await act(async () => spy.sends[0]!.onSent());
    await act(async () => root.unmount());
    await act(async () => spy.sends[0]!.resolve({ kind: 'ok', id: 'f1' }));
    nobodySent();
    root = createRoot(container);
  });
});

it('a photo that is ready after the page is gone adds no step to its history', async () => {
  const pushed = vi.spyOn(window.history, 'pushState');
  await act(async () =>
    root.render(
      <FlashComposer
        uploadPath="/es/swipe/api/flash"
        deckHref="/es/swipe/deck"
        viewerBase="/es/swipe/flash"
        completeHref="/es/swipe/deck"
        listMine={listMine}
        listMatches={async () => []}
        places={NO_PLACES}
      />,
    ),
  );
  const before = spy.released;
  act(() => {
    container.querySelector<HTMLButtonElement>('button')!.click();
    root.unmount();
  });
  await act(async () => {});
  expect(pushed).not.toHaveBeenCalled();
  expect(spy.released).toBeGreaterThan(before);
  pushed.mockRestore();
  root = createRoot(container);
});
