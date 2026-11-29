import type { ScopeKind } from './scope-kind.js';

/** Stable identity of the map discovery singleton. */
export const MAP_SCHEDULE_ID = 'map:map-discovery';
export const MAP_SCHEDULE_KEY = 'map-discovery';

/**
 * The schedule row identity is derived from the subject, never stored separately on the
 * subject. This is the single definition used by every writer and reader.
 */
export function scheduleIdForScope(scopeId: string, kind: ScopeKind): string {
  return kind === 'map' ? MAP_SCHEDULE_ID : `${kind}:${scopeId}`;
}

/** Recovers the subject identifier from a schedule id; the map keeps its singleton key. */
export function scopeIdFromScheduleId(scheduleId: string): string {
  if (scheduleId === MAP_SCHEDULE_ID) return MAP_SCHEDULE_KEY;
  const separator = scheduleId.indexOf(':');
  return separator === -1 ? scheduleId : scheduleId.slice(separator + 1);
}
