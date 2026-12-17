import { SCHEDULE } from '../config.ts';

export type Origin = { kind: 'live' } | { kind: 'scheduled'; ranAt: number };

const HOUR_MS = 3_600_000;

function formatWhen(ms: number, now: number): string {
  const date = new Date(ms);
  const sameDay = date.toDateString() === new Date(now).toDateString();
  const time = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return sameDay ? time : `${date.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${time}`;
}

/** When the volume was measured, for the page header. */
export function describeOrigin(origin: Origin, refreshedAt: number, now: number): string {
  return origin.kind === 'scheduled'
    ? `Cached results of the scheduled Searches from ${formatWhen(origin.ranAt, now)}`
    : `Results of the Searches run at ${formatWhen(refreshedAt, now)}`;
}

/** A view whose volume is older than this may miss recent changes, so the Overview says so. */
export function isOutdated(origin: Origin, refreshedAt: number, now: number): boolean {
  const measuredAt = origin.kind === 'scheduled' ? origin.ranAt : refreshedAt;
  return now - measuredAt > SCHEDULE.staleAfterHours * HOUR_MS;
}
