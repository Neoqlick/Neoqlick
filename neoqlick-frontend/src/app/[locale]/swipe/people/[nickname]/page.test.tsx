import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/errors';

const state = vi.hoisted(() => ({
  calls: [] as string[],
  gate: null as unknown,
  person: null as unknown,
  error: null as unknown,
  signedOut: false,
}));

class NotFound extends Error {}
class SignIn extends Error {}

vi.mock('next/navigation', () => ({
  notFound: () => {
    state.calls.push('notFound');
    throw new NotFound();
  },
}));
vi.mock('next-intl/server', () => ({
  getTranslations: async () => (key: string) => key,
}));
vi.mock('@/lib/auth/session', () => ({
  requireUser: async (_locale: string, next: string) => {
    state.calls.push(`requireUser ${next}`);
    if (state.signedOut) throw new SignIn();
  },
}));
vi.mock('@/lib/api/swipe', () => ({
  getSwipeStatus: async () => {
    state.calls.push('status');
    return { profile: { blurPhotos: true }, superLikesLeft: 2 };
  },
  getSwipePerson: async (name: string) => {
    state.calls.push(`person ${name}`);
    if (state.error) throw state.error;
    return state.person;
  },
}));
vi.mock('../../Gate', () => ({ SwipeGate: async () => state.gate }));
vi.mock('@/lib/webapp-request', () => ({ requestWebapp: async () => 'swipe' }));
vi.mock('../../actions', () => ({
  blockPersonAction: vi.fn(),
  reportAction: vi.fn(),
  voteAction: vi.fn(),
}));
vi.mock('@/components/swipe/PersonPage', () => ({
  PersonPage: (props: {
    person: { nickname: string };
    blur: boolean;
    superLikesLeft: number;
    alsoOn?: ReactNode;
  }) => (
    <div>
      <p data-testid="person">{`${props.person.nickname} blur=${props.blur} loves=${props.superLikesLeft}`}</p>
      {props.alsoOn}
    </div>
  ),
}));
// A stand-in that shows what the page handed the row (the real one is async).
vi.mock('@/components/adult/AlsoOnRow', () => ({
  AlsoOnRow: (props: { page: string; alsoOn?: unknown; mine?: boolean }) => (
    <i
      data-page={props.page}
      data-mine={String(props.mine)}
      data-also={JSON.stringify(props.alsoOn)}
    />
  ),
}));
vi.mock('@/components/ui/Button', () => ({
  Button: ({ children }: { children: string }) => <span>{children}</span>,
}));

import SwipePersonPage, { generateMetadata } from './page';

const run = (nickname: string, locale = 'en') =>
  SwipePersonPage({ params: Promise.resolve({ locale, nickname }) });
const render = async (nickname: string) => renderToStaticMarkup(await run(nickname));

beforeEach(() => {
  state.calls = [];
  state.gate = null;
  state.error = null;
  state.signedOut = false;
  state.person = { nickname: 'pepe_88' };
});

describe("a person's page, swipe.neoqlick.com/<username>", () => {
  it('asks a signed-out visitor to sign in before it looks anything up, the name included', async () => {
    state.signedOut = true;
    await expect(run('pepe_88')).rejects.toBeInstanceOf(SignIn);
    expect(state.calls).toEqual(['requireUser /en/swipe/people/pepe_88']);
  });

  it('is the gate of the app before the lookup: not entered, old terms, suspended', async () => {
    state.gate = <p>gate</p>;
    expect(await render('pepe_88')).toBe('<p>gate</p>');
    expect(state.calls).toEqual(['requireUser /en/swipe/people/pepe_88', 'status']);
  });

  it('is the one 404 for a text that cannot be a name, with nothing asked of the API', async () => {
    for (const name of ['pe', 'a-b-c', 'pepe.88', 'x'.repeat(21)]) {
      state.calls = [];
      await expect(run(name), name).rejects.toBeInstanceOf(NotFound);
      expect(state.calls.some((call) => call.startsWith('person') || call === 'status')).toBe(
        false,
      );
    }
  });

  it('is the same 404 for whatever the API says no to, and says nothing of the reason', async () => {
    state.error = new ApiError(404, { detail: 'Profile not found' });
    await expect(run('pepe_88')).rejects.toBeInstanceOf(NotFound);
    expect(state.calls.at(-1)).toBe('notFound');
  });

  it('answers one page to every name once the day’s misses are spent (HTTP 429)', async () => {
    state.error = new ApiError(429);
    const html = await render('pepe_88');
    expect(html).toContain('tooManyTitle');
    expect(html).toContain('tooManyBody');
    expect(state.calls).not.toContain('notFound');
  });

  it('does not hide any other failure behind a 404', async () => {
    state.error = new ApiError(500);
    await expect(run('pepe_88')).rejects.toBe(state.error);
    state.error = new ApiError(503);
    await expect(run('pepe_88')).rejects.toBe(state.error);
  });

  it('hands the row what the API returned in `alsoOn`, and nothing when it returned none', async () => {
    state.person = { nickname: 'pepe_88', alsoOn: [{ app: 'CRUISING', nickname: 'pepe_88' }] };
    const withRow = await render('pepe_88');
    expect(withRow).toContain('data-page="swipe"');
    expect(withRow).toContain('data-mine="false"');
    expect(withRow).toContain(
      'data-also="[{&quot;app&quot;:&quot;CRUISING&quot;,&quot;nickname&quot;:&quot;pepe_88&quot;}]"',
    );
    state.person = { nickname: 'pepe_88' };
    expect(await render('pepe_88')).not.toContain('data-also=');
    state.person = { nickname: 'pepe_88', mine: true, alsoOn: [] };
    expect(await render('pepe_88')).toContain('data-mine="true"');
  });

  it('looks the name up in lower case, with the viewer’s setting and loves', async () => {
    const html = await render('Pepe_88');
    expect(state.calls).toContain('person pepe_88');
    expect(html).toContain('pepe_88 blur=true loves=2');
  });
});

describe('metadata of the page', () => {
  const metadata = (nickname: string) =>
    generateMetadata({ params: Promise.resolve({ locale: 'en', nickname }) });

  it('keeps it out of search, with the short address as canonical and no lookup', async () => {
    const result = await metadata('Pepe_88');
    expect(result.robots).toEqual({ index: false, follow: false });
    expect(result.alternates).toEqual({ canonical: 'https://swipe.neoqlick.com/pepe_88' });
    expect(state.calls.some((call) => call.startsWith('person'))).toBe(false);
  });

  it('has no canonical for a name that equals a page of the host', async () => {
    expect((await metadata('deck')).alternates).toBeUndefined();
  });
});
