import { errorMessage, isForbidden } from '../api/http.ts';
import { listLakeDatasets } from '../api/lake.ts';
import { runSearch } from '../api/search.ts';
import { listLakeOutputs, listPacks, listStreamGroups } from '../api/stream.ts';
import type { ConfigGroup, LakeDataset, LakeOutput, PackInfo } from '../api/types.ts';
import { PACK } from '../config.ts';
import { buildRow, isHiddenDataset, type DatasetRow, type FileCounts } from '../domain/coverage.ts';
import type { Origin } from '../domain/freshness.ts';
import {
  attributeMetrics,
  buildOutputIndex,
  dropDuplicateCopies,
  feedsByDataset,
  mergeMetricRows,
  type Attribution,
  type MetricRow,
  type OutputRef,
  type UnmappedOutput,
} from '../domain/mapping.ts';
import { METRICS_QUERY_EARLIEST, buildHistoryQuery, buildMetricsQuery } from '../domain/query.ts';
import type { ScheduledRun } from '../domain/schedule.ts';
import { loadDatasetAges } from './datasetAge.ts';
import { fileCountsFromRows, loadScheduledRuns, readRunRows, readSavedFileCounts, type FilesRow, type ScheduledRuns } from './scheduled.ts';

export type LoadProblem = {
  scope: string;
  message: string;
  forbidden: boolean;
};

export type GroupSummary = {
  id: string;
  name: string;
  lakeOutputs: LakeOutput[] | undefined;
  pack: PackInfo | undefined | null;
};

export type MonitorData = {
  rows: DatasetRow[];
  unmapped: UnmappedOutput[];
  groups: GroupSummary[];
  problems: LoadProblem[];
  datasetsLoaded: boolean;
  refreshedAt: number;
  /** Where the uncompressed volume came from: Searches the App ran, or the stored results of a scheduled run. */
  origin: Origin;
};

const problem = (scope: string, error: unknown): LoadProblem => ({
  scope,
  message: errorMessage(error),
  forbidden: isForbidden(error),
});

async function settle<T>(promise: Promise<T>): Promise<{ ok: true; value: T } | { ok: false; error: unknown }> {
  try {
    return { ok: true, value: await promise };
  } catch (error) {
    return { ok: false, error };
  }
}

export async function loadGroups(problems: LoadProblem[], signal?: AbortSignal): Promise<GroupSummary[]> {
  const groupsResult = await settle(listStreamGroups(signal));
  if (!groupsResult.ok) {
    problems.push(problem('Stream Worker Groups', groupsResult.error));
    return [];
  }
  return Promise.all(
    groupsResult.value.map(async (group: ConfigGroup): Promise<GroupSummary> => {
      const [outputs, packs] = await Promise.all([settle(listLakeOutputs(group.id, signal)), settle(listPacks(group.id, signal))]);
      if (!outputs.ok) problems.push(problem(`Lake Destinations in ${group.id}`, outputs.error));
      if (!packs.ok) problems.push(problem(`Packs in ${group.id}`, packs.error));
      return {
        id: group.id,
        name: group.name ?? group.id,
        lakeOutputs: outputs.ok ? outputs.value.filter((output) => output.id !== PACK.outputId) : undefined,
        pack: packs.ok ? (packs.value.find((pack) => pack.id === PACK.id) ?? null) : undefined,
      };
    }),
  );
}

type MonitorConfig = {
  datasets: LakeDataset[];
  datasetsLoaded: boolean;
  groups: GroupSummary[];
  index: Map<string, OutputRef>;
  feeds: Map<string, OutputRef[]>;
  groupsWithPack: Set<string>;
  unknownPackGroups: Set<string>;
};

async function loadConfig(problems: LoadProblem[], signal?: AbortSignal): Promise<MonitorConfig> {
  const [datasetsResult, groups] = await Promise.all([settle(listLakeDatasets(signal)), loadGroups(problems, signal)]);
  let datasets: LakeDataset[] = [];
  if (datasetsResult.ok) datasets = datasetsResult.value.filter((dataset) => !isHiddenDataset(dataset));
  else problems.push(problem('Lake Datasets', datasetsResult.error));

  const index = buildOutputIndex(
    groups.filter((group) => group.lakeOutputs !== undefined).map((group) => ({ groupId: group.id, outputs: group.lakeOutputs ?? [] })),
  );
  return {
    datasets,
    datasetsLoaded: datasetsResult.ok,
    groups,
    index,
    feeds: feedsByDataset(index),
    groupsWithPack: new Set(groups.filter((group) => group.pack).map((group) => group.id)),
    unknownPackGroups: new Set(groups.filter((group) => group.pack === undefined).map((group) => group.id)),
  };
}

/** Undefined rows mean that source was not read or failed; both undefined means no volume is known. */
type VolumeRows = { packRows: MetricRow[] | undefined; historyRows: MetricRow[] | undefined };

async function liveVolume(withPack: boolean, problems: LoadProblem[], signal?: AbortSignal): Promise<VolumeRows> {
  const volumeSearch = (query: string) =>
    settle(runSearch<MetricRow>({ query, earliest: METRICS_QUERY_EARLIEST, latest: 'now', timezone: 'UTC' }, signal));
  const [packSearch, historySearch] = await Promise.all([withPack ? volumeSearch(buildMetricsQuery()) : undefined, volumeSearch(buildHistoryQuery())]);
  if (packSearch && !packSearch.ok) problems.push(problem('Uncompressed bytes (metrics Search)', packSearch.error));
  if (!historySearch.ok) problems.push(problem('Uncompressed bytes before Setup (cribl_metrics Search)', historySearch.error));
  return {
    packRows: packSearch?.ok ? packSearch.value.events : undefined,
    historyRows: historySearch.ok ? historySearch.value.events : undefined,
  };
}

