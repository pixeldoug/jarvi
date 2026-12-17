/**
 * We write UTC ISO strings. SQLite returns the string, but pg reads the
 * zone-less TIMESTAMP as local time. Preserve its clock fields as UTC, just
 * like chatHistoryService, so replays and the legacy task cutoff agree.
 */
export function onboardingCompletedAtIso(value: string | Date): string {
  if (typeof value === 'string') return value;
  return new Date(Date.UTC(
    value.getFullYear(), value.getMonth(), value.getDate(),
    value.getHours(), value.getMinutes(), value.getSeconds(), value.getMilliseconds(),
  )).toISOString();
}
