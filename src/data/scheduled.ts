import { errorMessage } from '../api/http.ts';
import { kvGet, kvPut } from '../api/kv.ts';
import { createSavedSearch, deleteSavedSearch, listSavedSearches, updateSavedSearch, type SavedSearch } from '../api/savedSearch.ts';
import { listScheduledJobs, readResults, type ScheduledJob } from '../api/search.ts';
import { SCHEDULE, SCHEDULED_JOBS_LIMIT, SCHEDULED_JOBS_PAGES } from '../config.ts';
import type { FileCounts } from '../domain/coverage.ts';
import { OWNED_SAVED_IDS, plannedSearches, runStatus, type RunStatus, type SchedulePlan } from '../domain/schedule.ts';

export type ScheduledRuns = { history: RunStatus; pack: RunStatus; files: RunStatus };

/**
 * Reads scheduled jobs, newest first, until each of the saved searches has a completed run or the list ends. Without saved searches
 * it sends no request. Starts no Search.
 */
async function runsOf(savedIds: readonly string[], signal?: AbortSignal): Promise<ScheduledRuns> {
  const jobs: ScheduledJob[] = [];
  for (let page = 0; savedIds.length > 0 && page < SCHEDULED_JOBS_PAGES; page += 1) {
    const items = await listScheduledJobs(page * SCHEDULED_JOBS_LIMIT, signal);
    jobs.push(...items);
    if (items.length < SCHEDULED_JOBS_LIMIT || savedIds.every((id) => runStatus(jobs, id).completed)) break;
  }
  return {
    history: runStatus(jobs, SCHEDULE.historyId),
    pack: runStatus(jobs, SCHEDULE.packId),
    files: runStatus(jobs, SCHEDULE.filesId),
  };
}

const ownedSaved = (list: SavedSearch[]) => list.filter((entry) => OWNED_SAVED_IDS.includes(entry.id));

/** The latest runs of the App's saved searches. */
export async function loadScheduledRuns(signal?: AbortSignal): Promise<ScheduledRuns> {
  return runsOf(ownedSaved(await listSavedSearches(signal)).map((entry) => entry.id), signal);
}

export async function readRunRows<T>(jobId: string, signal?: AbortSignal): Promise<T[]> {
  return (await readResults<T>(jobId, signal)).events;
}

export type ScheduleState = {
  /** The App's saved searches that exist in Cribl Search, by ID. */
  saved: Map<string, SavedSearch>;
  runs: ScheduledRuns | undefined;
  runsError: string | undefined;
};

export async function loadScheduleState(signal?: AbortSignal): Promise<ScheduleState> {
  const saved = new Map(ownedSaved(await listSavedSearches(signal)).map((entry) => [entry.id, entry]));
  const runs = await runsOf([...saved.keys()], signal).then(
    (value) => ({ value, error: undefined }),
    (error: unknown) => ({ value: undefined, error: errorMessage(error) }),
  );
  return { saved, runs: runs.value, runsError: runs.error };
}

/** Creates or updates the planned saved searches and removes the App's saved searches the plan no longer includes. */
export async function applySchedule(plan: SchedulePlan, existing: ReadonlyMap<string, SavedSearch>, signal?: AbortSignal): Promise<void> {
  const planned = plannedSearches(plan);
  for (const search of planned) {
    if (existing.has(search.id)) await updateSavedSearch(search, signal);
    else await createSavedSearch(search, signal);
  }
  for (const id of existing.keys()) {
    if (!planned.some((search) => search.id === id)) await deleteSavedSearch(id, signal);
  }
}

export async function removeSchedule(existing: ReadonlyMap<string, SavedSearch>, signal?: AbortSignal): Promise<void> {
  for (const id of existing.keys()) await deleteSavedSearch(id, signal);
}

const FILE_COUNTS_KEY = 'file-sizes/latest';

/** Entries saved before 1.2.9 hold `events` instead of `bytes`. */
type SavedFileCounts = { version: 1; ranAt: number; counts: Record<string, { files: number; bytes?: number }> };

function isSavedFileCounts(value: unknown): value is SavedFileCounts {
  return typeof value === 'object' && value !== null && (value as SavedFileCounts).version === 1 && typeof (value as SavedFileCounts).ranAt === 'number';
}

/** Saves the Diagnostics File sizes result so the Overview can flag small files without running it again. */
export async function saveFileCounts(ranAt: number, counts: { datasetId: string; files: number; fileBytes: number | undefined }[], signal?: AbortSignal): Promise<void> {
  const value: SavedFileCounts = {
    version: 1,
    ranAt,
    counts: Object.fromEntries(counts.map(({ datasetId, files, fileBytes }) => [datasetId, { files, ...(fileBytes === undefined ? {} : { bytes: fileBytes }) }])),
  };
  await kvPut(FILE_COUNTS_KEY, value, signal);
}

export async function readSavedFileCounts(signal?: AbortSignal): Promise<Map<string, FileCounts>> {
  const value = await kvGet<unknown>(FILE_COUNTS_KEY, signal);
  if (!isSavedFileCounts(value)) return new Map();
  return fileCountsFromRows(
    Object.entries(value.counts).map(([dataset, counts]) => ({ dataset, ...counts })),
    value.ranAt,
  );
}

export type FilesRow = { dataset?: unknown; files?: unknown; bytes?: unknown };

const toNumber = (value: unknown) => (typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN);

/** Rows of the files Search. Rows from its pre-1.2.9 query have no `bytes`. */
export function fileCountsFromRows(rows: FilesRow[], ranAt: number): Map<string, FileCounts> {
  const counts = new Map<string, FileCounts>();
  for (const row of rows) {
    const files = toNumber(row.files);
    const bytes = toNumber(row.bytes);
    if (typeof row.dataset !== 'string' || !Number.isFinite(files)) continue;
    counts.set(row.dataset, { files, bytes: Number.isFinite(bytes) ? bytes : undefined, ranAt });
  }
  return counts;
}
