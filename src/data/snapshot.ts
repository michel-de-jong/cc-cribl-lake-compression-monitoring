import { kvGet, kvPut } from '../api/kv.ts';
import type { MonitorData } from './monitor.ts';

const SNAPSHOT_KEY = 'overview/snapshot';
const SNAPSHOT_VERSION = 2;
/** The App KV store rejects values larger than about 100 KB. */
const MAX_SNAPSHOT_CHARS = 90_000;
const TRIMMED_DAILY_DAYS = 30;

type Snapshot = { version: typeof SNAPSHOT_VERSION; data: MonitorData };

function isSnapshot(value: unknown): value is Snapshot {
  return typeof value === 'object' && value !== null && (value as Snapshot).version === SNAPSHOT_VERSION && Array.isArray((value as Snapshot).data?.rows);
}

export async function readSnapshot(signal?: AbortSignal): Promise<MonitorData | undefined> {
  const value = await kvGet<unknown>(SNAPSHOT_KEY, signal);
  return isSnapshot(value) ? value.data : undefined;
}

const withDaily = (data: MonitorData, keep: (daily: [number, number][]) => [number, number][]): MonitorData => ({
  ...data,
  rows: data.rows.map((row) => ({ ...row, daily: keep(row.daily) })),
});

/** The full snapshot, else one with fewer days of daily volume, else none; undefined when even that is too large. */
export function fitSnapshot(data: MonitorData): string | undefined {
  const candidates = [data, withDaily(data, (daily) => daily.slice(-TRIMMED_DAILY_DAYS)), withDaily(data, () => [])];
  for (const candidate of candidates) {
    const text = JSON.stringify({ version: SNAPSHOT_VERSION, data: candidate } satisfies Snapshot);
    if (text.length <= MAX_SNAPSHOT_CHARS) return text;
  }
  return undefined;
}

/** Returns false when the Overview is too large to save. */
export async function saveSnapshot(data: MonitorData, signal?: AbortSignal): Promise<boolean> {
  const text = fitSnapshot(data);
  if (text === undefined) return false;
  await kvPut(SNAPSHOT_KEY, JSON.parse(text) as Snapshot, signal);
  return true;
}

/** When the snapshot's volume was measured, to compare with the latest scheduled run. */
export function volumeTime(data: MonitorData): number {
  return data.origin.kind === 'scheduled' ? data.origin.ranAt : data.refreshedAt;
}

/**
 * What to load when the App opens: the latest scheduled results when they are newer than the snapshot, Searches only when there
 * is neither, and nothing when the snapshot is current.
 */
export function initialLoad(snapshot: MonitorData | undefined, latestScheduledRunMs: number | undefined): 'scheduled' | 'live' | 'none' {
  if (latestScheduledRunMs !== undefined && (!snapshot || latestScheduledRunMs > volumeTime(snapshot))) return 'scheduled';
  return snapshot ? 'none' : 'live';
}
