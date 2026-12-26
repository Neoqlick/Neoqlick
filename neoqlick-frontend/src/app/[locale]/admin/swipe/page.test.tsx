import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  photos: vi.fn(async (_status: string): Promise<unknown[]> => []),
  reports: [] as unknown[],
  archive: undefined as unknown,
  held: undefined as number | undefined,
}));

vi.mock('next-intl', () => ({
  useTranslations: (namespace: string) => (key: string) => `${namespace}.${key}`,
  useLocale: () => 'en',
}));
vi.mock('@/i18n/locale', () => ({ resolveLocale: (locale: string) => locale }));
vi.mock('next-intl/server', () => ({
  getTranslations:
    async ({ namespace }: { namespace: string }) =>
    (key: string, values?: { host?: string }) =>
      `${namespace}.${key}${values?.host ? `<${values.host}>` : ''}`,
}));
vi.mock('@/lib/api/swipe', async (original) => ({
  ...(await original<object>()),
  getAdminSwipeOverview: async () => ({
    archive: api.archive,
    members: 1,
    uploaders: 1,
    pendingVerifications: 2,
    livePhotos: 3,
    openReports: 4,
    openTakedowns: 5,
    matches: 6,
    suspended: 0,
    heldRecordings: api.held,
  }),
  listAdminSwipePhotos: api.photos,
  listAdminSwipeReports: async () => api.reports,
  listAdminSwipeTakedowns: async () => [],
  listAdminSwipeSuspensions: async () => [],
}));
vi.mock('./actions', () => ({
  highlightModAction: Object.assign(vi.fn(), { bind: () => vi.fn() }),
  liftAction: vi.fn(),
  photoAction: Object.assign(vi.fn(), { bind: () => vi.fn() }),
  reportAction: vi.fn(),
  reportExtraAction: vi.fn(),
  takedownAction: vi.fn(),
  takedownOpenCaseAction: vi.fn(),
}));
vi.mock('@/lib/api/swipe-social', () => ({
  getAdminSocialHealth: async () => null,
}));
vi.mock('@/components/adult/AdultVerificationQueue', () => ({
  AdultVerificationQueue: () => <div data-queue="verifications" />,
}));
vi.mock('@/components/adult/ReviewSuspensions', () => ({ ReviewSuspensions: () => null }));
vi.mock('@/components/adult/AlsoReported', () => ({ AlsoReported: () => null }));
vi.mock('@/components/app/PageHeader', () => ({ PageHeader: () => null }));
vi.mock('@/components/app/ActionForm', () => ({
  ActionForm: ({ children }: { children: React.ReactNode }) => <form>{children}</form>,
  FormCheckbox: () => null,
  FormInput: () => null,
  FormSelect: () => null,
  FormTextarea: () => null,
}));
vi.mock('@/components/ui/SubmitButton', () => ({
  SubmitButton: ({
    value,
    confirm,
    children,
  }: {
    value?: string;
    confirm?: string;
    children: React.ReactNode;
  }) => (
    <button value={value} data-confirm={confirm}>
      {children}
    </button>
  ),
}));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

vi.mock('./recordings-tab', () => ({
  AdminRecordingsTab: () => <div data-tab="recordings" />,
}));

import AdminSwipePage from './page';

const render = async (tab?: string) =>
  renderToStaticMarkup(
    await AdminSwipePage({
      params: Promise.resolve({ locale: 'en' }),
      searchParams: Promise.resolve({ tab }),
    } as never),
  );

const photo = (status: string, extra: object = {}) => ({
  id: 'p1',
  ref: 'REF1',
  status,
  rejectReason: 'Breaks the rules',
  width: 1,
  height: 1,
  inAlbum: false,
  createdAt: '2026-12-01T00:00:00Z',
  reviewedAt: '2026-12-01T10:00:00Z',
  reviewedBy: null,
  owner: { id: 'u1', name: 'Ana', email: 'ana@example.com', nickname: 'ana', reports: 0 },
  ...extra,
});

beforeEach(() => {
  api.photos.mockClear();
  api.reports = [];
  api.archive = undefined;
});

const GIB = 1024 ** 3;

