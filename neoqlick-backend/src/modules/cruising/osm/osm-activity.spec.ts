import { describe, expect, it } from 'vitest';
import { ACTIVITY_ACTIONS } from '../../activity/activity.schemas.js';
import { isRunLeftover } from './osm-import.service.js';

describe('the OpenStreetMap import audit actions', () => {
  it.each([
    'cruising.osm_run_started',
    'cruising.osm_run_finished',
    'cruising.osm_venue_resolved',
    'cruising.osm_change_applied',
    'cruising.osm_change_kept',
    'cruising.osm_bulk',
  ])('%s is a known action', (action) => {
    expect(ACTIVITY_ACTIONS as readonly string[]).toContain(action);
  });
});

describe('the work folder sweep', () => {
  it('removes only run folders and extract files', () => {
    expect(isRunLeftover('3f2b8c1e-0d4a-4c5e-9b7a-1a2b3c4d5e6f')).toBe(true);
    expect(isRunLeftover('3F2B8C1E-0D4A-4C5E-9B7A-1A2B3C4D5E6F')).toBe(true);
    expect(isRunLeftover('extract-0.osm.pbf')).toBe(true);
    expect(isRunLeftover('extract-1.osm.filtered.pbf')).toBe(true);
    for (const name of [
      'notes.txt',
      'other-folder',
      'lost+found',
      '.hidden',
      'my-extract-0',
      '3f2b8c1e',
    ]) {
      expect(isRunLeftover(name)).toBe(false);
    }
  });
});
