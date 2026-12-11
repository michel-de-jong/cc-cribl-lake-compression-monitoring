import { DAY_MS } from './dates.ts';

const HOUR_MS = 3_600_000;

/** Answers whether the Dataset has any event older than `hoursAgo` hours (within its retention). */
export type AgeProbe = (hoursAgo: number) => Promise<boolean>;

/**
 * Finds when a Dataset's oldest retained data starts, to the hour, by binary search over "is there data older than N hours?".
 * Returns undefined when the Dataset has no data at all. A Dataset with data older than its retention minus one day holds
 * its full retention, which takes one probe.
 */
export async function findOldestDataMs(probe: AgeProbe, retentionDays: number, now: number): Promise<number | undefined> {
  const retentionHours = retentionDays * 24;
  const fullFrom = Math.max(0, retentionHours - 24);
  if (await probe(fullFrom)) return now - retentionDays * DAY_MS;
  if (fullFrom === 0 || !(await probe(0))) return undefined;
  let older = 0;
  let notOlder = fullFrom;
  while (notOlder - older > 1) {
    const mid = Math.floor((older + notOlder) / 2);
    if (await probe(mid)) older = mid;
    else notOlder = mid;
  }
  return now - (older + 1) * HOUR_MS;
}

export type CachedAge = {
  version: 1;
  retentionDays: number;
  oldestMs: number;
  checkedAt: number;
};

/** A saved age stays valid while the retention is unchanged: data only gets older until the retention caps it. */
export function isUsableAge(value: unknown, retentionDays: number): value is CachedAge {
  if (typeof value !== 'object' || value === null) return false;
  const age = value as Partial<CachedAge>;
  return age.version === 1 && age.retentionDays === retentionDays && typeof age.oldestMs === 'number' && Number.isFinite(age.oldestMs);
}

/** Days of data the Dataset holds at `storedEndMs`, capped at the retention. */
export function heldDays(oldestMs: number, storedEndMs: number, retentionDays: number): number {
  return Math.min(retentionDays, Math.max(0, (storedEndMs - oldestMs) / DAY_MS));
}