describe('the overview shows the archive banner', () => {
  it('has none from an old API', async () => {
    expect(await render()).not.toContain('data-level');
  });
  it.each([
    [3 * GIB, false, 'normal'],
    [14 * GIB, false, 'near'],
    [15 * GIB, true, 'paused'],
  ])('%d bytes, paused %s: %s', async (usedBytes, paused, level) => {
    api.archive = { usedBytes, maxBytes: 15 * GIB, paused };
    expect(await render()).toContain(`data-level="${level}"`);
  });
});

describe('the report queue marks a reported Flash in a Destacado', () => {
  const report = (flashExtra: object) => ({
    id: 'r1',
    reason: 'MINOR',
    createdAt: '2026-12-01T00:00:00Z',
    status: 'OPEN',
    photo: null,
    flash: { id: 'f1', ref: 'FL1', status: 'HIDDEN', hasFile: false, ...flashExtra },
    transcript: [],
    reporter: null,
    reported: {
      id: 'u1',
      name: 'Ana',
      email: 'a@example.com',
      nickname: 'ana',
      suspended: false,
      reports: 1,
    },
  });
  it('shows the mark, the names and Unhide for a hidden one', async () => {
    api.reports = [
      report({ archived: true, highlights: [{ id: 'h1', title: 'Summer', hiddenByTeam: true }] }),
    ];
    const out = await render('reports');
    expect(out).toContain('data-testid="highlight-marks"');
    expect(out).toContain('Summer');
    expect(out).toContain('value="unhide"');
  });
  it('shows no mark when the Flash is in none', async () => {
    api.reports = [report({ highlights: [] })];
    expect(await render('reports')).not.toContain('highlight-marks');
  });
});

describe('the Swipe panel: photos are not approved before they are published', () => {
  it('has no queue of photos and no counter of them; the queue tab is the verifications', async () => {
    const out = await render();
    expect(api.photos).not.toHaveBeenCalled();
    expect(out).toContain('data-queue="verifications"');
    expect(out).not.toContain('pendingPhotos');
    expect(out).toContain('AdminSwipe.stats.pendingVerifications');
    expect(out).toContain('AdminSwipe.tabs.queue');
  });

  it('counts the recordings the team holds, only for an API that says so, and has their tab', async () => {
    api.held = undefined;
    expect(await render()).not.toContain('AdminSwipe.stats.heldRecordings');
    api.held = 0;
    expect(await render()).toContain('AdminSwipe.stats.heldRecordings');
    api.held = 3;
    const html = await render();
    expect(html).toMatch(
      />3<[^]*?AdminSwipe\.stats\.heldRecordings|AdminSwipe\.stats\.heldRecordings[^]*?>3</,
    );
    expect(html).toContain('href="/admin/swipe?tab=recordings"');
    expect(html).not.toContain('data-tab="recordings"');
    expect(await render('recordings')).toContain('data-tab="recordings"');
    api.held = undefined;
  });

  it('has the tabs live, hidden and rejected', async () => {
    const out = await render();
    for (const tab of ['live', 'history', 'rejected']) {
      expect(out).toContain(`/admin/swipe?tab=${tab}`);
    }
  });

  it.each([
    ['live', 'LIVE'],
    ['history', 'HIDDEN'],
    ['rejected', 'REJECTED'],
  ])('the %s tab lists the %s photos', async (tab, status) => {
    await render(tab);
    expect(api.photos).toHaveBeenCalledWith(status);
    expect(api.photos).toHaveBeenCalledTimes(1);
  });

  it('shows a rejected photo with no image: its file is gone', async () => {
    api.photos.mockResolvedValueOnce([photo('REJECTED')]);
    const out = await render('rejected');
    expect(out).toContain('REF1');
    expect(out).toContain('Breaks the rules');
    expect(out).not.toContain('<img');
    expect(out).not.toContain('value="approve"');
  });

  it('lets a live photo be hidden and a hidden one be published or removed', async () => {
    api.photos.mockResolvedValueOnce([photo('LIVE')]);
    let out = await render('live');
    expect(out).toContain('src="/en/admin/swipe/img/photo/p1"');
    expect(out).toContain('value="hide"');
    api.photos.mockResolvedValueOnce([photo('HIDDEN')]);
    out = await render('history');
    expect(out).toContain('value="approve"');
    expect(out).toContain('value="reject"');
  });
});