async function scheduledVolume(runs: ScheduledRuns, withPack: boolean, problems: LoadProblem[], signal?: AbortSignal): Promise<VolumeRows> {
  const read = (run: ScheduledRun | undefined) => (run ? settle(readRunRows<MetricRow>(run.jobId, signal)) : undefined);
  const [pack, history] = await Promise.all([withPack ? read(runs.pack.completed) : undefined, read(runs.history.completed)]);
  if (withPack && !runs.pack.completed) {
    problems.push({
      scope: 'Scheduled Pack Search',
      message: 'No completed run of the scheduled Pack Search yet. Save the schedule again in Settings → Preferences after installing the Pack.',
      forbidden: false,
    });
  }
  if (pack && !pack.ok) problems.push(problem('Results of the scheduled Pack Search', pack.error));
  if (history && !history.ok) problems.push(problem('Results of the scheduled history Search', history.error));
  return {
    packRows: pack?.ok ? pack.value : undefined,
    historyRows: history?.ok ? history.value : undefined,
  };
}

/** The newer of the scheduled files run and the saved Diagnostics result; either may be missing. */
async function loadFileCounts(runs: ScheduledRuns | undefined, problems: LoadProblem[], signal?: AbortSignal): Promise<Map<string, FileCounts>> {
  const filesRun = runs?.files.completed;
  const [saved, scheduled] = await Promise.all([
    settle(readSavedFileCounts(signal)),
    filesRun ? settle(readRunRows<FilesRow>(filesRun.jobId, signal)) : undefined,
  ]);
  if (scheduled && !scheduled.ok) problems.push(problem('Results of the scheduled files Search', scheduled.error));
  const fromRun = filesRun && scheduled?.ok ? fileCountsFromRows(scheduled.value, filesRun.ranAt) : new Map<string, FileCounts>();
  const fromSaved = saved.ok ? saved.value : new Map<string, FileCounts>();
  const merged = new Map(fromSaved);
  for (const [datasetId, counts] of fromRun) {
    const other = merged.get(datasetId);
    if (!other || counts.ranAt > other.ranAt) merged.set(datasetId, counts);
  }
  return merged;
}

export type LoadMode = { kind: 'live' } | { kind: 'scheduled'; runs: ScheduledRuns };

/**
 * Live loads run the volume Searches and probe missing Dataset ages. Scheduled loads read the stored results of the latest
 * scheduled runs and saved ages only, so they start no Search job.
 */
export async function loadMonitor(mode: LoadMode, signal?: AbortSignal): Promise<MonitorData> {
  const problems: LoadProblem[] = [];
  const now = Date.now();
  const [scheduled, config] = await Promise.all([
    mode.kind === 'scheduled' ? { ok: true as const, value: mode.runs } : settle(loadScheduledRuns(signal)),
    loadConfig(problems, signal),
  ]);
  if (!scheduled.ok) problems.push(problem('Scheduled saved searches (file counts)', scheduled.error));
  const runs = scheduled.ok ? scheduled.value : undefined;
  const { datasets, index, feeds, groupsWithPack, unknownPackGroups } = config;

  const ageRequests = datasets
    .filter((dataset) => feeds.has(dataset.id) && (dataset.metrics?.currentSizeBytes ?? 0) > 0 && dataset.retentionPeriodInDays !== undefined)
    .map((dataset) => ({ id: dataset.id, retentionDays: dataset.retentionPeriodInDays ?? 0 }));

  let attribution: Attribution | null = { byDataset: new Map(), unmapped: [] };
  let oldestDataMs = new Map<string, number>();
  let fileCounts = new Map<string, FileCounts>();
  if (datasets.length > 0 && index.size > 0) {
    const withPack = groupsWithPack.size > 0;
    const [volume, ages, files] = await Promise.all([
      mode.kind === 'live' ? liveVolume(withPack, problems, signal) : scheduledVolume(mode.runs, withPack, problems, signal),
      loadDatasetAges(ageRequests, now, mode.kind === 'live', signal),
      loadFileCounts(runs, problems, signal),
    ]);
    oldestDataMs = ages.oldestMs;
    fileCounts = files;
    problems.push(...ages.problems.map((entry) => ({ ...entry, forbidden: false })));
    const historyRows = volume.historyRows && dropDuplicateCopies(volume.historyRows);
    if (volume.packRows === undefined && historyRows === undefined) attribution = null;
    else attribution = attributeMetrics(mergeMetricRows(volume.packRows ?? [], historyRows ?? []), index);
  }

  const rows = datasets.map((dataset) =>
    buildRow({
      dataset,
      feeds: feeds.get(dataset.id) ?? [],
      groupsWithPack,
      unknownPackGroups,
      metrics: attribution === null ? null : attribution.byDataset.get(dataset.id),
      oldestDataMs: oldestDataMs.get(dataset.id),
      fileCounts: fileCounts.get(dataset.id),
      now,
    }),
  );

  return {
    rows,
    unmapped: attribution?.unmapped ?? [],
    groups: config.groups,
    problems,
    datasetsLoaded: config.datasetsLoaded,
    refreshedAt: now,
    origin: mode.kind === 'live' ? { kind: 'live' } : { kind: 'scheduled', ranAt: mode.runs.history.completed?.ranAt ?? now },
  };
}
