import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { LakeDataset } from '../api/types.ts';
import { buildRow, estimateUncompressed, formatDays, isHiddenDataset, isStale, projectStored, storedEndMs, summarize, type RowInput } from './coverage.ts';
import { DAY_MS, parseUtcDay } from './dates.ts';
import type { DatasetMetrics, OutputRef } from './mapping.ts';

const NOW = Date.UTC(2026, 11, 9, 12, 0, 0);
const HOUR_MS = 3_600_000;
const day = (iso: string) => parseUtcDay(iso)!;

function dataset(overrides: Partial<LakeDataset> = {}): LakeDataset {
  return {
    id: 'web_logs',
    format: 'json',
    retentionPeriodInDays: 30,
    storageLocationId: 'default',
    metrics: { currentSizeBytes: 1_000, metricsDate: '2026-12-08' },
    ...overrides,
  };
}

const feed = (groupId = 'wg1', outputId = 'lake_out'): OutputRef => ({ groupId, outputId, datasetId: 'web_logs', dynamic: false });

/** Uncompressed bytes on every day from `first` to `last` inclusive. */
function dailyMetrics(first: string, last: string, bytesPerDay: number, earliestMetricMs = day(first)): DatasetMetrics {
  const dailyBytes = new Map<number, number>();
  for (let ms = day(first); ms <= day(last); ms += DAY_MS) dailyBytes.set(ms, bytesPerDay);
  return { dailyBytes, earliestMetricMs };
}

function input(overrides: Partial<RowInput> = {}): RowInput {
  return {
    dataset: dataset(),
    feeds: [feed()],
    groupsWithPack: new Set(['wg1']),
    unknownPackGroups: new Set(),
    metrics: dailyMetrics('2026-11-09', '2026-12-08', 100),
    oldestDataMs: day('2026-11-09'),
    now: NOW,
    ...overrides,
  };
}

describe('estimateUncompressed', () => {
  it('extrapolates half a day of volume to a 360-day Dataset instead of comparing it with a year of stored data', () => {
    const estimate = estimateUncompressed(dailyMetrics('2026-12-09', '2026-12-09', 500), 360, NOW, NOW)!;
    assert.equal(estimate.observedDays, 0.5);
    assert.equal(estimate.measuredDays, 0.5);
    assert.equal(estimate.heldDays, 360);
    assert.equal(estimate.uncompressedBytes, 500 + 1_000 * 359.5);
    assert.equal(estimate.isEstimate, true);
  });

  it('is exact when the measured days cover all held data', () => {
    const estimate = estimateUncompressed(dailyMetrics('2026-11-09', '2026-12-08', 100), 30, storedEndMs('2026-12-08', NOW), NOW)!;
    assert.equal(estimate.measuredDays, 30);
    assert.equal(estimate.uncompressedBytes, 3_000);
    assert.equal(estimate.isEstimate, false);
  });

  it('counts only the share of a day after the oldest held data', () => {
    const held = 9.5;
    const estimate = estimateUncompressed(dailyMetrics('2026-11-28', '2026-12-08', 100), held, storedEndMs('2026-12-08', NOW), NOW)!;
    assert.equal(estimate.uncompressedBytes, 950);
    assert.equal(estimate.isEstimate, false);
  });

  it('counts a first measured day in full when collection started during that day', () => {
    const metrics = dailyMetrics('2026-12-09', '2026-12-09', 600, NOW - 6 * HOUR_MS);
    const estimate = estimateUncompressed(metrics, 30, NOW, NOW)!;
    assert.equal(estimate.measuredDays, 0.25);
    assert.equal(estimate.uncompressedBytes, 600 + 2_400 * 29.75);
  });

  it('needs at least an hour of volume', () => {
    const metrics = dailyMetrics('2026-12-09', '2026-12-09', 10, NOW - 0.5 * HOUR_MS);
    assert.equal(estimateUncompressed(metrics, 30, NOW, NOW), undefined);
  });
});

describe('formatDays', () => {
  it('shows hours below one day, tenths below 100 days, and whole days above, always rounded down', () => {
    assert.equal(formatDays(0.5), '12 h');
    assert.equal(formatDays(10.99), '10.9 d');
    assert.equal(formatDays(29), '29 d');
    assert.equal(formatDays(29.28), '29.2 d');
    assert.equal(formatDays(364.9), '364 d');
  });
});

describe('isStale', () => {
  it('flags a stored size older than 2 days', () => {
    assert.equal(isStale('2026-12-07', NOW), false);
    assert.equal(isStale('2026-12-06', NOW), true);
    assert.equal(isStale(undefined, NOW), false);
  });
});

