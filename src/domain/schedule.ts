import type { SavedSearch } from '../api/savedSearch.ts';
import type { ScheduledJob } from '../api/search.ts';
import { METRICS_QUERY_EARLIEST_DAYS, SCHEDULE, SCHEDULE_INTERVALS } from '../config.ts';
import { checkCron } from './cron.ts';
import { eventTimeToMs } from './dates.ts';
import { buildHistoryQuery, buildMetricsQuery } from './query.ts';

export type ScheduleIntervalId = (typeof SCHEDULE_INTERVALS)[number]['id'];

export type ScheduledRun = { jobId: string; ranAt: number };

export type RunStatus = {
  /** Latest run that completed; its results are what the App reads. */
  completed: ScheduledRun | undefined;
  /** Latest run of any status, when it is newer than the latest completed one and did not complete. */
  failed: (ScheduledRun & { status: string; detail: string | undefined }) | undefined;
};

/**
 * Scheduled runs carry the saved search ID as their `correlationId` and at the start of their job ID. How a Search Pack qualifies
 * that ID is not documented, so the ID matches as a whole word anywhere in either. Saved search IDs are letters and underscores.
 */
const savedIdPattern = (savedId: string) => new RegExp(`(^|[^\\w-])${savedId}([^\\w-]|$)`);

export function runStatus(jobs: ScheduledJob[], savedId: string): RunStatus {
  const pattern = savedIdPattern(savedId);
  const belongsTo = (job: ScheduledJob) => [job.correlationId, job.id].some((value) => typeof value === 'string' && pattern.test(value));
  let completed: ScheduledRun | undefined;
  let latest: (ScheduledRun & { status: string; detail: string | undefined }) | undefined;
  for (const job of jobs) {
    if (typeof job.id !== 'string' || !belongsTo(job)) continue;
    const ranAt = eventTimeToMs(job.timeCompleted) ?? eventTimeToMs(job.timeCreated);
    if (ranAt === undefined) continue;
    const status = typeof job.status === 'string' ? job.status : 'unknown';
    if (status === 'completed' && (!completed || ranAt > completed.ranAt)) completed = { jobId: job.id, ranAt };
    if (!latest || ranAt > latest.ranAt) latest = { jobId: job.id, ranAt, status, detail: typeof job.completionInfo === 'string' ? job.completionInfo : undefined };
  }
  const failed = latest && latest.status !== 'completed' && latest.status !== 'running' && latest.status !== 'queued' && latest.status !== 'new' ? latest : undefined;
  return { completed, failed: failed && (!completed || failed.ranAt > completed.ranAt) ? failed : undefined };
}

/**
 * Files per Dataset written in the Search's time range and their stored bytes, for small-file detection. `.show objects` lists
 * the stored files without reading events, and unlike `summarize` over events it accepts Lakehouse and other Datasets together.
 */
export function buildFilesQuery(datasetIds: readonly string[]): string {
  const ids = datasetIds.map((id) => (/^\w+$/.test(id) ? id : JSON.stringify(id)));
  return [`.show objects(${ids.join(', ')})`, '| summarize files=count(), bytes=sum(size) by dataset'].join('\n');
}

export type ScheduledSearchKey = 'history' | 'pack' | 'files';
export type ScheduleCrons = Record<ScheduledSearchKey, string>;

/** Cribl Search rejects saved search names with characters other than letters, digits, spaces, underscores, and hyphens. */
export const SCHEDULED_SEARCHES: Record<ScheduledSearchKey, { id: string; name: string; label: string }> = {
  history: { id: SCHEDULE.historyId, name: 'Lake compression - Stream volume history', label: 'Stream volume history' },
  pack: { id: SCHEDULE.packId, name: 'Lake compression - Pack volume', label: 'Pack volume' },
  files: { id: SCHEDULE.filesId, name: 'Lake compression - files per Dataset', label: 'Files per Dataset' },
};

export const DEFAULT_INTERVAL: ScheduleIntervalId = 'every4h';

export type SchedulePlan = {
  crons: ScheduleCrons;
  includePack: boolean;
  /** Datasets the files Search covers; empty turns that Search off. */
  filesDatasets: readonly string[];
};

export function plannedKeys(plan: SchedulePlan): ScheduledSearchKey[] {
  return ['history', ...(plan.includePack ? (['pack'] as const) : []), ...(plan.filesDatasets.length > 0 ? (['files'] as const) : [])];
}

const saved = (id: string, name: string, description: string, query: string, earliest: string, cronSchedule: string): SavedSearch => ({
  id,
  name,
  description,
  query,
  earliest,
  latest: 'now',
  isPrivate: false,
  sampleRate: 1,
  schedule: { enabled: true, cronSchedule, tz: 'UTC', keepLastN: SCHEDULE.keepLastN },
});

