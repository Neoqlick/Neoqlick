// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { photoFrame, ProfileView } from './ProfileView';
import type { ProfileData } from './logic';

vi.mock('next-intl', () => ({
  useTranslations: (namespace: string) => (key: string, values?: Record<string, unknown>) =>
    `${namespace}.${key}${values ? ` ${JSON.stringify(values)}` : ''}`,
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const photos = [
  { id: 'p1', ref: 'P1', width: 600, height: 800 },
  { id: 'p2', ref: 'P2', width: 800, height: 600 },
];

function profile(extra: Partial<ProfileData> = {}): ProfileData {
  return {
    nickname: 'ana_88',
    verified: true,
    age: 34,
    gender: 'WOMAN',
    country: 'ES',
    interests: ['travel' as never],
    bio: 'Hola',
    lovesYou: true,
    photos,
    ...extra,
  };
}

describe('ProfileView: what a profile shows, and nothing it asks for', () => {
  let container: HTMLDivElement;
  let root: Root;

  async function render(person: ProfileData, props: Record<string, unknown> = {}) {
    await act(async () => {
      root.render(
        <ProfileView
          locale="es"
          person={person}
          headingId="name"
          headingLevel={2}
          blur={false}
          {...props}
        />,
      );
    });
  }
  const click = async (element: Element | null) => {
    await act(async () => (element as HTMLElement).click());
  };
  const shown = () =>
    container.querySelector('img:not([aria-hidden])')?.getAttribute('src')?.split('/').pop();

  beforeEach(() => {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('shows name, badge, age, gender, country in that order, interests, bio and "loves you"', async () => {
    await render(profile());
    const text = container.textContent!;
    expect(container.querySelector('#name')?.textContent).toContain('ana_88');
    expect(container.querySelector('#name')?.textContent).toContain('Swipe.verified');
    expect(container.querySelector('p')?.textContent).toBe(
      'Swipe.profileView.age {"age":34} · Swipe.genders.WOMAN · España',
    );
    expect(text).toContain('Videochat.interests');
    expect(text).toContain('Hola');
    expect(text).toContain('Swipe.deck.lovesYou');
  });

  it('leaves out what is not there: no age, no country, no gender, no badge, no bio', async () => {
    await render(
      profile({
        age: null,
        country: null,
        gender: null,
        verified: false,
        bio: null,
        interests: [],
        lovesYou: false,
      }),
    );
    expect(container.textContent).not.toContain('Swipe.profileView.age');
    expect(container.textContent).not.toContain('Swipe.verified');
    expect(container.textContent).not.toContain('lovesYou');
    expect(container.querySelector('p')).toBeNull();
    expect(container.querySelector('ul')).toBeNull();
  });

  it('is one h1 on a page and one h2 in a dialog', async () => {
    await render(profile(), { headingLevel: 1 });
    expect(container.querySelector('h1#name')).not.toBeNull();
    await render(profile(), { headingLevel: 2 });
    expect(container.querySelector('h2#name')).not.toBeNull();
    expect(container.querySelector('article')?.getAttribute('aria-labelledby')).toBe('name');
  });

  it('gives each photo a frame of its own proportion, so no photo has bars or is cropped', async () => {
    await render(profile());
    const frame = container.querySelector<HTMLElement>('article > div')!;
    expect(frame.style.aspectRatio).toBe('600 / 800');
    await click(container.querySelector('button[aria-label="Swipe.deck.photoNext"]'));
    expect(shown()).toBe('p2');
    expect(frame.style.aspectRatio).toBe('800 / 600');
  });

  // jsdom drops a width written with min()/calc()/var(), so the rendered element can't show it; the
  // frame's style is photoFrame of the photo on screen (the test above proves it follows the photo).
  it('narrows a photo taller than the space allowed instead of framing it with bars', () => {
    expect(photoFrame(600, 800)).toEqual({
      aspectRatio: '600 / 800',
      width: 'min(100%, calc(var(--profile-photo-max, min(70dvh, 40rem)) * 600 / 800))',
    });
    expect(photoFrame(800, 600).width).toContain('* 800 / 600');
  });

  it('goes to the next and the previous photo, round, with a counter and the next one loaded ahead', async () => {
    await render(profile());
    expect(shown()).toBe('p1');
    expect(container.querySelector('output')?.textContent).toContain('"number":1,"count":2');
    expect(
      container.querySelector('img[aria-hidden="true"]')?.getAttribute('src')?.split('/').pop(),
    ).toBe('p2');
    await click(container.querySelector('button[aria-label="Swipe.deck.photoPrev"]'));
    expect(shown()).toBe('p2');
    await click(container.querySelector('button[aria-label="Swipe.deck.photoNext"]'));
    expect(shown()).toBe('p1');
  });

  it('has no buttons for one photo, and a note when there is none', async () => {
    await render(profile({ photos: [photos[0]!] }));
    expect(container.querySelectorAll('button')).toHaveLength(0);
    expect(container.querySelector('img[aria-hidden="true"]')).toBeNull();
    await render(profile({ photos: [] }));
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toContain('Swipe.profileView.noPhotos');
  });

  it('lets its owner keep the photo shown and the one revealed', async () => {
    const onIndexChange = vi.fn();
    const onReveal = vi.fn();
    await render(profile(), { index: 1, onIndexChange, blur: true, revealed: null, onReveal });
    expect(shown()).toBe('p2');
    await click(container.querySelector('button[aria-label="Swipe.deck.photoNext"]'));
    expect(onIndexChange).toHaveBeenCalledWith(0);
    await click(
      [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('reveal'))!,
    );
    expect(onReveal).toHaveBeenCalledWith('p2');
  });

  it('blurs a photo until it is revealed, per photo', async () => {
    await render(profile(), { blur: true });
    const blurred = () => /blurred/.test(container.querySelector('img')?.className ?? '');
    expect(blurred()).toBe(true);
    await click(
      [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('reveal'))!,
    );
    expect(blurred()).toBe(false);
    await click(container.querySelector('button[aria-label="Swipe.deck.photoNext"]'));
    expect(blurred()).toBe(true);
  });

  it('knows nothing of the deck: it neither votes nor asks for anything', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    await render(profile());
    await click(container.querySelector('button[aria-label="Swipe.deck.photoNext"]'));
    expect(fetchSpy).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});