describe('buildRow states', () => {
  it('Measured: every held day was measured', () => {
    const row = buildRow(input());
    assert.equal(row.state, 'measured');
    assert.deepEqual(row.warnings, []);
    assert.equal(row.uncompressedBytes, 3_000);
    assert.equal(row.ratio, 3);
    assert.ok(Math.abs(row.percentSaved! - 2 / 3) < 1e-9);
    assert.equal(row.coverageDays, 30);
    assert.equal(row.coverageTargetDays, 30);
  });

  it('Estimated: a ratio above 1 after half a day, with the disclaimer as a warning', () => {
    const row = buildRow(
      input({
        dataset: dataset({ retentionPeriodInDays: 360, metrics: { currentSizeBytes: 36_000, metricsDate: '2026-12-09' } }),
        metrics: dailyMetrics('2026-12-09', '2026-12-09', 500),
        oldestDataMs: day('2025-01-01'),
      }),
    );
    assert.equal(row.state, 'estimated');
    assert.ok(Math.abs(row.ratio! - 360_000 / 36_000) < 0.001);
    assert.deepEqual(row.warnings.map((w) => w.kind), ['estimated']);
    assert.match(row.warnings[0].message, /12 h of the 360 d of data the Dataset holds were measured/);
    assert.match(row.warnings[0].message, /steady daily volume/);
  });

  it('explains a ratio below 1:1 with the small-file cause, worded for Parquet', () => {
    const row = buildRow(input({ dataset: dataset({ format: 'parquet', metrics: { currentSizeBytes: 3_750, metricsDate: '2026-12-08' } }) }));
    assert.equal(row.state, 'measured');
    assert.ok(row.ratio! < 1);
    assert.deepEqual(row.warnings.map((w) => w.kind), ['storedExceedsRaw']);
    assert.match(row.warnings[0].message, /schema, column statistics, and footer/);
    assert.match(row.warnings[0].message, /Max file open time/);
  });

  it('Measured: a Dataset younger than its retention whose whole life was measured', () => {
    const row = buildRow(
      input({
        dataset: dataset({ retentionPeriodInDays: 360 }),
        metrics: dailyMetrics('2026-11-29', '2026-12-09', 100),
        oldestDataMs: day('2026-11-29'),
      }),
    );
    assert.equal(row.state, 'measured');
    assert.equal(row.coverageTargetDays, 10);
    assert.equal(row.uncompressedBytes, 1_000);
  });

  it('Estimated when the stored size predates the first measured day', () => {
    const row = buildRow(input({ metrics: dailyMetrics('2026-12-09', '2026-12-09', 500) }));
    assert.equal(row.state, 'estimated');
    assert.equal(row.coverageDays, 0);
    assert.equal(row.uncompressedBytes, 30_000);
  });

  it('Waiting when the Dataset started after its stored size was calculated', () => {
    const row = buildRow(input({ metrics: dailyMetrics('2026-12-09', '2026-12-09', 500), oldestDataMs: day('2026-12-09') }));
    assert.equal(row.state, 'waiting');
    assert.equal(row.ratio, undefined);
  });

  it('Age unknown: no ratio without the Dataset age', () => {
    const row = buildRow(input({ oldestDataMs: undefined }));
    assert.equal(row.state, 'ageUnknown');
    assert.equal(row.ratio, undefined);
  });

  it('names the groups without the Pack, but warns only when the history leaves held days estimated', () => {
    const covered = buildRow(input({ feeds: [feed('wg1'), feed('wg2', 'other_out')] }));
    assert.deepEqual(covered.missingGroups, ['wg2']);
    assert.deepEqual(covered.warnings, []);

    const longer = buildRow(
      input({
        dataset: dataset({ retentionPeriodInDays: 90 }),
        feeds: [feed('wg1'), feed('wg2', 'other_out')],
        oldestDataMs: day('2026-09-10'),
      }),
    );
    assert.equal(longer.state, 'estimated');
    assert.deepEqual(longer.warnings.map((w) => w.kind), ['estimated', 'missingGroups']);
    assert.match(longer.warnings[1].message, /wg2/);
  });

  it('does not count groups whose Pack list could not be read as missing', () => {
    const row = buildRow(input({ feeds: [feed('wg1'), feed('wg2')], unknownPackGroups: new Set(['wg2']) }));
    assert.deepEqual(row.missingGroups, []);
    assert.deepEqual(row.warnings, []);
  });

  it('Stale size: ratio with a warning', () => {
    const row = buildRow(
      input({
        dataset: dataset({ metrics: { currentSizeBytes: 1_000, metricsDate: '2026-12-01' } }),
        metrics: dailyMetrics('2026-11-02', '2026-12-01', 100),
        oldestDataMs: day('2026-10-01'),
      }),
    );
    assert.equal(row.state, 'measured');
    assert.deepEqual(row.warnings.map((w) => w.kind), ['staleSize']);
    assert.match(row.warnings[0].message, /2026-12-01 \(8 days ago\)/);
    assert.equal(row.ratio, 3);
  });

  it('Waiting for data: an output maps to the Dataset but nothing was measured', () => {
    const row = buildRow(input({ metrics: undefined }));
    assert.equal(row.state, 'waiting');
    assert.equal(row.ratio, undefined);
    assert.equal(row.storedBytes, 1_000);
  });

  it('No Stream feed: no output maps to the Dataset', () => {
    const row = buildRow(input({ feeds: [] }));
    assert.equal(row.state, 'noFeed');
    assert.equal(row.ratio, undefined);
  });

  it('No stored size: Lake returned no metrics', () => {
    const row = buildRow(input({ dataset: dataset({ metrics: undefined }) }));
    assert.equal(row.state, 'noStoredSize');
    assert.equal(row.ratio, undefined);
  });

  it('Metrics unavailable: every volume Search failed', () => {
    const row = buildRow(input({ metrics: null }));
    assert.equal(row.state, 'metricsUnavailable');
    assert.equal(row.ratio, undefined);
  });
});

