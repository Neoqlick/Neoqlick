// @vitest-environment happy-dom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MyPhoto } from '@/lib/api/swipe';
import { MyPhotos } from './MyPhotos';

const actions = vi.hoisted(() => ({
  setPhotos: null as null | ((photos: MyPhoto[]) => void),
  setView: null as null | ((view: { album?: boolean; canAdd?: boolean }) => void),
  remove: null as null | ((locale: string, id: string) => void),
  deleted: [] as string[],
  moved: [] as [string, boolean][],
}));

vi.mock('next-intl', () => ({
  useTranslations: (namespace: string) => (key: string, values?: Record<string, unknown>) =>
    `${namespace}.${key}${values ? ` ${JSON.stringify(values)}` : ''}`,
}));
vi.mock('next/navigation', async (original) => ({
  ...(await original<typeof import('next/navigation')>()),
  useRouter: () => ({ refresh: vi.fn() }),
}));
vi.mock('@/app/[locale]/swipe/actions', () => ({
  deletePhotoAction: async (locale: string, id: string) => {
    actions.deleted.push(id);
    actions.remove?.(locale, id);
    return { status: 'success' };
  },
  movePhotoAction: async (_locale: string, id: string, album: boolean) => {
    actions.moved.push([id, album]);
    actions.remove?.(_locale, id);
    return { status: 'success' };
  },
  highlightPhotoAction: async () => ({ status: 'success' }),
  replacePhotoAction: async () => ({ ok: true }),
}));
vi.mock('./PhotoUpload', () => ({
  PhotoUpload: ({
    label,
    consentLabel,
    submitLabel,
    onSent,
  }: {
    label: string;
    consentLabel?: string;
    submitLabel: string;
    onSent?: () => void;
  }) => (
    <div data-upload={label} data-tick={consentLabel} data-submit={submitLabel}>
      <button type="button" data-sent onClick={() => onSent?.()}>
        sent
      </button>
    </div>
  ),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const photo = (id: string, extra: Partial<MyPhoto> = {}): MyPhoto => ({
  id,
  ref: `REF-${id}`,
  status: 'LIVE',
  rejectReason: null,
  width: 600,
  height: 800,
  inAlbum: false,
  createdAt: '2026-11-30T10:00:00.000Z',
  ...extra,
});

const upload = async () => ({ ok: true as const });

describe('MyPhotos: a grid of three, a dialog per photo', () => {
  let container: HTMLDivElement;
  let root: Root;

  const tiles = () => [...container.querySelectorAll<HTMLButtonElement>('ul button')];
  const dialog = () => container.querySelector<HTMLDialogElement>('dialog');
  const text = (el: Element | null) => el?.textContent ?? '';
  const button = (label: string) =>
    [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      text(b).includes(label),
    )!;

  /** Renders the grid with a list the deletes and moves really shorten. */
  async function render(
    initial: MyPhoto[],
    props: { canAdd?: boolean; album?: boolean } = {},
    // The photos of both tabs, when the grid shows only one of them.
    everyone?: MyPhoto[],
  ) {
    function Harness() {
      const [photos, setPhotos] = useState(initial);
      const [view, setView] = useState(props);
      actions.setPhotos = setPhotos;
      actions.setView = (change) => setView((now) => ({ ...now, ...change }));
      actions.remove = (_locale, id) => setPhotos((list) => list.filter((one) => one.id !== id));
      return (
        <MyPhotos
          locale="es"
          photos={photos}
          album={view.album ?? false}
          anyMarked={(everyone ?? photos).some((one) => one.status === 'LIVE' && one.watermarked)}
          canAdd={view.canAdd ?? true}
          addNote={<p data-note>cannot add</p>}
          rules="What may be uploaded"
          uploadAction={upload}
        />
      );
    }
    await act(async () => root.render(<Harness />));
  }

  beforeEach(() => {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    actions.deleted.length = 0;
    actions.moved.length = 0;
    vi.stubGlobal('requestAnimationFrame', (run: () => void) => {
      run();
      return 0;
    });
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it('draws a three-column grid of photo tiles, the plus tile last, each named “Photo n, state”', async () => {
    await render([photo('a'), photo('b', { status: 'PENDING' })]);
    expect(container.querySelector('ul')?.className).toContain('grid');
    expect(tiles()).toHaveLength(3);
    const images = [...container.querySelectorAll('img')];
    expect(images.map((img) => img.alt)).toEqual([
      'Swipe.me.photos.photoAlt {"number":1,"status":"Swipe.me.photos.status.LIVE"}',
      'Swipe.me.photos.photoAlt {"number":2,"status":"Swipe.me.photos.status.PENDING"}',
    ]);
    expect(text(tiles()[2]!)).toContain('Swipe.me.photos.add');
    expect(container.querySelector('[data-note]')).toBeNull();
  });

  it.each([10, 30, 120])(
    'keeps the plus tile with %i photos, and every picture waits until it is near the screen',
    async (count) => {
      await render(Array.from({ length: count }, (_, i) => photo(`p${i}`)));
      expect(tiles()).toHaveLength(count + 1);
      expect(text(tiles()[count]!)).toContain('Swipe.me.photos.add');
      expect(container.querySelector('[data-note]')).toBeNull();
      const images = [...container.querySelectorAll('img')];
      expect(images).toHaveLength(count);
      for (const image of images) {
        expect(image.getAttribute('loading')).toBe('lazy');
        expect(image.getAttribute('decoding')).toBe('async');
      }
    },
  );

  it('has no plus tile when nothing can be added, and says why where it would be', async () => {
    await render([photo('a')], { canAdd: false });
    expect(tiles()).toHaveLength(1);
    expect(container.querySelector('[data-note]')).not.toBeNull();
  });

  it('shows a rejected or hidden photo by its state only: no image is asked for', async () => {
    await render([photo('r', { status: 'REJECTED' }), photo('h', { status: 'HIDDEN' })]);
    expect(container.querySelectorAll('img')).toHaveLength(0);
    expect(text(tiles()[0]!)).toContain('status.REJECTED');
    expect(text(tiles()[1]!)).toContain('status.HIDDEN');
    // Once each, whole: a badge over it would say it again, cut on a small screen.
    expect(text(tiles()[0]!).split('status.REJECTED')).toHaveLength(2);
  });

  it('opens a photo with its state, reference and date, and gives the focus back to its tile on close', async () => {
    await render([photo('a'), photo('b')]);
    tiles()[1]!.focus();
    await act(async () => tiles()[1]!.click());
    expect(dialog()).not.toBeNull();
    const facts = text(dialog()!.querySelector('dl'));
    expect(facts).toContain('status.LIVE');
    expect(facts).toContain('REF-b');
    expect(facts).toContain('30');
    expect(dialog()!.getAttribute('aria-labelledby')).toBe('my-photo-title');
    await act(async () => button('profileView.close').click());
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(tiles()[1]);
  });

  it('gives the reason of a rejection and of nothing else', async () => {
    await render([
      photo('r', { status: 'REJECTED', rejectReason: 'Not you in the photo' }),
      photo('h', { status: 'HIDDEN', rejectReason: 'secret team note' }),
      photo('p', { status: 'PENDING', rejectReason: 'stale reason' }),
    ]);
    await act(async () => tiles()[0]!.click());
    expect(text(dialog())).toContain('Not you in the photo');
    expect(text(dialog()?.querySelector('dl') ?? null)).toContain('photos.reason');
    await act(async () => button('profileView.close').click());
    for (const index of [1, 2]) {
      await act(async () => tiles()[index]!.click());
      expect(text(dialog()), String(index)).not.toMatch(/secret team note|stale reason/);
      expect(text(dialog()?.querySelector('dl') ?? null)).not.toContain('photos.reason');
      await act(async () => button('profileView.close').click());
    }
  });

  it('says the removed-image reason in our own words', async () => {
    await render([
      photo('r', {
        status: 'REJECTED',
        rejectReason: 'This image was removed from Swipe and cannot be uploaded',
      }),
    ]);
    await act(async () => tiles()[0]!.click());
    expect(text(dialog())).toContain('Swipe.upload.blocked');
    expect(text(dialog())).not.toContain('cannot be uploaded');
  });

  it('offers no move for a rejected photo, and the move the other way for the album’s', async () => {
    await render([photo('r', { status: 'REJECTED' }), photo('x', { inAlbum: true })], {
      album: true,
    });
    await act(async () => tiles()[0]!.click());
    expect(text(dialog())).not.toContain('toAlbum');
    expect(text(dialog())).not.toContain('toPublic');
    await act(async () => button('profileView.close').click());
    await act(async () => tiles()[1]!.click());
    expect(text(dialog())).toContain('photos.toPublic');
  });

  it('asks before deleting, and deletes only after the confirmation', async () => {
    await render([photo('a'), photo('b')]);
    await act(async () => tiles()[0]!.click());
    await act(async () => button('photos.delete').click());
    expect(actions.deleted).toEqual([]);
    expect(text(dialog())).toContain('photos.deleteConfirm');
    // Cancelling goes back to the one button.
    await act(async () => button('photos.cancel').click());
    expect(text(dialog())).not.toContain('photos.deleteConfirm');
    expect(actions.deleted).toEqual([]);
    await act(async () => button('photos.delete').click());
    await act(async () => button('photos.deleteYes').click());
    await act(async () => {});
    expect(actions.deleted).toEqual(['a']);
  });

  it('puts the focus on the next photo when the open one is deleted, the one before for the last', async () => {
    await render([photo('a'), photo('b'), photo('c')]);
    await act(async () => tiles()[1]!.click());
    await act(async () => button('photos.delete').click());
    await act(async () => button('photos.deleteYes').click());
    await act(async () => {});
    expect(dialog()).toBeNull();
    expect(tiles().map((tile) => text(tile)).length).toBe(3);
    // `a` and `c` are left: `c` took the place of `b`.
    expect(document.activeElement).toBe(tiles()[1]);
    expect(container.querySelectorAll('img')[1]?.getAttribute('src')).toContain('/c');

    await act(async () => tiles()[1]!.click());
    await act(async () => button('photos.delete').click());
    await act(async () => button('photos.deleteYes').click());
    await act(async () => {});
    // Only `a` is left: the focus goes back to it.
    expect(document.activeElement).toBe(tiles()[0]);
  });

  it('puts the focus on the plus tile when the last photo is gone', async () => {
    await render([photo('a')]);
    await act(async () => tiles()[0]!.click());
    await act(async () => button('photos.delete').click());
    await act(async () => button('photos.deleteYes').click());
    await act(async () => {});
    expect(tiles()).toHaveLength(1);
    expect(document.activeElement).toBe(tiles()[0]);
    expect(text(tiles()[0]!)).toContain('photos.add');
  });

  it('announces nothing when the open photo goes for another reason (another tab, the team)', async () => {
    await render([photo('a'), photo('b')]);
    await act(async () => tiles()[0]!.click());
    await act(async () => actions.remove?.('es', 'a'));
    expect(container.querySelector('dialog')).toBeNull();
    expect(container.querySelector('[aria-live="polite"]')?.textContent ?? '').toBe('');
  });

  it('opens the upload from the plus tile, in the right tab’s words', async () => {
    await render([], { album: true });
    expect(text(container)).not.toContain('What may be uploaded');
    await act(async () => tiles()[0]!.click());
    expect(text(container)).toContain('What may be uploaded');
    expect(container.querySelector('[data-upload]')?.getAttribute('data-upload')).toBe(
      'Swipe.me.photos.pickAlbum',
    );
    // No tick at an upload: the declaration is in the terms.
    expect(container.querySelector('[data-upload]')?.hasAttribute('data-tick')).toBe(false);
    await act(async () => button('profileView.close').click());
    expect(document.activeElement).toBe(tiles()[0]);
  });

  it('does not open a dialog by itself in the other tab after a photo was moved there', async () => {
    await render([photo('a'), photo('b')]);
    await act(async () => tiles()[0]!.click());
    await act(async () => button('photos.toAlbum').click());
    await act(async () => {});
    expect(dialog()).toBeNull();
    // The page now shows the album, where the moved photo is: nothing opens.
    await act(async () => {
      actions.setPhotos?.([photo('a', { inAlbum: true })]);
      actions.setView?.({ album: true });
    });
    expect(dialog()).toBeNull();
  });

  it('puts the focus on Cancel when Delete is pressed, and back on Delete when cancelled', async () => {
    await render([photo('a')]);
    await act(async () => tiles()[0]!.click());
    await act(async () => button('photos.delete').click());
    expect(document.activeElement).toBe(button('photos.cancel'));
    await act(async () => button('photos.cancel').click());
    expect(document.activeElement).toBe(button('photos.delete'));
  });

  it('says in one polite live region that a photo was deleted or moved', async () => {
    await render([photo('a'), photo('b')]);
    const region = () => container.querySelectorAll('[aria-live="polite"]');
    expect(region()).toHaveLength(1);
    expect(text(region()[0]!)).toBe('');
    await act(async () => tiles()[0]!.click());
    await act(async () => button('photos.toAlbum').click());
    await act(async () => {});
    expect(region()).toHaveLength(1);
    expect(text(region()[0]!)).toContain('photos.moved');
    await act(async () => tiles()[0]!.click());
    await act(async () => button('photos.delete').click());
    await act(async () => button('photos.deleteYes').click());
    await act(async () => {});
    expect(region()).toHaveLength(1);
    expect(text(region()[0]!)).toContain('photos.deleted');
  });

  it('focuses the heading when the add dialog closes and there is no plus tile any more', async () => {
    await render([photo('a')]);
    await act(async () => tiles()[1]!.click());
    await act(async () => actions.setView?.({ canAdd: false }));
    await act(async () => button('profileView.close').click());
    expect(document.activeElement).toBe(container.querySelector('p[tabindex="-1"]'));
  });

  describe('photos that still carry the old mark', () => {
    const marked = (id: string, extra: Partial<MyPhoto> = {}) =>
      photo(id, { watermarked: true, ...extra });
    const notice = () => container.querySelector('output[class*="oldMarkNotice"]');

    it('says it once above the grid while a live photo has the mark, and not otherwise', async () => {
      await render([photo('a'), marked('b')]);
      expect(text(notice())).toBe('Swipe.me.photos.oldMarkNotice');
      expect(container.querySelector('output[class*="oldMarkNotice"] button')).toBeNull();
      expect(notice()?.compareDocumentPosition(container.querySelector('ul')!)).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING,
      );
    });

    it('is quiet when no photo is both live and marked (hidden, rejected, in review, unmarked)', async () => {
      await render([
        photo('a'),
        marked('b', { status: 'HIDDEN' }),
        marked('c', { status: 'REJECTED' }),
        marked('d', { status: 'PENDING' }),
        photo('e', { watermarked: false }),
      ]);
      expect(notice()).toBeNull();
      expect(container.textContent).not.toContain('oldMark');
    });

    it('goes by itself once the marked photo is gone', async () => {
      await render([marked('a'), photo('b')]);
      expect(notice()).not.toBeNull();
      await act(async () => actions.setPhotos!([photo('b')]));
      expect(notice()).toBeNull();
    });

    it('puts a badge with words on each marked tile only', async () => {
      await render([photo('a'), marked('b')]);
      expect(text(tiles()[0]!)).not.toContain('oldMark');
      expect(text(tiles()[1]!)).toContain('Swipe.me.photos.oldMark');
    });

    it('offers Replace in the photo’s dialog, named for the photo, and not for an unmarked one', async () => {
      await render([photo('a'), marked('b')]);
      await act(async () => tiles()[0]!.click());
      expect(button('Swipe.me.photos.replace')).toBeUndefined();
      await act(async () => button('Swipe.me.photos.cancel')?.click());
      await act(async () => dialog()!.dispatchEvent(new Event('close')));
      await act(async () => tiles()[1]!.click());
      const replace = button('Swipe.me.photos.replace')!;
      expect(replace.getAttribute('aria-label')).toContain('replaceFor');
      expect(text(dialog())).toContain('Swipe.me.photos.oldMark');
    });

    it('opens the upload with its own words and puts the focus on its heading', async () => {
      await render([marked('a')]);
      await act(async () => tiles()[0]!.click());
      await act(async () => button('Swipe.me.photos.replace')!.click());
      expect(container.querySelector('[data-submit="Swipe.me.photos.replaceSend"]')).not.toBeNull();
      expect(text(dialog())).toContain('Swipe.me.photos.replaceHelp');
      expect(text(dialog())).not.toContain('takes the place');
      const heading = dialog()!.querySelector('h3')!;
      expect(heading.getAttribute('tabindex')).toBe('-1');
      expect(document.activeElement).toBe(heading);
      expect(dialog()!.querySelector('section')!.getAttribute('aria-labelledby')).toBe(heading.id);
      expect(heading.id).not.toBe('my-photo-replace');
    });

    it('gives the focus back to Replace when the upload is cancelled', async () => {
      await render([marked('a')]);
      await act(async () => tiles()[0]!.click());
      await act(async () => button('Swipe.me.photos.replace')!.click());
      await act(async () => button('Swipe.me.photos.cancel')!.click());
      const replace = button('Swipe.me.photos.replace')!;
      expect(replace).toBeDefined();
      expect(document.activeElement).toBe(replace);
    });

    it('says the new photo goes first on the card for a public photo, and nothing for an album one', async () => {
      await render([marked('old', { createdAt: '2026-11-01T10:00:00.000Z' }), marked('new')]);
      await act(async () => tiles()[0]!.click());
      await act(async () => button('Swipe.me.photos.replace')!.click());
      expect(text(dialog())).toContain('Swipe.me.photos.replaceFirst');
      await act(async () => actions.setPhotos!([marked('x', { inAlbum: true })]));
      await act(async () => tiles()[0]!.click());
      await act(async () => button('Swipe.me.photos.replace')!.click());
      expect(text(dialog())).toContain('Swipe.me.photos.replaceHelp');
      expect(text(dialog())).not.toContain('Swipe.me.photos.replaceFirst');
    });

    it('says it in a tab whose own photos are clean when the other tab has a marked one', async () => {
      await render([photo('a')], {}, [photo('a'), marked('b', { inAlbum: true })]);
      expect(notice()).not.toBeNull();
    });

    it('announces the replacement once the old photo has left the grid', async () => {
      await render([marked('a'), photo('b')]);
      await act(async () => tiles()[0]!.click());
      await act(async () => button('Swipe.me.photos.replace')!.click());
      await act(async () => container.querySelector<HTMLButtonElement>('[data-sent]')!.click());
      await act(async () => actions.setPhotos!([photo('b'), photo('c')]));
      expect(dialog()).toBeNull();
      expect(container.querySelector('output[aria-live="polite"]')?.textContent).toBe(
        'Swipe.me.photos.replaced',
      );
    });
  });
});
