import { describe, expect, it } from 'vitest';
import { ACTIVITY_ACTIONS } from '../../activity/activity.schemas.js';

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
