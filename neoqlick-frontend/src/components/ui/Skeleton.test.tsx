import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import en from '@/messages/en.json';
import es from '@/messages/es.json';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { LoadingRegion, Skeleton, SkeletonCards } from './Skeleton';

type Messages = Record<string, Record<string, unknown>>;

const state = vi.hoisted(() => ({ messages: {} as Record<string, Record<string, unknown>> }));

vi.mock('next-intl/server', () => ({
  getTranslations: async (namespace: string) => (key: string) => state.messages[namespace]![key],
}));

async function render(messages: Messages) {
  state.messages = messages;
  return renderToStaticMarkup(
    await LoadingRegion({ children: <Skeleton width="4rem" height="1rem" /> }),
  );
}

describe('LoadingRegion', () => {
  it('announces "Loading" once, politely, and hides the shapes from screen readers', async () => {
    const html = await render(en as Messages);
    expect(html.match(/<output/g)).toHaveLength(1);
    expect(html).toContain('>Loading</output>');
    expect(html).toContain('class="visually-hidden"');
    expect(html).toMatch(/<div aria-hidden="true"><span class="[^"]*"/);
  });

  it('speaks the language of the page', async () => {
    expect(await render(es as Messages)).toContain('>Cargando</output>');
  });
});

describe('Skeleton', () => {
  it('holds the size of what it stands for', () => {
    const html = renderToStaticMarkup(<Skeleton width="4rem" height="2rem" shape="pill" />);
    expect(html).toContain('width:4rem');
    expect(html).toContain('height:2rem');
  });
});

describe('a region that is loading', () => {
  it('says it is busy', async () => {
    expect(await render(en as Messages)).toMatch(/<div class="[^"]*region[^"]*" aria-busy="true">/);
  });
});

describe('SkeletonCards', () => {
  it('draws the cards of a list with the shape of the real ones, one list item each', () => {
    const html = renderToStaticMarkup(<SkeletonCards count={3} lines={2} />);
    expect(html.match(/<li class="[^"]*card[^"]*bordered[^"]*compact[^"]*">/g)).toHaveLength(3);
    // A title line and two lines under it, in each card.
    expect(html.match(/<span class="[^"]*block/g)).toHaveLength(9);
  });
});

// A page with a form that works without JavaScript (a plain Server Action `<form>`), and every indexed page, has no `loading.tsx`: a streamed
// fallback is swapped for the page by a script, so without one it stays on screen. A `loading.tsx`
// also covers every route under it (a bad id would answer 200, not 404): a list one sits in a
// `(list)` route group. Cruising's favourites, spots, meetups, rooms and trips, Videochat's contacts,
// room and `me` pages, Swipe's `me` pages and My Flashes (a `<details>` with a form), and Cruising's
// messages (the safety timer's forms in the gate) are such pages.
describe('the pages that work without JavaScript have no streamed fallback', () => {
  const APP = join(import.meta.dirname, '..', '..', 'app', '[locale]');
  it.each([
    'account/inbox',
    'cruising/notifications',
    'swipe/notifications',
    'videochat/notifications',
    'cruising/favorites',
    'cruising/my-spots',
    'cruising/meetups',
    'cruising/rooms',
    'cruising/trips',
    'videochat/contacts',
    'videochat/me',
    'videochat/room',
    'swipe/me',
    'swipe/my-flashes',
    'cruising/messages/(list)',
  ])('%s has no loading.tsx', (route) => {
    expect(existsSync(join(APP, route, 'loading.tsx'))).toBe(false);
  });
});

describe('the lists that can be empty show a skeleton while they load', () => {
  const APP = join(import.meta.dirname, '..', '..', 'app', '[locale]');
  // Their own content needs JavaScript, so the entry gate in its place is not a path without it.
  it.each(['swipe/matches/(list)', 'swipe/create', 'swipe/deck', 'swipe/live', 'swipe/now'])(
    '%s has a loading.tsx',
    (route) => {
      expect(existsSync(join(APP, route, 'loading.tsx'))).toBe(true);
    },
  );
});