/** Presets run both volume Searches at the interval and the files Search once a day. */
export function presetCrons(interval: ScheduleIntervalId): ScheduleCrons {
  const cron = SCHEDULE_INTERVALS.find((entry) => entry.id === interval)?.cron ?? SCHEDULE_INTERVALS[1].cron;
  return { history: cron, pack: cron, files: SCHEDULE.filesCron };
}

/** The crons the saved searches use. A missing Pack Search follows the history Search, a missing files Search the daily default. */
export function savedCrons(saved: ReadonlyMap<string, SavedSearch>): ScheduleCrons {
  const cronOf = (key: ScheduledSearchKey) => saved.get(SCHEDULED_SEARCHES[key].id)?.schedule?.cronSchedule;
  const history = cronOf('history') ?? presetCrons(DEFAULT_INTERVAL).history;
  return { history, pack: cronOf('pack') ?? history, files: cronOf('files') ?? SCHEDULE.filesCron };
}

/** The preset the saved searches follow, or undefined when any of them uses its own cron. */
export function presetFor(saved: ReadonlyMap<string, SavedSearch>): ScheduleIntervalId | undefined {
  const crons = savedCrons(saved);
  const preset = SCHEDULE_INTERVALS.find((entry) => entry.cron === crons.history);
  return preset && crons.pack === crons.history && crons.files === SCHEDULE.filesCron ? preset.id : undefined;
}

/** The saved searches to create or update; anything the App owns that is not listed here should be removed. */
export function plannedSearches(plan: SchedulePlan): SavedSearch[] {
  const earliest = `-${METRICS_QUERY_EARLIEST_DAYS}d`;
  const description = 'Created by the Cribl Lake Compression Monitoring App. Its results feed the App Overview.';
  const queries: Record<ScheduledSearchKey, [query: string, earliest: string]> = {
    history: [buildHistoryQuery(), earliest],
    pack: [buildMetricsQuery(), earliest],
    files: [buildFilesQuery(plan.filesDatasets), '-24h'],
  };
  return plannedKeys(plan).map((key) => {
    const { id, name } = SCHEDULED_SEARCHES[key];
    const [query, from] = queries[key];
    return saved(id, name, description, query, from, plan.crons[key].trim().split(/\s+/).join(' '));
  });
}

/** Runs per day across the planned Searches, or undefined while any of their crons is not valid. */
export function scheduleLoad(plan: SchedulePlan): { runsPerDay: number; everyDay: boolean } | undefined {
  let runsPerDay = 0;
  let everyDay = true;
  for (const key of plannedKeys(plan)) {
    const check = checkCron(plan.crons[key]);
    if (!check.ok) return undefined;
    runsPerDay += check.runsPerDay;
    everyDay &&= check.everyDay;
  }
  return { runsPerDay, everyDay };
}

/** Volume Searches that run more than hourly; each run reads the full metrics window. */
export function frequentVolumeSearches(plan: SchedulePlan): ScheduledSearchKey[] {
  return plannedKeys(plan).filter((key) => {
    if (key === 'files') return false;
    const check = checkCron(plan.crons[key]);
    return check.ok && check.runsPerDay > 24;
  });
}

export const OWNED_SAVED_IDS: readonly string[] = [SCHEDULE.historyId, SCHEDULE.packId, SCHEDULE.filesId];

/**
 * Why the saved searches no longer match what the App would save now; empty when they match or none exist. `outsidePack` holds the
 * IDs of saved searches that are not in the App's Search Pack yet.
 */
export function scheduleDrift(saved: ReadonlyMap<string, SavedSearch>, plan: SchedulePlan, outsidePack: ReadonlySet<string> = new Set()): string[] {
  if (saved.size === 0) return [];
  const planned = plannedSearches(plan);
  const reasons: string[] = [];
  for (const search of planned) {
    const current = saved.get(search.id);
    if (!current) reasons.push(`${search.name} is missing.`);
    else if (current.query.trim() !== search.query.trim()) reasons.push(`${search.name} uses an older query.`);
    else if (current.schedule?.cronSchedule !== search.schedule?.cronSchedule || current.schedule?.enabled === false) {
      reasons.push(`${search.name} runs on a different schedule.`);
    }
  }
  for (const [id, current] of saved) {
    if (!planned.some((search) => search.id === id)) reasons.push(`${current.name} is no longer needed.`);
  }
  if (outsidePack.size > 0) {
    const names = [...outsidePack].map((id) => saved.get(id)?.name ?? id);
    reasons.push(`${names.join(', ')} ${names.length === 1 ? 'is' : 'are'} not in the App's Search Pack yet.`);
  }
  return reasons;
}
