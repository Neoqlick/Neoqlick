import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next-intl/server', () => ({
  getTranslations: async () => (key: string) => key,
}));
vi.mock('@/app/[locale]/cruising/community-actions', () => ({
  attendanceAction: vi.fn(),
  cancelMeetupAction: vi.fn(),
}));
vi.mock('@/components/app/ActionForm', () => ({
  ActionForm: ({ children }: { children: React.ReactNode }) => <form>{children}</form>,
  FormCheckbox: () => null,
}));
vi.mock('./LocalTime', () => ({ LocalTime: () => <time /> }));
vi.mock('./ReportDetails', () => ({ ReportDetails: () => null }));
vi.mock('./MemberName', () => ({
  MemberName: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock('@/components/cruising/MemberLink', () => ({
  MemberLink: ({ nickname }: { nickname: string }) => <b>{nickname}</b>,
}));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

import type { CruisingMeetup } from '@/lib/api/cruising-community';
import { MeetupCard } from './MeetupCard';

const ID = '22222222-2222-4222-8222-222222222222';
const meetup = (named: number, going: number, moreAttendees: boolean): CruisingMeetup => ({
  id: ID,
  spot: {
    id: 's',
    slug: 'park',
    name: 'Park',
    city: 'Madrid',
    citySlug: 'madrid',
    countryCode: 'ES',
  },
  startsAt: '2027-02-01T10:00:00.000Z',
  endsAt: '2027-02-01T12:00:00.000Z',
  title: 'Evening',
  description: '',
  capacity: null,
  going,
  full: false,
  mine: false,
  attending: null,
  host: { nickname: 'host', verified: false },
  attendees: Array.from({ length: named }, (_, i) => ({ nickname: `p${i}`, verified: false })),
  moreAttendees,
});
const render = async (value: CruisingMeetup) =>
  renderToStaticMarkup(await MeetupCard({ locale: 'en', meetup: value, canAct: false }));

describe('a meetup that holds more people than its card names', () => {
  it('points to everyone going when the API says there are more, however many it names', async () => {
    const out = await render(meetup(199, 5000, true));
    expect(out).toContain(`href="/cruising/meetups/${ID}"`);
    expect(out).toContain('seeAll');
    // Nothing more in the card itself: the long list is one step away.
    expect(out.match(/<b>p\d+/g)).toHaveLength(199);
  });

  it('says nothing more when the card names them all', async () => {
    const out = await render(meetup(199, 199, false));
    expect(out).not.toContain('seeAll');
  });
});
