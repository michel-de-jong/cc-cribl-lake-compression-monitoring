import { errorMessage } from '../api/http.ts';
import { kvGet, kvPut } from '../api/kv.ts';
import { createSavedSearch, deleteSavedSearch, listSavedSearches, updateSavedSearch, type SavedSearch } from '../api/savedSearch.ts';
import { listScheduledJobs, readResults } from '../api/search.ts';
import { SCHEDULE } from '../config.ts';
import type { FileCounts } from '../domain/coverage.ts';
import { OWNED_SAVED_IDS, plannedSearches, runStatus, type RunStatus, type SchedulePlan } from '../domain/schedule.ts';

export type ScheduledRuns = { history: RunStatus; pack: RunStatus; files: RunStatus };

/** One jobs-list request; starts no Search. */
export async function loadScheduledRuns(signal?: AbortSignal): Promise<ScheduledRuns> {
  const jobs = await listScheduledJobs(signal);
  return {
    history: runStatus(jobs, SCHEDULE.historyId),
    pack: runStatus(jobs, SCHEDULE.packId),
    files: runStatus(jobs, SCHEDULE.filesId),
  };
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
  const [savedList, runs] = await Promise.all([
    listSavedSearches(signal),
    loadScheduledRuns(signal).then(
      (value) => ({ value, error: undefined }),
      (error: unknown) => ({ value: undefined, error: errorMessage(error) }),
    ),
  ]);
  const saved = new Map(savedList.filter((entry) => OWNED_SAVED_IDS.includes(entry.id)).map((entry) => [entry.id, entry]));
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

type SavedFileCounts = { version: 1; ranAt: number; counts: Record<string, { events: number; files: number }> };

function isSavedFileCounts(value: unknown): value is SavedFileCounts {
  return typeof value === 'object' && value !== null && (value as SavedFileCounts).version === 1 && typeof (value as SavedFileCounts).ranAt === 'number';
}

/** Saves the Diagnostics File sizes result so the Overview can flag small files without running it again. */
export async function saveFileCounts(ranAt: number, counts: { datasetId: string; events: number; files: number }[], signal?: AbortSignal): Promise<void> {
  const value: SavedFileCounts = {
    version: 1,
    ranAt,
    counts: Object.fromEntries(counts.map(({ datasetId, events, files }) => [datasetId, { events, files }])),
  };
  await kvPut(FILE_COUNTS_KEY, value, signal);
}

export async function readSavedFileCounts(signal?: AbortSignal): Promise<Map<string, FileCounts>> {
  const value = await kvGet<unknown>(FILE_COUNTS_KEY, signal);
  if (!isSavedFileCounts(value)) return new Map();
  return new Map(Object.entries(value.counts).map(([datasetId, counts]) => [datasetId, { ...counts, ranAt: value.ranAt }]));
}

type FilesRow = { dataset?: unknown; events?: unknown; files?: unknown };

export function fileCountsFromRows(rows: FilesRow[], ranAt: number): Map<string, FileCounts> {
  const counts = new Map<string, FileCounts>();
  for (const row of rows) {
    const events = Number(row.events);
    const files = Number(row.files);
    if (typeof row.dataset !== 'string' || !Number.isFinite(events) || !Number.isFinite(files)) continue;
    counts.set(row.dataset, { events, files, ranAt });
  }
  return counts;
}
