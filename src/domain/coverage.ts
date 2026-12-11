import type { LakeDataset } from '../api/types.ts';
import {
  INTERNAL_DATASET_PREFIX,
  METRICS_DATASET_ID,
  METRICS_WINDOW_DAYS,
  MIN_OBSERVED_HOURS,
  SMALL_FILE_ADVICE,
  SMALL_FILE_BYTES,
  STALE_AFTER_DAYS,
} from '../config.ts';
import { heldDays as heldDaysFor } from './age.ts';
import { DAY_MS, parseUtcDay, startOfUtcDay } from './dates.ts';
import { fileSizeRow, type FileSizeRow } from './diagnostics.ts';
import { formatBytes } from './format.ts';
import type { DatasetMetrics, OutputRef } from './mapping.ts';

export type WarningKind = 'estimated' | 'missingGroups' | 'staleSize' | 'storedExceedsRaw' | 'smallFiles';

/** Files and events a Dataset received over 24 hours, from the scheduled files Search or the Diagnostics check. */
export type FileCounts = { events: number; files: number; ranAt: number };

export type DatasetFiles = FileSizeRow & { ranAt: number };

export function smallFilesMessage(files: DatasetFiles): string {
  const sizes = [
    files.sentBytesPerFile !== undefined && `${formatBytes(files.sentBytesPerFile)} sent`,
    files.storedBytesPerFile !== undefined && `about ${formatBytes(files.storedBytesPerFile)} stored`,
  ].filter((part): part is string => typeof part === 'string');
  return (
    `Small files: ${Math.round(files.files).toLocaleString('en-US')} files per day, about ${Math.round(files.eventsPerFile ?? 0).toLocaleString('en-US')} events` +
    `${sizes.length > 0 ? ` and ${sizes.join(' / ')}` : ''} per file (under ${formatBytes(SMALL_FILE_BYTES)}). Per-file overhead lowers the ratio. ` +
    `On its Cribl Lake Destination, set Max file open time to ${SMALL_FILE_ADVICE.maxFileOpenTimeSec} seconds and Max file idle time to ` +
    `${SMALL_FILE_ADVICE.maxFileIdleTimeSec} seconds to write fewer, larger files.`
  );
}

/** Below 1:1 the stored size is usually dominated by per-file overhead rather than by the data. */
export function storedExceedsRawMessage(format: string | undefined): string {
  const cause =
    format === 'parquet'
      ? 'For Parquet this usually means many small files: each file carries its own schema, column statistics, and footer, which outweigh the compression when a file holds only a few rows.'
      : 'This usually means many small files, where the per-file overhead outweighs the compression.';
  return (
    `Cribl Lake stores more than Stream sent. ${cause} Raising Max file open time and Max file idle time on the Cribl Lake ` +
    'Destination writes fewer, larger files. Settings → Diagnostics → File sizes shows the files per day.'
  );
}

export type RowWarning = {
  kind: WarningKind;
  message: string;
};

/**
 * - measured: every day of data the Dataset holds was measured
 * - estimated: part of the uncompressed size is extrapolated from the average daily volume
 * - waiting: a Stream output maps to the Dataset but too little volume was measured yet
 * - ageUnknown: how many days of data the Dataset holds could not be determined, so no ratio is computed
 * - noFeed: no Stream output maps to the Dataset
 * - noStoredSize: Lake returned no stored size, so no ratio can be computed
 * - metricsUnavailable: every volume Search failed, so uncompressed bytes are unknown
 */
export type RowState = 'measured' | 'estimated' | 'waiting' | 'ageUnknown' | 'noFeed' | 'noStoredSize' | 'metricsUnavailable';

export type DatasetRow = {
  id: string;
  format: string | undefined;
  storageLocationId: string | undefined;
  retentionDays: number | undefined;
  storedBytes: number | undefined;
  metricsDate: string | undefined;
  uncompressedBytes: number | undefined;
  ratio: number | undefined;
  percentSaved: number | undefined;
  /** Days of the data the Dataset holds whose volume was measured; may be fractional. */
  coverageDays: number | undefined;
  /** Days of data the Dataset is assumed to hold. */
  coverageTargetDays: number;
  state: RowState;
  warnings: RowWarning[];
  feedGroups: string[];
  missingGroups: string[];
  feeds: { groupId: string; outputId: string }[];
  /** Uncompressed bytes per UTC day start, oldest first, within the metrics window. */
  daily: [number, number][];
  /** Stored size once the Dataset holds its full retention, at the current daily volume; undefined when the held days are unknown. */
  projectedStoredBytes: number | undefined;
  files: DatasetFiles | undefined;
};