describe('isHiddenDataset', () => {
  it('hides internal Datasets, the metrics Dataset, and Datasets being deleted', () => {
    assert.equal(isHiddenDataset(dataset({ id: 'cribl_logs' })), true);
    assert.equal(isHiddenDataset(dataset({ id: 'cc_lake_compression_metrics' })), true);
    assert.equal(isHiddenDataset(dataset({ deletionStartedAt: 1 })), true);
    assert.equal(isHiddenDataset(dataset()), false);
  });
});

describe('summarize', () => {
  it('computes the overall ratio only over Datasets that have a ratio, and flags estimates', () => {
    const measured = buildRow(input());
    const estimated = buildRow(input({ dataset: dataset({ id: 'b' }), metrics: dailyMetrics('2026-12-09', '2026-12-09', 500) }));
    const noFeed = buildRow(input({ dataset: dataset({ id: 'c', metrics: { currentSizeBytes: 5_000, metricsDate: '2026-12-08' } }), feeds: [] }));
    const summary = summarize([measured, estimated, noFeed]);
    assert.equal(summary.storedBytes, 7_000);
    assert.equal(summary.uncompressedBytes, 33_000);
    assert.equal(summary.ratio, 16.5);
    assert.equal(summary.datasetsWithRatio, 2);
    assert.equal(summary.isEstimate, true);
  });

  it('has no ratio when nothing can be computed', () => {
    assert.equal(summarize([]).ratio, undefined);
  });
});

describe('projection', () => {
  it('scales the stored size from the held days to the full retention', () => {
    assert.equal(projectStored(1_000, 10, 30), 3_000);
    assert.equal(projectStored(1_000, 30, 30), 1_000);
    assert.equal(projectStored(1_000, 0.5, 30), undefined);
    assert.equal(projectStored(1_000, undefined, 30), undefined);
  });

  it('adds the projection to rows and the summary', () => {
    const young = buildRow(input({ oldestDataMs: day('2026-11-29'), metrics: dailyMetrics('2026-11-29', '2026-12-08', 100) }));
    const full = buildRow(input());
    assert.equal(young.projectedStoredBytes, 3_000);
    assert.equal(full.projectedStoredBytes, 1_000);
    assert.equal(summarize([young, full]).projectedStoredBytes, 4_000);
  });
});

describe('small files', () => {
  const parquet = dataset({ format: 'parquet', metrics: { currentSizeBytes: 50_000_000, metricsDate: '2026-12-08' } });

  it('flags small files with the numbers and the Destination settings, instead of the generic below-1:1 note', () => {
    const row = buildRow(
      input({
        dataset: parquet,
        metrics: dailyMetrics('2026-11-09', '2026-12-08', 1_000_000),
        fileCounts: { files: 1_824, bytes: 300_000_000, ranAt: NOW - HOUR_MS },
      }),
    );
    assert.equal(row.files?.smallFiles, true);
    assert.equal(row.files?.sentBytesPerFile, 1_000_000 / 1_824);
    assert.equal(row.files?.storedBytesPerFile, 300_000_000 / 1_824);
    assert.equal(row.files?.storedIsEstimate, false);
    const kinds = row.warnings.map((w) => w.kind);
    assert.ok(kinds.includes('smallFiles'));
    assert.ok(!kinds.includes('storedExceedsRaw'));
    assert.match(row.warnings.find((w) => w.kind === 'smallFiles')!.message, /1,824 files per day.*Max file open time/);
  });

  it('keeps large files quiet', () => {
    const row = buildRow(input({ metrics: dailyMetrics('2026-11-09', '2026-12-08', 10_000_000_000), fileCounts: { files: 24, bytes: undefined, ranAt: NOW } }));
    assert.equal(row.files?.smallFiles, false);
    assert.ok(!row.warnings.some((w) => w.kind === 'smallFiles'));
  });
});

describe('daily volume', () => {
  it('keeps the days in the metrics window, oldest first', () => {
    const metrics = dailyMetrics('2026-08-01', '2026-12-08', 100);
    const row = buildRow(input({ metrics }));
    assert.equal(row.daily[0][0], day('2026-09-10'));
    assert.equal(row.daily.at(-1)?.[0], day('2026-12-08'));
    assert.ok(row.daily.every(([dayMs], i) => i === 0 || dayMs > row.daily[i - 1][0]));
  });
});
