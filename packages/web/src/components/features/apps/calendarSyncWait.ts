export interface CalendarSyncWait {
  reason: 'quota' | 'retry' | 'recent';
  until: number;
  seconds: number;
}

export function readCalendarSyncWait(data: Record<string, unknown>, now = Date.now()): CalendarSyncWait | null {
  const { throttleReason: reason, retryAfterSeconds: seconds } = data;
  if (reason !== 'quota' && reason !== 'retry' && reason !== 'recent') return null;
  if (typeof seconds !== 'number' || !Number.isSafeInteger(seconds) || seconds <= 0) return null;
  return { reason, seconds, until: now + seconds * 1000 };
}

// Background tabs can pause timers. Recompute from the deadline on each tick.
export function refreshCalendarSyncWait(wait: CalendarSyncWait, now = Date.now()): CalendarSyncWait | null {
  const seconds = Math.ceil((wait.until - now) / 1000);
  return seconds > 0 ? { ...wait, seconds } : null;
}
