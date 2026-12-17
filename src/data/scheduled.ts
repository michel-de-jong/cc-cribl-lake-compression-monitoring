import { ApiError, errorMessage } from '../api/http.ts';
import { kvGet, kvPut } from '../api/kv.ts';
import {
  createSavedSearch,
  createSearchPack,
  deleteSavedSearch,
  deleteSearchPack,
  listSavedSearches,
  listSearchPacks,
  moveSavedSearchOutOfPack,
  updateSavedSearch,
  type SavedSearch,
} from '../api/savedSearch.ts';
import { listScheduledJobs, readResults, type ScheduledJob } from '../api/search.ts';
import { SCHEDULE, SCHEDULED_JOBS_LIMIT, SCHEDULED_JOBS_PAGES, SEARCH_PACK } from '../config.ts';
import type { FileCounts } from '../domain/coverage.ts';
import { OWNED_SAVED_IDS, plannedSearches, runStatus, type RunStatus, type SchedulePlan } from '../domain/schedule.ts';

export type ScheduledRuns = { history: RunStatus; pack: RunStatus; files: RunStatus };

/**
 * Reads up to `pages` pages of scheduled jobs, newest first, until each of the saved searches has a completed run or the list
 * ends. Without saved searches it sends no request. Starts no Search.
 */