export type RowInput = {
  dataset: LakeDataset;
  feeds: OutputRef[];
  /** Groups known to have the Pack. Groups whose Pack list could not be read must be in `unknownPackGroups`. */
  groupsWithPack: ReadonlySet<string>;
  unknownPackGroups: ReadonlySet<string>;
  /** undefined when nothing was measured for the Dataset, null when every volume Search failed */
  metrics: DatasetMetrics | undefined | null;
  /** Start of the Dataset's oldest retained data, found by Search probes; undefined when unknown. */
  oldestDataMs: number | undefined;
  fileCounts?: FileCounts;
  now: number;
};

export function isHiddenDataset(dataset: LakeDataset): boolean {
  return (
    dataset.id.startsWith(INTERNAL_DATASET_PREFIX) ||
    dataset.id === METRICS_DATASET_ID ||
    (dataset.deletionStartedAt !== undefined && dataset.deletionStartedAt > 0)
  );
}

export function isStale(metricsDate: string | undefined, now: number): boolean {
  const metricsDayMs = parseUtcDay(metricsDate);
  if (metricsDayMs === undefined) return false;
  return startOfUtcDay(now) - metricsDayMs > STALE_AFTER_DAYS * DAY_MS;
}

/**
 * Bytes from `startMs` to `endMs`. Volume is per UTC day, so a day that `startMs` cuts in two counts only the share after it,
 * assuming the day's bytes are spread evenly from the day's first metric (`earliestMetricMs` on the first measured day).
 */
function sumBetween(metrics: DatasetMetrics, startMs: number, endMs: number): number {
  const firstDay = startOfUtcDay(startMs);
  let total = 0;
  for (const [dayMs, bytes] of metrics.dailyBytes) {
    if (dayMs < firstDay || dayMs >= endMs) continue;
    if (dayMs !== firstDay) {
      total += bytes;
      continue;
    }
    const dataStart = Math.max(dayMs, metrics.earliestMetricMs ?? dayMs);
    const dayEnd = dayMs + DAY_MS;
    total += startMs <= dataStart ? bytes : (bytes * Math.max(0, dayEnd - startMs)) / (dayEnd - dataStart);
  }
  return total;
}

export type Estimate = {
  uncompressedBytes: number;
  /** Days of held data whose volume was measured. */
  measuredDays: number;
  /** Days of data the Dataset holds. */
  heldDays: number;
  /** Days of volume the daily average is based on. */
  observedDays: number;
  isEstimate: boolean;
};

/** End of the stored size's calculation day, or now when that is unknown or still today. */
export function storedEndMs(metricsDate: string | undefined, now: number): number {
  const metricsDayMs = parseUtcDay(metricsDate);
  return metricsDayMs === undefined ? now : Math.min(now, metricsDayMs + DAY_MS);
}

/**
 * Lake only reports the total stored size, so the uncompressed size is computed for the same data: measured bytes for the held
 * days that were measured, plus the average daily volume for the held days that were not.
 */
export function estimateUncompressed(metrics: DatasetMetrics, held: number, storedEnd: number, now: number): Estimate | undefined {
  const earliest = metrics.earliestMetricMs;
  if (earliest === undefined) return undefined;

  const observedStart = Math.max(earliest, now - METRICS_WINDOW_DAYS * DAY_MS);
  const observedDays = (now - observedStart) / DAY_MS;
  if (observedDays * 24 < MIN_OBSERVED_HOURS) return undefined;
  const dailyAverage = sumBetween(metrics, observedStart, now) / observedDays;

  const measuredStart = Math.max(storedEnd - held * DAY_MS, earliest);
  const measuredDays = Math.min(held, Math.max(0, (storedEnd - measuredStart) / DAY_MS));
  const measuredBytes = measuredDays > 0 ? sumBetween(metrics, measuredStart, storedEnd) : 0;
  const unmeasuredDays = held - measuredDays;

  return {
    uncompressedBytes: measuredBytes + dailyAverage * unmeasuredDays,
    measuredDays,
    heldDays: held,
    observedDays,
    isEstimate: unmeasuredDays * 24 >= MIN_OBSERVED_HOURS,
  };
}

