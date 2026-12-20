import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/errors';
import {
  bulkAction,
  changeAction,
  editSpotAction,
  resolveAction,
  spotDecisionAction,
  startRunAction,
} from './actions';

const api = vi.hoisted(() => ({
  startOsmRun: vi.fn(),
  resolveOsmVenue: vi.fn(),
  applyOsmVenue: vi.fn(),
  keepOsmVenue: vi.fn(),
  bulkOsmVenues: vi.fn(),
  editOsmSpot: vi.fn(),
  approveCruisingSpot: vi.fn(),
  rejectCruisingSpot: vi.fn(),
}));
vi.mock('@/lib/api/cruising-osm', () => ({
  startOsmRun: api.startOsmRun,
  resolveOsmVenue: api.resolveOsmVenue,
  applyOsmVenue: api.applyOsmVenue,
  keepOsmVenue: api.keepOsmVenue,
  bulkOsmVenues: api.bulkOsmVenues,
  editOsmSpot: api.editOsmSpot,
}));
vi.mock('@/lib/api/cruising', () => ({
  approveCruisingSpot: api.approveCruisingSpot,
  rejectCruisingSpot: api.rejectCruisingSpot,
}));
const cache = vi.hoisted(() => ({ revalidatePath: vi.fn() }));
vi.mock('next/cache', () => ({ revalidatePath: cache.revalidatePath }));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT ${url}`);
  },
}));
vi.mock('next-intl/server', () => ({
  getTranslations: async ({ namespace }: { namespace: string }) => {
    return (key: string, values?: Record<string, unknown>) =>
      `${namespace}.${key}${values ? JSON.stringify(values) : ''}`;
  },
}));

const idle = { status: 'idle' } as const;
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function form(fields: [string, string][]): FormData {
  const data = new FormData();
  for (const [key, value] of fields) data.append(key, value);
  return data;
}

beforeEach(() => {
  for (const mock of Object.values(api)) mock.mockReset().mockResolvedValue({});
  cache.revalidatePath.mockReset();
});

describe('starting a run', () => {
  it('queues the country with the ticked options and shows the page again', async () => {
    const state = await startRunAction(
      'en',
      idle,
      form([
        ['countryCode', 'ES'],
        ['dryRun', 'on'],
      ]),
    );
    expect(state.status).toBe('success');
    expect(api.startOsmRun).toHaveBeenCalledWith({
      countryCode: 'ES',
      dryRun: true,
      force: false,
      acceptShrink: false,
    });
    expect(cache.revalidatePath).toHaveBeenCalledWith('/en/admin/cruising/osm', 'layout');
  });

  it('refuses a country with no extract before asking the API', async () => {
    const state = await startRunAction('en', idle, form([['countryCode', 'FR']]));
    expect(state.status).toBe('error');
    expect(api.startOsmRun).not.toHaveBeenCalled();
  });

  it('refuses a dry run that accepts a smaller file, in plain words', async () => {
    const state = await startRunAction(
      'en',
      idle,
      form([
        ['countryCode', 'ES'],
        ['dryRun', 'on'],
        ['acceptShrink', 'on'],
      ]),
    );
    expect(state.message).toBe('AdminCruisingOsm.errors.dryRunShrink');
    expect(api.startOsmRun).not.toHaveBeenCalled();
  });

  it.each([
    ['OSM_RUN_BUSY', 'runBusy'],
    ['OSM_RUN_TOO_SOON', 'runTooSoon'],
  ])('says a %s refusal in plain words', async (code, key) => {
    api.startOsmRun.mockRejectedValue(new ApiError(409, { title: 'Conflict', code }));
    const state = await startRunAction('en', idle, form([['countryCode', 'ES']]));
    expect(state).toEqual({ status: 'error', message: `AdminCruisingOsm.errors.${key}` });
    expect(cache.revalidatePath).not.toHaveBeenCalled();
  });

  it('says a missing osmium and an unknown country in plain words', async () => {
    api.startOsmRun.mockRejectedValueOnce(
      new ApiError(503, { title: 'x', detail: 'The osmium tool is not installed' }),
    );
    expect((await startRunAction('en', idle, form([['countryCode', 'ES']]))).message).toBe(
      'AdminCruisingOsm.errors.osmiumMissing',
    );
    api.startOsmRun.mockRejectedValueOnce(
      new ApiError(400, { title: 'x', detail: 'No extract is configured for ES' }),
    );
    expect((await startRunAction('en', idle, form([['countryCode', 'ES']]))).message).toBe(
      'AdminCruisingOsm.errors.noExtract',
    );
  });

  it('sends a session that ended to the sign-in page', async () => {
    api.startOsmRun.mockRejectedValue(new ApiError(401, { title: 'Unauthorized' }));
    await expect(startRunAction('en', idle, form([['countryCode', 'ES']]))).rejects.toThrow(
      'REDIRECT /en/login',
    );
  });
});

describe('resolving a possible duplicate', () => {
  it.each(['merge', 'skip', 'create'])('sends %s for that venue', async (decision) => {
    const state = await resolveAction('en', uuid(1), idle, form([['decision', decision]]));
    expect(state.status).toBe('success');
    expect(api.resolveOsmVenue).toHaveBeenCalledWith(uuid(1), decision);
  });

  it('does nothing for a decision its buttons do not have, or an id that is not one', async () => {
    expect((await resolveAction('en', uuid(1), idle, form([['decision', 'delete']]))).status).toBe(
      'error',
    );
    expect((await resolveAction('en', 'x', idle, form([['decision', 'merge']]))).status).toBe(
      'error',
    );
    expect(api.resolveOsmVenue).not.toHaveBeenCalled();
  });

  it('tells a venue that is no longer a duplicate', async () => {
    api.resolveOsmVenue.mockRejectedValue(
      new ApiError(409, { title: 'Conflict', code: 'OSM_NOT_DUPLICATE' }),
    );
    expect((await resolveAction('en', uuid(1), idle, form([['decision', 'merge']]))).message).toBe(
      'AdminCruisingOsm.errors.notDuplicate',
    );
  });
});

describe('a flagged change', () => {
  it('takes only the ticked fields, in the API’s order and each once', async () => {
    await changeAction(
      'en',
      uuid(1),
      idle,
      form([
        ['decision', 'apply'],
        ['fields', 'website'],
        ['fields', 'name'],
        ['fields', 'name'],
        ['fields', 'evil'],
      ]),
    );
    expect(api.applyOsmVenue).toHaveBeenCalledWith(uuid(1), ['name', 'website']);
  });

  it('asks for a field before it applies anything', async () => {
    const state = await changeAction('en', uuid(1), idle, form([['decision', 'apply']]));
    expect(state.message).toBe('AdminCruisingOsm.errors.pickFields');
    expect(api.applyOsmVenue).not.toHaveBeenCalled();
  });

  it('keeps without fields', async () => {
    const state = await changeAction('en', uuid(1), idle, form([['decision', 'keep']]));
    expect(state.status).toBe('success');
    expect(api.keepOsmVenue).toHaveBeenCalledWith(uuid(1));
  });
});

describe('approving and rejecting one spot', () => {
  it('publishes through the existing approval and refreshes the public pages too', async () => {
    await spotDecisionAction('en', uuid(2), idle, form([['decision', 'approve']]));
    expect(api.approveCruisingSpot).toHaveBeenCalledWith(uuid(2));
    expect(cache.revalidatePath).toHaveBeenCalledWith('/fr/cruising', 'layout');
  });

  it('needs a reason of 5 characters to reject', async () => {
    const short = await spotDecisionAction(
      'en',
      uuid(2),
      idle,
      form([
        ['decision', 'reject'],
        ['reason', ' no '],
      ]),
    );
    expect(short.status).toBe('error');
    expect(api.rejectCruisingSpot).not.toHaveBeenCalled();
    await spotDecisionAction(
      'en',
      uuid(2),
      idle,
      form([
        ['decision', 'reject'],
        ['reason', ' next to a school '],
      ]),
    );
    expect(api.rejectCruisingSpot).toHaveBeenCalledWith(uuid(2), 'next to a school');
  });

  it('says the city is missing when the API refuses to publish', async () => {
    api.approveCruisingSpot.mockRejectedValue(
      new ApiError(409, { title: 'Conflict', detail: 'The city is still missing' }),
    );
    const state = await spotDecisionAction('en', uuid(2), idle, form([['decision', 'approve']]));
    expect(state.message).toBe('AdminCruisingOsm.errors.cityMissing');
  });
});

describe('editing an imported spot', () => {
  const shown = {
    name: 'Sauna Centro',
    type: 'SAUNA',
    lat: '40.41234',
    lng: '-3.70123',
    city: 'Madrid',
    description: '',
    openingHours: '',
    tags: 'INDOOR\nNIGHT',
  };
  const edit = (changes: Record<string, string>, tags?: string[], description = '') => {
    const was = { ...shown, description };
    const fields: [string, string][] = [
      ...Object.entries({ ...was, ...changes }).filter(([key]) => key !== 'tags'),
      ['shown', JSON.stringify(was)],
      ['tagsShown', '1'],
    ];
    const data = form(fields);
    for (const tag of tags ?? shown.tags.split('\n')) data.append('tags', tag);
    return editSpotAction('en', uuid(2), idle, data);
  };

  it('sends only the fields that changed from what the page showed', async () => {
    const state = await edit({ city: 'Getafe' });
    expect(state.status).toBe('success');
    expect(api.editOsmSpot).toHaveBeenCalledWith(uuid(2), { city: 'Getafe' });
  });

  it('does nothing and says so when nothing changed (tags in another order included)', async () => {
    const state = await edit({}, ['NIGHT', 'INDOOR']);
    expect(state).toEqual({ status: 'error', message: 'AdminCruisingOsm.nothingToSave' });
    expect(api.editOsmSpot).not.toHaveBeenCalled();
    expect(cache.revalidatePath).not.toHaveBeenCalled();
  });

  it('sends the tags when they changed, and leaves a short unchanged field out of the checks', async () => {
    await edit({ description: '' }, ['INDOOR']);
    expect(api.editOsmSpot).toHaveBeenCalledWith(uuid(2), { tags: ['INDOOR'] });
  });

  it('still refuses a changed field that is not valid', async () => {
    const state = await edit({ name: 'x' });
    expect(state.status).toBe('error');
    expect(state.fieldErrors?.name).toBeTruthy();
    expect(api.editOsmSpot).not.toHaveBeenCalled();
  });

  it.each([
    ['name', 'name'],
    ['city', 'city'],
    ['type', 'type'],
    ['lat', 'lat'],
    ['lng', 'lng'],
  ])('says %s is required when it is emptied, and sends nothing', async (field, errorField) => {
    const state = await edit({ [field]: '' });
    expect(state.status).toBe('error');
    expect(state.message).toBeUndefined();
    expect(state.fieldErrors?.[errorField]).toBe(
      `Cruising.spotForm.errors.${{ name: 'nameRequired', city: 'cityRequired', type: 'typeRequired', lat: 'latInvalid', lng: 'lngInvalid' }[field]}`,
    );
    expect(api.editOsmSpot).not.toHaveBeenCalled();
  });

  it('sends an emptied description as empty and says it saved', async () => {
    const state = await edit({ description: '' }, undefined, 'Some text here');
    expect(state.status).toBe('success');
    expect(api.editOsmSpot).toHaveBeenCalledWith(uuid(2), { description: '' });
  });

  it('shows the API refusal of an empty description, never "nothing to save"', async () => {
    api.editOsmSpot.mockRejectedValue(
      new ApiError(400, { title: 'Bad Request', detail: 'A description is required' }),
    );
    const state = await edit({ description: '' }, undefined, 'Some text here');
    expect(state).toEqual({
      status: 'error',
      message: 'AdminCruisingOsm.errors.descriptionNeeded',
    });
  });

  it('does not take CRLF line breaks or outer spaces for a change', async () => {
    const stored = { ...shown, description: ' One\nTwo ' };
    const data = form([
      ...Object.entries({ ...stored, description: 'One\r\nTwo' }).filter(([k]) => k !== 'tags'),
      ['shown', JSON.stringify(stored)],
      ['tagsShown', '1'],
    ]);
    for (const tag of ['NIGHT', 'INDOOR']) data.append('tags', tag);
    const state = await editSpotAction('en', uuid(2), idle, data);
    expect(state.message).toBe('AdminCruisingOsm.nothingToSave');
    expect(api.editOsmSpot).not.toHaveBeenCalled();
  });

  it('hides the website with `website: null` and nothing else', async () => {
    await editSpotAction('en', uuid(2), idle, form([['hideWebsite', '1']]));
    expect(api.editOsmSpot).toHaveBeenCalledWith(uuid(2), { website: null });
  });
});

describe('a bulk action', () => {
  const ids = (count: number): [string, string][] =>
    Array.from({ length: count }, (_, i) => ['ids', uuid(i + 1)]);

  it('sends the ticked rows and says how many were done', async () => {
    api.bulkOsmVenues.mockResolvedValue({ done: [uuid(1), uuid(2)], refused: [] });
    const state = await bulkAction('en', idle, form([['action', 'approve'], ...ids(2)]));
    expect(api.bulkOsmVenues).toHaveBeenCalledWith({ action: 'approve', ids: [uuid(1), uuid(2)] });
    expect(state).toEqual({
      status: 'success',
      message: 'AdminCruisingOsm.bulk.done{"count":2}',
    });
  });

  it('says what was refused and why, row by row counted by reason', async () => {
    api.bulkOsmVenues.mockResolvedValue({
      done: [uuid(1)],
      refused: [
        { id: uuid(2), reason: 'NEAR_SCHOOL' },
        { id: uuid(3), reason: 'NEAR_SCHOOL' },
        { id: uuid(4), reason: 'NEEDS_CITY' },
      ],
    });
    const state = await bulkAction('en', idle, form([['action', 'approve'], ...ids(4)]));
    expect(state.status).toBe('success');
    expect(state.message).toContain('"refused":3');
    expect(state.message).toContain('2 AdminCruisingOsm.bulk.refusal.NEAR_SCHOOL');
    expect(state.message).toContain('1 AdminCruisingOsm.bulk.refusal.NEEDS_CITY');
  });

  it('is an error when every row was refused', async () => {
    api.bulkOsmVenues.mockResolvedValue({
      done: [],
      refused: [{ id: uuid(1), reason: 'DUPLICATE' }],
    });
    expect((await bulkAction('en', idle, form([['action', 'approve'], ...ids(1)]))).status).toBe(
      'error',
    );
  });

  it('refuses 51 rows, no rows and a rejection with no reason before asking the API', async () => {
    expect((await bulkAction('en', idle, form([['action', 'approve'], ...ids(51)]))).message).toBe(
      'AdminCruisingOsm.bulk.errors.tooMany',
    );
    expect((await bulkAction('en', idle, form([['action', 'approve']]))).message).toBe(
      'AdminCruisingOsm.bulk.errors.none',
    );
    expect((await bulkAction('en', idle, form([['action', 'reject'], ...ids(1)]))).message).toBe(
      'AdminCruisingOsm.bulk.errors.reason',
    );
    expect(api.bulkOsmVenues).not.toHaveBeenCalled();
  });

  it('sends a rejection with its reason, and a keep without one', async () => {
    api.bulkOsmVenues.mockResolvedValue({ done: [uuid(1)], refused: [] });
    await bulkAction(
      'en',
      idle,
      form([['action', 'reject'], ['reason', 'not a venue'], ...ids(1)]),
    );
    expect(api.bulkOsmVenues).toHaveBeenLastCalledWith({
      action: 'reject',
      ids: [uuid(1)],
      reason: 'not a venue',
    });
    await bulkAction('en', idle, form([['action', 'keep'], ['reason', 'ignored'], ...ids(1)]));
    expect(api.bulkOsmVenues).toHaveBeenLastCalledWith({ action: 'keep', ids: [uuid(1)] });
  });
});
