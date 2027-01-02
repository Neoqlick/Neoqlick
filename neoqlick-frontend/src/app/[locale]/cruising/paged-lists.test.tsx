import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const community = vi.hoisted(() => ({
  listCruisingTripsPage: vi.fn(),
  listCruisingMeetupsPage: vi.fn(),
  listCruisingAttendeesPage: vi.fn(),
  listCruisingVisitorsPage: vi.fn(),
}));
vi.mock('next-intl/server', () => ({
  getTranslations: async () =>
    Object.assign(
      (key: string, values?: Record<string, unknown>) =>
        `${key}${values ? JSON.stringify(values) : ''}`,
      {},
    ),
}));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('not found');
  },
}));
vi.mock('@/lib/auth/session', () => ({ requireUser: vi.fn() }));
vi.mock('@/lib/api/cruising', () => ({ getCruisingStatus: async () => ({}) }));
vi.mock('@/lib/api/cruising-community', () => community);
vi.mock('./Gate', () => ({ CruisingGate: async () => null }));
vi.mock('./community-actions', () => ({
  deleteTripAction: vi.fn(),
  createTripAction: vi.fn(),
}));
vi.mock('./actions', () => ({ startConversationAction: vi.fn() }));
vi.mock('@/components/app/ActionForm', () => ({
  ActionForm: ({ children }: { children: React.ReactNode }) => <form>{children}</form>,
  FormCheckbox: () => null,
  FormInput: () => null,
}));
vi.mock('@/components/cruising/MeetupCard', () => ({
  MeetupCard: ({ meetup }: { meetup: { id: string } }) => <article>meetup {meetup.id}</article>,
}));
vi.mock('@/components/cruising/MemberName', () => ({
  MemberName: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock('@/components/cruising/MemberLink', () => ({
  MemberLink: ({ nickname }: { nickname: string }) => <b>{nickname}</b>,
}));
vi.mock('@/components/cruising/PagedLinks', () => ({
  PagedLinks: ({ nextHref, firstHref }: { nextHref: string | null; firstHref: string | null }) => (
    <p>
      {nextHref ? <a href={nextHref}>Cruising.paging.more</a> : null}
      {firstHref ? <a href={firstHref}>Cruising.paging.first</a> : null}
    </p>
  ),
}));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

import { CityCommunity } from '@/components/cruising/CityCommunity';
import CruisingMeetupsPage from './meetups/page';
import CruisingMeetupPeoplePage from './meetups/[id]/page';
import CruisingTripsPage from './trips/page';
import { ApiError } from '@/lib/api/errors';

const CURSOR = '2027-01-01T10:00:00.000Z_11111111-1111-4111-8111-111111111111';
const ID = '22222222-2222-4222-8222-222222222222';
const params = Promise.resolve({ locale: 'en' });
const trip = (n: number) => ({
  id: `trip-${n}`,
  countryCode: 'ES',
  citySlug: 'madrid',
  city: 'Madrid',
  from: '2027-02-01',
  to: '2027-02-03',
  listed: true,
  spots: [],
  meetups: [],
});
const meetup = (n: number) => ({ id: `m-${n}` });
const html = (node: unknown) => renderToStaticMarkup(node as React.ReactElement);

beforeEach(() => {
  for (const fn of Object.values(community)) fn.mockReset();
});

describe('my trips past the first page', () => {
  it('shows every trip of a page, and a way on while there is a next page', async () => {
    community.listCruisingTripsPage.mockResolvedValue({
      items: Array.from({ length: 20 }, (_, i) => trip(i)),
      nextCursor: CURSOR,
    });
    const out = html(await CruisingTripsPage({ params, searchParams: Promise.resolve({}) }));
    expect(out.match(/<article/g)).toHaveLength(20);
    expect(out).toContain(`/cruising/trips?after=${encodeURIComponent(CURSOR)}`);
    expect(out).not.toContain('Cruising.paging.first');
    expect(community.listCruisingTripsPage).toHaveBeenCalledWith(undefined);
  });

  it('reads a later page, offers the way back, and starts over on an edited cursor', async () => {
    community.listCruisingTripsPage.mockResolvedValue({ items: [trip(21)], nextCursor: null });
    const out = html(
      await CruisingTripsPage({ params, searchParams: Promise.resolve({ after: CURSOR }) }),
    );
    expect(community.listCruisingTripsPage).toHaveBeenCalledWith(CURSOR);
    expect(out).toContain('Cruising.paging.first');
    expect(out).not.toContain('Cruising.paging.more');
    await CruisingTripsPage({ params, searchParams: Promise.resolve({ after: '<b>' }) });
    expect(community.listCruisingTripsPage).toHaveBeenLastCalledWith(undefined);
  });
});

describe('the meetups page past the first page', () => {
  it('shows 100 and links to the next page', async () => {
    community.listCruisingMeetupsPage.mockResolvedValue({
      items: Array.from({ length: 100 }, (_, i) => meetup(i)),
      nextCursor: CURSOR,
    });
    const out = html(await CruisingMeetupsPage({ params, searchParams: Promise.resolve({}) }));
    expect(out.match(/<article/g)).toHaveLength(100);
    expect(out).toContain(`/cruising/meetups?after=${encodeURIComponent(CURSOR)}`);
    expect(community.listCruisingMeetupsPage).toHaveBeenCalledWith({}, undefined);
  });
});

describe('everyone going to a meetup', () => {
  it('lists a page of names with a way on, and 404s for a meetup that is gone', async () => {
    community.listCruisingAttendeesPage.mockResolvedValue({
      items: [{ nickname: 'ana', verified: false }],
      nextCursor: CURSOR,
    });
    const out = html(
      await CruisingMeetupPeoplePage({
        params: Promise.resolve({ locale: 'en', id: ID }),
        searchParams: Promise.resolve({}),
      }),
    );
    expect(out).toContain('ana');
    expect(out).toContain(`/cruising/meetups/${ID}?after=${encodeURIComponent(CURSOR)}`);
    community.listCruisingAttendeesPage.mockRejectedValue(new ApiError(404, {}));
    await expect(
      CruisingMeetupPeoplePage({
        params: Promise.resolve({ locale: 'en', id: ID }),
        searchParams: Promise.resolve({}),
      }),
    ).rejects.toThrow('not found');
    await expect(
      CruisingMeetupPeoplePage({
        params: Promise.resolve({ locale: 'en', id: 'nope' }),
        searchParams: Promise.resolve({}),
      }),
    ).rejects.toThrow('not found');
  });
});

describe('a city with many visitors and meetups', () => {
  const status = { allowed: true, profile: { nickname: 'me' } } as never;
  const visitor = (n: number) => ({
    nickname: `person${n}`,
    verified: false,
    from: '2027-02-01',
    to: '2027-02-03',
  });

  it('keys one row per person, and links each list to its next page keeping the other', async () => {
    community.listCruisingMeetupsPage.mockResolvedValue({
      items: [meetup(1)],
      nextCursor: 'mcur',
    });
    community.listCruisingVisitorsPage.mockResolvedValue({
      items: Array.from({ length: 100 }, (_, i) => visitor(i)),
      nextCursor: 'vcur',
    });
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const out = html(
      await CityCommunity({
        locale: 'en',
        countryCode: 'ES',
        citySlug: 'madrid',
        city: 'Madrid',
        status,
        type: 'PARK',
        meetupsAfter: 'mprev',
      }),
    );
    expect(out.match(/<b>person\d+/g)).toHaveLength(100);
    // One row per person: no two share a React key.
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
    expect(community.listCruisingMeetupsPage).toHaveBeenCalledWith(
      { countryCode: 'ES', citySlug: 'madrid' },
      'mprev',
    );
    // Next visitors: keeps the meetups page and the type; back to the first meetups drops it.
    expect(out).toContain('type=PARK&amp;meetups=mprev&amp;visitors=vcur#city-visitors-title');
    expect(out).toContain('type=PARK&amp;meetups=mcur#city-meetups-title');
    expect(out).toContain('?type=PARK#city-meetups-title');
  });
});