/** Rounded down, so a measured share never reads as more than it is; tenths below 100 days show a gap of a few hours. */
export function formatDays(days: number): string {
  if (days < 1) return `${Math.max(0, Math.round(days * 24))} h`;
  if (days >= 100) return `${Math.floor(days)} d`;
  const tenths = Math.floor(days * 10 + 1e-9) / 10;
  return `${Number.isInteger(tenths) ? tenths : tenths.toFixed(1)} d`;
}

function estimateMessage(estimate: Estimate): string {
  return (
    `Estimated: ${formatDays(estimate.measuredDays)} of the ${formatDays(estimate.heldDays)} of data the Dataset holds were measured; ` +
    `the rest is extrapolated from the average daily volume over ${formatDays(estimate.observedDays)}. ` +
    'Assumes a steady daily volume, so it can be off when volume swings.'
  );
}

export function buildRow(input: RowInput): DatasetRow {
  const { dataset, feeds, groupsWithPack, unknownPackGroups, metrics, oldestDataMs, now } = input;
  const retentionDays = dataset.retentionPeriodInDays;
  const storedBytes = dataset.metrics?.currentSizeBytes;
  const metricsDate = dataset.metrics?.metricsDate;

  const feedGroups = [...new Set(feeds.map((feed) => feed.groupId))].sort();
  const missingGroups = feedGroups.filter((group) => !groupsWithPack.has(group) && !unknownPackGroups.has(group));

  const warnings: RowWarning[] = [];
  if (isStale(metricsDate, now)) {
    const ageDays = Math.floor((startOfUtcDay(now) - (parseUtcDay(metricsDate) ?? now)) / DAY_MS);
    warnings.push({
      kind: 'staleSize',
      message: `Stored size was last calculated on ${metricsDate} (${ageDays} days ago).`,
    });
  }
  const missingGroupsWarning: RowWarning | undefined =
    missingGroups.length > 0
      ? {
          kind: 'missingGroups',
          message: `Worker Groups that feed this Dataset without the Pack: ${missingGroups.join(', ')}. Only the cribl_metrics history (about 30 days) counts their volume, so held days older than that are estimated.`,
        }
      : undefined;

  const daily = metrics
    ? [...metrics.dailyBytes].filter(([dayMs]) => dayMs >= startOfUtcDay(now) - METRICS_WINDOW_DAYS * DAY_MS).sort((a, b) => a[0] - b[0])
    : [];
  const storedEnd = storedEndMs(metricsDate, now);
  const held = retentionDays !== undefined && oldestDataMs !== undefined ? heldDaysFor(oldestDataMs, storedEnd, retentionDays) : undefined;
  const files = input.fileCounts ? filesFor(input.fileCounts, dataset, metrics ?? undefined, held, now) : undefined;
  if (files?.smallFiles) warnings.push({ kind: 'smallFiles', message: smallFilesMessage(files) });

  const base = {
    id: dataset.id,
    format: dataset.format,
    storageLocationId: dataset.storageLocationId ?? dataset.bucketName,
    retentionDays,
    storedBytes,
    metricsDate,
    coverageTargetDays: retentionDays ?? 0,
    feedGroups,
    missingGroups,
    feeds: feeds.map(({ groupId, outputId }) => ({ groupId, outputId })),
    daily,
    projectedStoredBytes: projectStored(storedBytes, held, retentionDays),
    files,
  };
  const noRatio = { ratio: undefined, percentSaved: undefined };

  if (feeds.length === 0) {
    return { ...base, ...noRatio, uncompressedBytes: undefined, coverageDays: undefined, state: 'noFeed', warnings };
  }
  if (metrics === null) {
    return { ...base, ...noRatio, uncompressedBytes: undefined, coverageDays: undefined, state: 'metricsUnavailable', warnings };
  }

  if (storedBytes === undefined || storedBytes <= 0) {
    return { ...base, ...noRatio, uncompressedBytes: undefined, coverageDays: undefined, state: 'noStoredSize', warnings };
  }
  if (retentionDays === undefined || oldestDataMs === undefined) {
    return { ...base, ...noRatio, uncompressedBytes: undefined, coverageDays: undefined, state: 'ageUnknown', warnings };
  }
  const estimate = metrics && held !== undefined ? estimateUncompressed(metrics, held, storedEnd, now) : undefined;
  if (!estimate || estimate.uncompressedBytes <= 0) {
    return { ...base, ...noRatio, uncompressedBytes: undefined, coverageDays: estimate?.measuredDays ?? 0, state: 'waiting', warnings };
  }

  if (estimate.isEstimate) warnings.unshift({ kind: 'estimated', message: estimateMessage(estimate) });
  if (estimate.isEstimate && missingGroupsWarning) warnings.push(missingGroupsWarning);
  if (estimate.uncompressedBytes < storedBytes && !files?.smallFiles) {
    warnings.push({ kind: 'storedExceedsRaw', message: storedExceedsRawMessage(dataset.format) });
  }
  return {
    ...base,
    uncompressedBytes: estimate.uncompressedBytes,
    coverageDays: estimate.measuredDays,
    coverageTargetDays: estimate.heldDays,
    ratio: estimate.uncompressedBytes / storedBytes,
    percentSaved: 1 - storedBytes / estimate.uncompressedBytes,
    state: estimate.isEstimate ? 'estimated' : 'measured',
    warnings,
  };
}