describe('the report of a chat', () => {
  it('says that a line shared a Live, instead of leaving it empty', async () => {
    const who = { name: 'Ana', email: 'a@example.com', nickname: 'ana' };
    const at = '2026-12-01T00:00:00Z';
    api.reports = [
      {
        id: 'r3',
        about: 'CHAT',
        reason: 'HARASSMENT',
        details: null,
        createdAt: at,
        status: 'OPEN',
        photo: null,
        flash: null,
        transcript: [
          { from: 'reporter', text: 'hello there', at },
          { from: 'reported', text: '', at, liveShare: true },
        ],
        reporter: { ...who, id: 'u2', decided: 0, dismissed: 0 },
        reported: { ...who, id: 'u1', suspended: false, reports: 1 },
      },
    ];
    const out = await render('reports');
    expect(out).toContain('hello there');
    expect(out).toMatch(/AdminSwipe\.reported:<\/strong> <em>Swipe\.matches\.sharedLive<\/em>/);
    expect(out.match(/sharedLive/g)).toHaveLength(1);
  });
});

describe('the report of a Live', () => {
  const who = { name: 'Ana', email: 'a@example.com', nickname: 'ana' };
  const at = '2026-12-01T00:00:00Z';
  const live = (commentId: string | null) => ({
    id: 'r4',
    about: 'LIVE',
    reason: 'HARASSMENT',
    details: null,
    createdAt: at,
    status: 'OPEN',
    photo: null,
    flash: null,
    transcript: [],
    liveSnapshot: {
      streamId: 's1',
      title: 'Night',
      audience: 'ALL',
      hostNickname: 'host',
      startedAt: at,
      commentId,
      transcript: [
        { id: 'c1', from: 'ana', text: 'first line', at },
        { id: 'c2', from: 'leo', text: 'what do you do', at, question: true },
      ],
    },
    reporter: { ...who, id: 'u2', decided: 0, dismissed: 0 },
    reported: { ...who, id: 'u1', suspended: false, reports: 1 },
  });

  it('says it is about a comment and marks that line, and says a question was one', async () => {
    api.reports = [live('c2')];
    const out = await render('reports');
    // It says whose Live it was.
    expect(out).toContain('AdminSwipe.snapshotLiveComment&lt;host&gt;');
    expect(out.match(/aria-current="true"/g)).toHaveLength(1);
    expect(out).toMatch(/aria-current="true"[^>]*><strong>leo:<\/strong>/);
    expect(out.match(/AdminSwipe\.snapshotQuestion/g)).toHaveLength(1);
  });

  it('says nothing of a comment for a report of the Live itself', async () => {
    api.reports = [live(null)];
    const out = await render('reports');
    expect(out).not.toContain('snapshotLiveComment');
    expect(out).not.toContain('aria-current');
  });
});

describe('the report queue shows the text of a reported answer as it was reported', () => {
  const answerReport = (extra: object) => ({
    id: 'r2',
    about: 'OTHER',
    reason: 'HARASSMENT',
    details: 'Question: Ask me anything\nAnswer: rude words',
    createdAt: '2026-12-01T00:00:00Z',
    status: 'OPEN',
    photo: null,
    flash: null,
    transcript: [],
    reporter: {
      id: 'u2',
      name: 'Ben',
      email: 'b@example.com',
      nickname: 'ben',
      decided: 0,
      dismissed: 0,
    },
    reported: {
      id: 'u1',
      name: 'Ana',
      email: 'a@example.com',
      nickname: 'ana',
      suspended: false,
      reports: 1,
    },
    ...extra,
  });

  it('shows the question and the answer, line by line, beside the person reported', async () => {
    api.reports = [answerReport({})];
    const out = await render('reports');
    expect(out).toContain('Question: Ask me anything\nAnswer: rude words');
    // In the box that keeps the line break.
    expect(out).toMatch(/class="[^"]*prewrap[^"]*">Question: Ask me anything\nAnswer: rude words</);
    expect(out).toContain('ana');
    expect(out).not.toContain('AdminSwipe.flashes.openFile');
  });

  it('shows the fixed line of an answer withdrawn before the report', async () => {
    api.reports = [
      answerReport({
        details: 'Question: Ask me anything\nAnswer: answer withdrawn by the person',
      }),
    ];
    expect(await render('reports')).toContain('Answer: answer withdrawn by the person');
  });

  it('still shows it when the Flash and the reporter are gone', async () => {
    api.reports = [answerReport({ flash: null, reporter: null })];
    const out = await render('reports');
    expect(out).toContain('Answer: rude words');
    expect(out).toContain('AdminSwipe.reporterDeleted');
  });
});
