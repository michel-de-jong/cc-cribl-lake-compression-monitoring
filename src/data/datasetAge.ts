import { errorMessage } from '../api/http.ts';
import { kvGet, kvPut } from '../api/kv.ts';
import { runSearch } from '../api/search.ts';
import { AGE_PROBE_CONCURRENCY } from '../config.ts';
import { findOldestDataMs, isUsableAge, type CachedAge } from '../domain/age.ts';

export type DatasetAgeRequest = { id: string; retentionDays: number };

export type DatasetAges = {
  /** Oldest retained data per Dataset ID; missing when it could not be determined. */
  oldestMs: Map<string, number>;
  problems: { scope: string; message: string }[];
};

const ageKey = (datasetId: string) => `dataset-age/${datasetId}`;

function probeFor(datasetId: string, retentionDays: number, signal?: AbortSignal) {
  return async (hoursAgo: number) => {
    const result = await runSearch(
      {
        query: `dataset=${JSON.stringify(datasetId)}\n| limit 1`,
        earliest: `-${retentionDays * 24 + 24}h`,
        latest: hoursAgo === 0 ? 'now' : `-${hoursAgo}h`,
      },
      signal,
    );
    return result.events.length > 0;
  };
}

async function ageOf(
  request: DatasetAgeRequest,
  now: number,
  probe: boolean,
  problems: DatasetAges['problems'],
  signal?: AbortSignal,
): Promise<number | undefined> {
  try {
    const cached = await kvGet<unknown>(ageKey(request.id), signal);
    if (isUsableAge(cached, request.retentionDays)) return cached.oldestMs;
  } catch (error) {
    problems.push({ scope: `Saved age of ${request.id}`, message: errorMessage(error) });
  }
  if (!probe) return undefined;

  let oldestMs: number | undefined;
  try {
    oldestMs = await findOldestDataMs(probeFor(request.id, request.retentionDays, signal), request.retentionDays, now);
  } catch (error) {
    problems.push({ scope: `Age of ${request.id} (Search)`, message: errorMessage(error) });
    return undefined;
  }
  if (oldestMs === undefined) return undefined;

  const value: CachedAge = { version: 1, retentionDays: request.retentionDays, oldestMs, checkedAt: now };
  try {
    await kvPut(ageKey(request.id), value, signal);
  } catch (error) {
    problems.push({ scope: `Saving the age of ${request.id}`, message: errorMessage(error) });
  }
  return oldestMs;
}

/** The saved age only, without running Searches; undefined when none is saved or it cannot be read. */
export async function readSavedAge(request: DatasetAgeRequest, signal?: AbortSignal): Promise<number | undefined> {
  try {
    const cached = await kvGet<unknown>(ageKey(request.id), signal);
    return isUsableAge(cached, request.retentionDays) ? cached.oldestMs : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Saved ages are reused; with `probe`, missing ones are found with a few small Searches per Dataset, a few Datasets at a time.
 * Without it, Datasets without a saved age stay unknown.
 */
export async function loadDatasetAges(requests: DatasetAgeRequest[], now: number, probe: boolean, signal?: AbortSignal): Promise<DatasetAges> {
  const oldestMs = new Map<string, number>();
  const problems: DatasetAges['problems'] = [];
  const queue = [...requests];
  const worker = async () => {
    for (let request = queue.shift(); request; request = queue.shift()) {
      const value = await ageOf(request, now, probe, problems, signal);
      if (value !== undefined) oldestMs.set(request.id, value);
    }
  };
  await Promise.all(Array.from({ length: Math.min(AGE_PROBE_CONCURRENCY, requests.length) }, worker));
  return { oldestMs, problems };
}