/** Below one held day the growth rate is too noisy to project. */
export function projectStored(storedBytes: number | undefined, held: number | undefined, retentionDays: number | undefined): number | undefined {
  if (storedBytes === undefined || held === undefined || retentionDays === undefined || held < 1) return undefined;
  return held >= retentionDays ? storedBytes : (storedBytes / held) * retentionDays;
}

/** Bytes Stream sent on the last complete UTC day, as the 24-hour volume that goes with a daily file count. */
function lastFullDayBytes(metrics: DatasetMetrics | undefined, now: number): number | undefined {
  return metrics?.dailyBytes.get(startOfUtcDay(now) - DAY_MS);
}

function filesFor(counts: FileCounts, dataset: LakeDataset, metrics: DatasetMetrics | undefined, held: number | undefined, now: number): DatasetFiles {
  return {
    ...fileSizeRow({
      datasetId: dataset.id,
      format: dataset.format,
      events: counts.events,
      files: counts.files,
      streamBytes: lastFullDayBytes(metrics, now),
      storedBytes: dataset.metrics?.currentSizeBytes,
      heldDays: held,
    }),
    ranAt: counts.ranAt,
  };
}

export type Summary = {
  storedBytes: number;
  storedWithRatioBytes: number;
  uncompressedBytes: number;
  ratio: number | undefined;
  percentSaved: number | undefined;
  datasetsWithRatio: number;
  isEstimate: boolean;
  /** Stored size once every Dataset holds its full retention; Datasets without a projection count at their current size. */
  projectedStoredBytes: number;
};

/** Totals over Datasets that have a ratio, so the overall ratio compares like with like. */
export function summarize(rows: DatasetRow[]): Summary {
  let storedWithRatio = 0;
  let uncompressed = 0;
  let datasetsWithRatio = 0;
  let isEstimate = false;
  let storedBytes = 0;
  let projectedStoredBytes = 0;
  for (const row of rows) {
    storedBytes += row.storedBytes ?? 0;
    projectedStoredBytes += row.projectedStoredBytes ?? row.storedBytes ?? 0;
    if (row.ratio === undefined || row.uncompressedBytes === undefined || row.storedBytes === undefined) continue;
    storedWithRatio += row.storedBytes;
    uncompressed += row.uncompressedBytes;
    datasetsWithRatio += 1;
    if (row.state === 'estimated') isEstimate = true;
  }
  return {
    storedBytes,
    storedWithRatioBytes: storedWithRatio,
    uncompressedBytes: uncompressed,
    ratio: storedWithRatio > 0 ? uncompressed / storedWithRatio : undefined,
    percentSaved: uncompressed > 0 ? 1 - storedWithRatio / uncompressed : undefined,
    datasetsWithRatio,
    isEstimate,
    projectedStoredBytes,
  };
}
