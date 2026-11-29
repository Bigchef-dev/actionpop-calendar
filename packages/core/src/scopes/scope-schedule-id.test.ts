import { describe, expect, it } from 'vitest';

import {
  MAP_SCHEDULE_ID,
  MAP_SCHEDULE_KEY,
  scheduleIdForScope,
  scopeIdFromScheduleId,
} from './scope-schedule-id.js';

describe('scope schedule identity', () => {
  it('derives one stable id per subject kind', () => {
    expect(scheduleIdForScope('group-1', 'group')).toBe('group:group-1');
    expect(scheduleIdForScope('event-1', 'event')).toBe('event:event-1');
    expect(scheduleIdForScope('map-discovery', 'map')).toBe(MAP_SCHEDULE_ID);
  });

  it('round-trips every kind back to its subject identifier', () => {
    for (const kind of ['group', 'event', 'map'] as const) {
      const scopeId = kind === 'map' ? MAP_SCHEDULE_KEY : `${kind}-42`;
      expect(scopeIdFromScheduleId(scheduleIdForScope(scopeId, kind))).toBe(scopeId);
    }
  });
});