async function runsOf(savedIds: readonly string[], pages: number, signal?: AbortSignal): Promise<ScheduledRuns> {
  const jobs: ScheduledJob[] = [];
  for (let page = 0; savedIds.length > 0 && page < pages; page += 1) {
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

const owned = (list: SavedSearch[]) => list.filter((entry) => OWNED_SAVED_IDS.includes(entry.id));

/** The App's saved searches in its Search Pack, and outside it from before 1.2.10 or where Cribl refused the Pack. */
async function findSaved(signal?: AbortSignal): Promise<{ packInstalled: boolean; inPack: SavedSearch[]; outsidePack: SavedSearch[] }> {
  const [packs, outside] = await Promise.all([listSearchPacks(signal), listSavedSearches(undefined, signal)]);
  const packInstalled = packs.some((pack) => pack.id === SEARCH_PACK.id);
  const inPack = packInstalled ? await listSavedSearches(SEARCH_PACK.id, signal) : [];
  return { packInstalled, inPack: owned(inPack), outsidePack: owned(outside) };
}

/**
 * The latest runs of the App's saved searches. Search Users see only their own saved searches, so when none of the App's are
 * visible this still reads one page of scheduled jobs.
 */
export async function loadScheduledRuns(signal?: AbortSignal): Promise<ScheduledRuns> {
  const found = await findSaved(signal).catch(() => undefined);
  const ids = [...new Set([...(found?.inPack ?? []), ...(found?.outsidePack ?? [])].map((entry) => entry.id))];
  return ids.length > 0 ? runsOf(ids, SCHEDULED_JOBS_PAGES, signal) : runsOf(OWNED_SAVED_IDS, 1, signal);
}

export async function readRunRows<T>(jobId: string, signal?: AbortSignal): Promise<T[]> {
  return (await readResults<T>(jobId, signal)).events;
}

export type ScheduleState = {
  /** The App's saved searches by ID; the one in the Search Pack wins over one with the same ID outside it. */
  saved: Map<string, SavedSearch>;
  packInstalled: boolean;
  /** IDs of the App's saved searches in its Search Pack. */
  inPack: Set<string>;
  /** IDs of the App's saved searches outside the Search Pack. Saving the schedule replaces them with saved searches in it. */
  outsidePack: Set<string>;
  runs: ScheduledRuns | undefined;
  runsError: string | undefined;
};

export async function loadScheduleState(signal?: AbortSignal): Promise<ScheduleState> {
  const { packInstalled, inPack, outsidePack } = await findSaved(signal);
  const saved = new Map([...outsidePack, ...inPack].map((entry) => [entry.id, entry]));
  const runs = await runsOf([...saved.keys()], SCHEDULED_JOBS_PAGES, signal).then(
    (value) => ({ value, error: undefined }),
    (error: unknown) => ({ value: undefined, error: errorMessage(error) }),
  );
  return {
    saved,
    packInstalled,
    inPack: new Set(inPack.map((entry) => entry.id)),
    outsidePack: new Set(outsidePack.map((entry) => entry.id)),
    runs: runs.value,
    runsError: runs.error,
  };
}

/** Creates or updates the planned saved searches where `existing` lives, and removes the ones the plan no longer includes. */
async function syncSaved(planned: SavedSearch[], existing: ReadonlySet<string>, packId: string | undefined, signal?: AbortSignal): Promise<void> {
  for (const search of planned) {
    if (existing.has(search.id)) await updateSavedSearch(search, packId, signal);
    else await createSavedSearch(search, packId, signal);
  }
  for (const id of existing) {
    if (!planned.some((search) => search.id === id)) await deleteSavedSearch(id, packId, signal);
  }
}

export type ApplyResult = {
  inPack: boolean;
  packProblem: string | undefined;
  /** Saved searches outside the Pack that Cribl refused to delete after the Pack took them over. */
  notDeleted: string[];
};

/** Cribl answers HTTP 404 when it updates or deletes a scheduled saved search whose scheduler job is missing. */
const lacksSchedulerJob = (error: unknown) => error instanceof ApiError && error.status === 404;

/**
 * Creates `search` in the Search Pack and updates it once. Cribl can update a scheduled saved search only when the scheduler job
 * that runs it exists, so the update shows right away whether this one will run.
 */
async function createInPack(search: SavedSearch, signal?: AbortSignal): Promise<void> {
  await createSavedSearch(search, SEARCH_PACK.id, signal);
  try {
    await updateSavedSearch(search, SEARCH_PACK.id, signal);
  } catch (error) {
    if (!lacksSchedulerJob(error)) throw error;
    const cleanup = await deleteSavedSearch(search.id, SEARCH_PACK.id, signal).then(
      () => '',
      (deleteError: unknown) => ` Removing it from the Pack failed too: ${errorMessage(deleteError)}`,
    );
    throw new Error(`Cribl Search created ${search.name} in the Search Pack without the scheduler job that runs it, so it would not run on its schedule.${cleanup}`);
  }
}

/**
 * Saves the planned saved searches in the App's Search Pack, creating the Pack first. Saved searches are never moved into the
 * Pack, because Cribl moves them without their scheduler job: each is created there instead, and the App's saved searches
 * outside the Pack are deleted only once the Pack holds the plan. A saved search in the Pack that lacks its scheduler job (moved
 * there by 1.2.10) is moved back out to its job, created again in the Pack, and then deleted outside it. When Cribl refuses the
 * Pack, or the first saved search in it, the saved searches are saved outside it.
 */
export async function applySchedule(plan: SchedulePlan, state: ScheduleState, signal?: AbortSignal): Promise<ApplyResult> {
  const planned = plannedSearches(plan);
  const keepOutside = async (error: unknown): Promise<ApplyResult> => {
    await syncSaved(planned, state.outsidePack, undefined, signal);
    return { inPack: false, packProblem: errorMessage(error), notDeleted: [] };
  };
  if (!state.packInstalled) {
    try {
      await createSearchPack({ ...SEARCH_PACK }, signal);
    } catch (error) {
      return keepOutside(error);
    }
  }
  const outside = new Set(state.outsidePack);
  let packHoldsSearches = state.inPack.size > 0;
  for (const search of planned) {
    if (state.inPack.has(search.id)) {
      try {
        await updateSavedSearch(search, SEARCH_PACK.id, signal);
        continue;
      } catch (error) {
        if (!lacksSchedulerJob(error)) throw error;
      }
      await moveSavedSearchOutOfPack(search.id, SEARCH_PACK.id, signal);
      outside.add(search.id);
      await createInPack(search, signal);
      continue;
    }
    try {
      await createInPack(search, signal);
    } catch (error) {
      if (packHoldsSearches) throw error;
      return keepOutside(error);
    }
    packHoldsSearches = true;
  }
  for (const id of state.inPack) {
    if (planned.some((search) => search.id === id)) continue;
    try {
      await deleteSavedSearch(id, SEARCH_PACK.id, signal);
    } catch (error) {
      if (!lacksSchedulerJob(error)) throw error;
      await moveSavedSearchOutOfPack(id, SEARCH_PACK.id, signal);
      outside.add(id);
    }
  }
  const notDeleted: string[] = [];
  for (const id of outside) {
    try {
      await deleteSavedSearch(id, undefined, signal);
    } catch (error) {
      if (!lacksSchedulerJob(error)) throw error;
      notDeleted.push(`${id}: ${errorMessage(error)}`);
    }
  }
  return { inPack: true, packProblem: undefined, notDeleted };
}

/** Deletes the App's saved searches, then its Search Pack. One that lacks its scheduler job in the Pack is moved out to it first. */
export async function removeSchedule(state: ScheduleState, signal?: AbortSignal): Promise<void> {
  const outside = new Set(state.outsidePack);
  for (const id of state.inPack) {
    try {
      await deleteSavedSearch(id, SEARCH_PACK.id, signal);
    } catch (error) {
      if (!lacksSchedulerJob(error)) throw error;
      await moveSavedSearchOutOfPack(id, SEARCH_PACK.id, signal);
      outside.add(id);
    }
  }
  for (const id of outside) await deleteSavedSearch(id, undefined, signal);
  if (state.packInstalled) await deleteSearchPack(SEARCH_PACK.id, signal);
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
