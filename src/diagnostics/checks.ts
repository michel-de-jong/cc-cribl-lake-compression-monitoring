import { errorMessage } from '../api/http.ts';
import { listLakeDatasets } from '../api/lake.ts';
import { runSearch } from '../api/search.ts';
import { getRouteTable, listInputs, listLakeOutputs } from '../api/stream.ts';
import { getSystemInfo, queryLeaderMetrics } from '../api/system.ts';
import type { LakeDataset } from '../api/types.ts';
import {
  AGE_PROBE_CONCURRENCY,
  LAKE_OUTPUT_PREFIX,
  METRICS_DATASET_ID,
  METRICS_RETENTION_DAYS,
  MIN_CRIBL_VERSION,
  PACK,
  SMALL_FILE_BYTES,
  SOURCE_METRIC_SUFFIX,
} from '../config.ts';
import { readSavedAge } from '../data/datasetAge.ts';
import { saveFileCounts } from '../data/scheduled.ts';
import { loadGroups, type GroupSummary, type LoadProblem } from '../data/monitor.ts';
import { heldDays } from '../domain/age.ts';
import { isHiddenDataset, storedEndMs } from '../domain/coverage.ts';
import {
  alignedWindow,
  bytesByDataset,
  bytesByOutput,
  compareVersions,
  crossCheck,
  eventsByDataset,
  fileSizeRow,
  type FileSizeRow,
} from '../domain/diagnostics.ts';
import { formatBytes, formatPercent } from '../domain/format.ts';
import { buildOutputIndex, normalizeOutputId, type OutputRef } from '../domain/mapping.ts';
import { buildHistoryEventsQuery } from '../domain/query.ts';
import { internalSourceState, routeFilter } from '../pack/definition.ts';

export type CheckStatus = 'pass' | 'warn' | 'fail' | 'info';

export type CheckResult = {
  status: CheckStatus;
  summary: string;
  details: string[];
  raw: unknown;
};

export type CheckContext = {
  datasets: () => Promise<LakeDataset[]>;
  groups: () => Promise<{ groups: GroupSummary[]; problems: LoadProblem[] }>;
};

export type Check = {
  id: string;
  title: string;
  description: string;
  run: (context: CheckContext) => Promise<CheckResult>;
};

const once = <T>(load: () => Promise<T>): (() => Promise<T>) => {
  let promise: Promise<T> | undefined;
  return () => (promise ??= load());
};

export function createContext(): CheckContext {
  return {
    datasets: once(() => listLakeDatasets()),
    groups: once(async () => {
      const problems: LoadProblem[] = [];
      const groups = await loadGroups(problems);
      return { groups, problems };
    }),
  };
}

const outputMetric = SOURCE_METRIC_SUFFIX;
const metricsFilter = `dataset="${METRICS_DATASET_ID}" metric_name="${PACK.metricName}"`;
const lakeOutputsOnly = `| where output startswith "${LAKE_OUTPUT_PREFIX}"`;

const versionCheck: Check = {
  id: 'version',
  title: 'Cribl version',
  description: `The App needs Cribl ${MIN_CRIBL_VERSION} or later.`,
  run: async () => {
    const info = await getSystemInfo();
    const order = compareVersions(info.version, MIN_CRIBL_VERSION);
    if (order === undefined) {
      return { status: 'warn', summary: `Could not read the version (${info.version ?? 'none'}).`, details: [], raw: info };
    }
    return order >= 0
      ? { status: 'pass', summary: `Cribl ${info.version}.`, details: [], raw: info }
      : { status: 'fail', summary: `Cribl ${info.version} is older than ${MIN_CRIBL_VERSION}.`, details: [], raw: info };
  },
};

const datasetsCheck: Check = {
  id: 'datasets',
  title: 'Lake Dataset sizes',
  description: 'Cribl Lake returns a stored size and its calculation date for each Dataset (lake "default").',
  run: async (context) => {
    const all = await context.datasets();
    const visible = all.filter((dataset) => !isHiddenDataset(dataset));
    const withSize = visible.filter((dataset) => dataset.metrics?.currentSizeBytes !== undefined);
    const dates = withSize.map((dataset) => dataset.metrics?.metricsDate ?? '').sort();
    const details = [
      `${all.length} Datasets returned, ${visible.length} shown in the App (internal and the App's metrics Dataset are hidden).`,
      `${withSize.length} have a stored size. Newest size date: ${dates.at(-1) ?? 'none'}, oldest: ${dates[0] ?? 'none'}.`,
      `The metrics Dataset ${METRICS_DATASET_ID} ${all.some((dataset) => dataset.id === METRICS_DATASET_ID) ? 'exists' : 'does not exist yet (Setup creates it)'}.`,
    ];
    const missing = visible.filter((dataset) => dataset.metrics === undefined).map((dataset) => dataset.id);
    if (missing.length > 0) details.push(`Without a stored size: ${missing.join(', ')}.`);
    const sample = all.slice(0, 3).map(({ id, format, retentionPeriodInDays, metrics }) => ({ id, format, retentionPeriodInDays, metrics }));
    if (visible.length === 0) return { status: 'info', summary: 'No user Datasets yet.', details, raw: sample };
    return {
      status: withSize.length === 0 ? 'warn' : 'pass',
      summary: `${withSize.length} of ${visible.length} Datasets have a stored size.`,
      details,
      raw: sample,
    };
  },
};

const destinationsCheck: Check = {
  id: 'destinations',
  title: 'Cribl Lake Destinations',
  description: 'Each Stream Cribl Lake Destination must name the Dataset it writes to, so its bytes can be attributed.',
  run: async (context) => {
    const [{ groups, problems }, datasets] = await Promise.all([context.groups(), context.datasets()]);
    const known = new Set(datasets.map((dataset) => dataset.id));
    const index = buildOutputIndex(groups.map((group) => ({ groupId: group.id, outputs: group.lakeOutputs ?? [] })));
    const refs = [...index.values()];
    const details = refs.map((ref) => {
      const target = ref.dynamic ? 'dynamic Dataset (per event)' : (ref.datasetId ?? 'no Dataset set');
      const unknown = ref.datasetId && !known.has(ref.datasetId) ? ' (not found in Lake)' : '';
      return `${ref.groupId} / ${ref.outputId} → ${target}${unknown}`;
    });
    details.push(...problems.map((problem) => `${problem.scope}: ${problem.message}`));
    const raw = groups.map((group) => ({
      group: group.id,
      outputs: (group.lakeOutputs ?? []).map(({ id, type, destPath, dataset, dynamicDataset, disabled }) => ({ id, type, destPath, dataset, dynamicDataset, disabled })),
    }));
    if (groups.length === 0 && problems.length === 0) {
      return {
        status: 'fail',
        summary: 'The App sees no Stream Worker Groups.',
        details: ['GET /products/stream/groups returned an empty list. If the Workspace has Worker Groups, the App permissions (policies.yml) are filtering them out.'],
        raw,
      };
    }
    if (refs.length === 0) {
      return { status: problems.length > 0 ? 'fail' : 'info', summary: 'No Cribl Lake Destinations found in Stream.', details, raw };
    }
    const unattributable = refs.filter((ref) => ref.dynamic || !ref.datasetId || !known.has(ref.datasetId));
    return {
      status: unattributable.length > 0 || problems.length > 0 ? 'warn' : 'pass',
      summary: `${refs.length} Destinations in ${new Set(refs.map((ref) => ref.groupId)).size} Worker Groups; ${refs.length - unattributable.length} map to a known Dataset.`,
      details,
      raw,
    };
  },
};

const packHealthCheck: Check = {
  id: 'pack',
  title: 'Setup in each Worker Group',
  description: `Where the Pack is installed: the built-in Cribl Internal metrics Source sends to Routes, the App's Route is in the ${PACK.routeTable} routing table, and its Destination exists.`,
  run: async (context) => {
    const { groups } = await context.groups();
    const details: string[] = [];
    const raw: Record<string, unknown> = {};
    let worst: CheckStatus = 'pass';
    const degrade = (status: CheckStatus) => {
      const rank: Record<CheckStatus, number> = { pass: 0, info: 1, warn: 2, fail: 3 };
      if (rank[status] > rank[worst]) worst = status;
    };
    for (const group of groups) {
      const feeds = (group.lakeOutputs?.length ?? 0) > 0;
      if (group.pack === undefined) {
        details.push(`${group.id}: could not read Packs.`);
        degrade('warn');
        continue;
      }
      if (group.pack === null) {
        if (feeds) {
          details.push(`${group.id}: has Cribl Lake Destinations but no Pack. Its bytes are not counted.`);
          degrade('warn');
        }
        continue;
      }
      try {
        const [inputs, table, outputs] = await Promise.all([listInputs(group.id), getRouteTable(group.id, PACK.routeTable), listLakeOutputs(group.id)]);
        const source = internalSourceState(inputs);
        const routeIndex = table.routes.findIndex((route) => route.id === PACK.routeId);
        const route = table.routes[routeIndex];
        const hasOutput = outputs.some((output) => output.id === PACK.outputId);
        raw[group.id] = { source: source.source, route, routeIndex, hasOutput };
        const problems = [
          typeof group.pack.version === 'string' && group.pack.version !== PACK.version && `this App installs Pack ${PACK.version}; run Setup again`,
          source.state !== 'ok' && `Cribl Internal metrics Source: ${source.state}`,
          !route && 'Route missing',
          route?.disabled === true && 'Route disabled',
          route && route.filter !== routeFilter() && 'Route filter differs from this App version; run Setup again',
          routeIndex > 0 && table.routes.slice(0, routeIndex).some((earlier) => earlier.final !== false && earlier.disabled !== true) && 'a final Route above the App’s Route may take the metrics first',
          !hasOutput && 'Destination missing',
        ].filter((problem): problem is string => typeof problem === 'string');
        details.push(`${group.id}: Pack ${group.pack.version ?? ''}, ${problems.length === 0 ? 'Source, Route and Destination in place' : problems.join('; ')}.`);
        if (problems.length > 0) degrade('warn');
      } catch (error) {
        details.push(`${group.id}: ${errorMessage(error)}`);
        degrade('fail');
      }
    }
    const installed = groups.filter((group) => group.pack).length;
    if (installed === 0) return { status: 'info', summary: 'The Pack is not installed in any Worker Group yet.', details, raw };
    return { status: worst, summary: `Installed in ${installed} Worker Groups.`, details, raw };
  },
};

const leaderMetricsCheck: Check = {
  id: 'leaderOutputs',
  title: 'Output names in Stream metrics',
  description: `The Leader's ${outputMetric} metric uses output names that match the Cribl Lake Destinations.`,
  run: async (context) => {
    const [{ groups }, rows] = await Promise.all([
      context.groups(),
      queryLeaderMetrics({
        earliest: '-1h',
        latest: 'now',
        aggs: { aggregations: [`sum("${outputMetric}").as(bytes)`], splitBys: ['output'], cumulative: true },
      }),
    ]);
    const outputs = bytesByOutput(rows, 'bytes');
    const lakeIds = new Set(groups.flatMap((group) => (group.lakeOutputs ?? []).map((output) => output.id)));
    const matched = outputs.filter((row) => row.output.startsWith(LAKE_OUTPUT_PREFIX) && lakeIds.has(normalizeOutputId(row.output)));
    const details = [
      `${outputs.length} outputs reported bytes in the last hour.`,
      `Sample output names: ${outputs.slice(0, 8).map((row) => row.output).join(', ') || 'none'}.`,
      ...matched.map((row) => `${row.output}: ${formatBytes(row.bytes)} in the last hour.`),
    ];
    if (lakeIds.size === 0) return { status: 'info', summary: 'No Cribl Lake Destinations to match.', details, raw: rows.slice(0, 10) };
    return {
      status: matched.length > 0 ? 'pass' : 'warn',
      summary:
        matched.length > 0
          ? `${matched.length} of ${lakeIds.size} Cribl Lake Destinations found in the metric.`
          : 'No Cribl Lake Destination matched the output names. Attribution will fail; share the raw response with the App owner.',
      details,
      raw: rows.slice(0, 10),
    };
  },
};

const leaderRetentionCheck: Check = {
  id: 'leaderRetention',
  title: 'Leader metrics history',
  description: 'How far back the Leader keeps metrics. Only used for the cross-check below, not for the ratio.',
  run: async () => {
    const rows = await queryLeaderMetrics({
      earliest: '-7d',
      latest: 'now',
      aggs: { aggregations: ['min(_time).as(starttime)', 'max(_time).as(endtime)'], cumulative: true },
    });
    const first = rows[0] ?? {};
    const start = Number(first.starttime);
    const end = Number(first.endtime);
    if (!Number.isFinite(start) || !Number.isFinite(end)) return { status: 'info', summary: 'No metrics returned.', details: [], raw: rows };
    const toMs = (value: number) => (value < 1e12 ? value * 1000 : value);
    const hours = (toMs(end) - toMs(start)) / 3_600_000;
    return {
      status: 'info',
      summary: `${hours.toFixed(1)} hours of metrics available.`,
      details: [`From ${new Date(toMs(start)).toISOString()} to ${new Date(toMs(end)).toISOString()}.`],
      raw: rows,
    };
  },
};

const metricsDatasetCheck: Check = {
  id: 'metricsDataset',
  title: 'Metrics Dataset volume',
  description: `Events the Pack wrote to ${METRICS_DATASET_ID} in the last 24 hours, projected over ${METRICS_RETENTION_DAYS} days.`,
  run: async () => {
    const [summary, sample] = await Promise.all([
      runSearch<Record<string, unknown>>({
        query: `${metricsFilter}\n| summarize events=count(), raw_bytes=sum(strlen(_raw)), outputs=dcount(output), groups=dcount(worker_group)`,
        earliest: '-24h',
        latest: 'now',
      }),
      runSearch<Record<string, unknown>>({ query: `${metricsFilter}\n| limit 3`, earliest: '-24h', latest: 'now' }),
    ]);
    const row = summary.events[0] ?? {};
    const events = Number(row.events ?? 0);
    const rawBytes = Number(row.raw_bytes ?? 0);
    if (!events) {
      return {
        status: 'info',
        summary: 'No events in the last 24 hours. Expected before Setup, or within 10 minutes after it.',
        details: [],
        raw: { summary: summary.events, sample: sample.events },
      };
    }
    return {
      status: 'pass',
      summary: `${events.toLocaleString('en-US')} events (${formatBytes(rawBytes)}) in 24 hours, about ${formatBytes(rawBytes * METRICS_RETENTION_DAYS)} raw over ${METRICS_RETENTION_DAYS} days.`,
      details: [`${String(row.outputs ?? '?')} outputs from ${String(row.groups ?? '?')} Worker Groups.`],
      raw: { summary: summary.events, sample: sample.events },
    };
  },
};

const crossCheckCheck: Check = {
  id: 'crossCheck',
  title: 'Pack bytes vs. Leader metrics',
  description:
    'For the same hour, the bytes the Pack recorded per Cribl Lake Destination should match what the Leader reports. Differences under 5% are normal.',
  run: async () => {
    const window = alignedWindow(Date.now(), 60, 15);
    const [packSearch, leaderRows] = await Promise.all([
      runSearch<Record<string, unknown>>({
        query: `${metricsFilter}\n${lakeOutputsOnly}\n| summarize bytes=sum(bytes) by output`,
        earliest: window.startMs / 1000,
        latest: window.endMs / 1000,
      }),
      queryLeaderMetrics({
        earliest: window.startMs,
        latest: window.endMs,
        aggs: { aggregations: [`sum("${outputMetric}").as(bytes)`], splitBys: ['output'], cumulative: true },
      }),
    ]);
    const rows = crossCheck(bytesByOutput(packSearch.events, 'bytes'), bytesByOutput(leaderRows, 'bytes'));
    const range = `${new Date(window.startMs).toISOString()} to ${new Date(window.endMs).toISOString()}`;
    if (rows.length === 0) {
      return { status: 'info', summary: `The Pack recorded nothing between ${range}.`, details: [], raw: { pack: packSearch.events, leader: leaderRows.slice(0, 10) } };
    }
    const off = rows.filter((row) => row.delta === undefined || Math.abs(row.delta) > 0.05);
    return {
      status: off.length === 0 ? 'pass' : 'warn',
      summary: `${rows.length - off.length} of ${rows.length} outputs within 5% (${range}).`,
      details: rows.map(
        (row) =>
          `${row.output}: Pack ${formatBytes(row.packBytes)}, Leader ${formatBytes(row.leaderBytes)}${row.delta === undefined ? '' : ` (${row.delta >= 0 ? '+' : ''}${formatPercent(row.delta)})`}`,
      ),
      raw: { pack: packSearch.events, leader: leaderRows.slice(0, 10) },
    };
  },
};

const EVENT_CHECK_DATASETS = 3;
const EVENT_CHECK_TOLERANCE = 0.1;

const eventCountCheck: Check = {
  id: 'eventCounts',
  title: 'Stream events vs. stored events',
  description: `For the same hour, the events cribl_metrics reports for the busiest ${EVENT_CHECK_DATASETS} Datasets (without its Data Insights copy) should match the events stored in them. Differences under ${EVENT_CHECK_TOLERANCE * 100}% are normal.`,
  run: async (context) => {
    const window = alignedWindow(Date.now(), 60, 15);
    const range = { earliest: window.startMs / 1000, latest: window.endMs / 1000 };
    const { groups } = await context.groups();
    const index = buildOutputIndex(groups.map((group) => ({ groupId: group.id, outputs: group.lakeOutputs ?? [] })));
    const metrics = await runSearch<Record<string, unknown>>({ query: buildHistoryEventsQuery(), ...range });
    const busiest = eventsByDataset(metrics.events, index)
      .filter((entry) => entry.events > 0)
      .slice(0, EVENT_CHECK_DATASETS);
    const hour = `${new Date(window.startMs).toISOString()} to ${new Date(window.endMs).toISOString()}`;
    if (busiest.length === 0) {
      return { status: 'info', summary: `cribl_metrics reports no events for Cribl Lake Destinations between ${hour}.`, details: [], raw: metrics.events.slice(0, 20) };
    }
    const stored = await Promise.all(
      busiest.map(async (entry) => {
        const result = await runSearch<Record<string, unknown>>({ query: `dataset=${JSON.stringify(entry.datasetId)}\n| summarize events=count()`, ...range });
        return Number(result.events[0]?.events ?? 0);
      }),
    );
    const compared = busiest.map((entry, i) => ({ ...entry, stored: stored[i], delta: stored[i] > 0 ? (entry.events - stored[i]) / stored[i] : undefined }));
    const off = compared.filter((entry) => entry.delta === undefined || Math.abs(entry.delta) > EVENT_CHECK_TOLERANCE);
    return {
      status: off.length === 0 ? 'pass' : 'warn',
      summary: `${compared.length - off.length} of ${compared.length} Datasets within ${EVENT_CHECK_TOLERANCE * 100}% (${hour}).`,
      details: compared.map(
        (entry) =>
          `${entry.datasetId}: Stream ${entry.events.toLocaleString('en-US')} events, stored ${entry.stored.toLocaleString('en-US')}` +
          `${entry.delta === undefined ? '' : ` (${entry.delta >= 0 ? '+' : ''}${formatPercent(entry.delta)})`}; Data Insights copy (ignored) ${entry.duplicateEvents.toLocaleString('en-US')}.`,
      ),
      raw: { metrics: metrics.events.slice(0, 20), compared },
    };
  },
};

export const CHECKS: Check[] = [
  versionCheck,
  datasetsCheck,
  destinationsCheck,
  packHealthCheck,
  leaderMetricsCheck,
  leaderRetentionCheck,
  metricsDatasetCheck,
  crossCheckCheck,
  eventCountCheck,
];

const formatCount = (value: number | undefined) => (value === undefined ? '?' : Math.round(value).toLocaleString('en-US'));

/**
 * Files and events each Dataset received in the last 24 hours, with the average data per file. One Search per Dataset, so it
 * runs only on request.
 */
export async function runFileSizeCheck(context: CheckContext): Promise<CheckResult> {
  const now = Date.now();
  const [{ groups }, all] = await Promise.all([context.groups(), context.datasets()]);
  const datasets = all.filter((dataset) => !isHiddenDataset(dataset) && (dataset.metrics?.currentSizeBytes ?? 0) > 0);
  if (datasets.length === 0) return { status: 'info', summary: 'No Datasets with stored data.', details: [], raw: [] };

  const index = buildOutputIndex(groups.map((group) => ({ groupId: group.id, outputs: group.lakeOutputs ?? [] })));
  const sent = await runSearch<Record<string, unknown>>({
    query: `${metricsFilter}\n${lakeOutputsOnly}\n| summarize bytes=sum(bytes) by output, worker_group`,
    earliest: '-24h',
    latest: 'now',
  }).then(
    (result) => bytesByDataset(result.events, index),
    () => new Map<string, number>(),
  );

  const queue = [...datasets];
  const rows: FileSizeRow[] = [];
  const failures: string[] = [];
  const worker = async () => {
    for (let dataset = queue.shift(); dataset; dataset = queue.shift()) {
      try {
        const [counts, oldestMs] = await Promise.all([
          runSearch<Record<string, unknown>>({
            query: `dataset=${JSON.stringify(dataset.id)}\n| summarize events=count(), files=dcount(source)`,
            earliest: '-24h',
            latest: 'now',
          }),
          dataset.retentionPeriodInDays === undefined
            ? undefined
            : readSavedAge({ id: dataset.id, retentionDays: dataset.retentionPeriodInDays }),
        ]);
        const row = counts.events[0] ?? {};
        rows.push(
          fileSizeRow({
            datasetId: dataset.id,
            format: dataset.format,
            events: Number(row.events ?? 0),
            files: Number(row.files ?? 0),
            streamBytes: sent.get(dataset.id),
            storedBytes: dataset.metrics?.currentSizeBytes,
            heldDays:
              oldestMs === undefined || dataset.retentionPeriodInDays === undefined
                ? undefined
                : heldDays(oldestMs, storedEndMs(dataset.metrics?.metricsDate, now), dataset.retentionPeriodInDays),
          }),
        );
      } catch (error) {
        failures.push(`${dataset.id}: ${errorMessage(error)}`);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(AGE_PROBE_CONCURRENCY, datasets.length) }, worker));

  const withFiles = rows.filter((row) => row.files > 0).sort((a, b) => a.datasetId.localeCompare(b.datasetId));
  const small = withFiles.filter((row) => row.smallFiles);
  const details = withFiles.map((row) => {
    const sizes = [
      row.sentBytesPerFile !== undefined && `${formatBytes(row.sentBytesPerFile)} sent`,
      row.storedBytesPerFile !== undefined && `about ${formatBytes(row.storedBytesPerFile)} stored`,
    ].filter((part): part is string => typeof part === 'string');
    return (
      `${row.datasetId} (${row.format ?? 'unknown format'}): ${formatCount(row.files)} files per day, ${formatCount(row.eventsPerFile)} events per file` +
      `${sizes.length > 0 ? `, ${sizes.join(' and ')} per file` : ''}${row.smallFiles ? '. Small files.' : '.'}`
    );
  });
  const quiet = rows.filter((row) => row.files === 0).map((row) => row.datasetId);
  if (quiet.length > 0) details.push(`No data in the last 24 hours: ${quiet.sort().join(', ')}.`);
  details.push(...failures);
  if (rows.length > 0) {
    try {
      await saveFileCounts(now, rows);
      details.push('Saved for the Overview, which flags small files from these counts until a newer count replaces them.');
    } catch (error) {
      details.push(`Could not save the counts for the Overview: ${errorMessage(error)}`);
    }
  }
  if (small.length > 0) {
    details.push(
      `Files under ${formatBytes(SMALL_FILE_BYTES)} are dominated by per-file overhead. Raise Max file open time and Max file idle time on the Cribl Lake Destinations of these Datasets to write fewer, larger files.`,
    );
  }
  return {
    status: failures.length > 0 && withFiles.length === 0 ? 'fail' : small.length > 0 ? 'warn' : 'pass',
    summary:
      withFiles.length === 0
        ? 'No files written in the last 24 hours.'
        : `${small.length} of ${withFiles.length} Datasets write small files (under ${formatBytes(SMALL_FILE_BYTES)} per file).`,
    details,
    raw: rows,
  };
}

export const SAMPLE_RATE = 0.001;

/**
 * Estimates the raw event bytes stored in a Dataset over the last 24 hours from a sampled Search and compares them with the
 * bytes Stream counted for that Dataset. Shows how far "uncompressed" (Stream's count) is from the event text, which matters
 * most for Parquet Datasets.
 */
export async function runSampledSizeCheck(datasetId: string, feeds: OutputRef[]): Promise<CheckResult> {
  const quotedDataset = JSON.stringify(datasetId);
  const [sampled, counted] = await Promise.all([
    runSearch<Record<string, unknown>>({
      query: `dataset=${quotedDataset}\n| summarize events=count(), raw_bytes=sum(strlen(_raw))`,
      earliest: '-24h',
      latest: 'now',
      sampleRate: SAMPLE_RATE,
    }),
    runSearch<Record<string, unknown>>({
      query: `${metricsFilter}\n| summarize bytes=sum(bytes) by output, worker_group`,
      earliest: '-24h',
      latest: 'now',
    }),
  ]);
  const row = sampled.events[0] ?? {};
  const estimatedRaw = Number(row.raw_bytes ?? 0) / SAMPLE_RATE;
  const wanted = new Set(feeds.map((feed) => `${feed.groupId}\u0000${feed.outputId}`));
  const streamBytes = counted.events
    .filter((entry) => typeof entry.output === 'string' && wanted.has(`${String(entry.worker_group)}\u0000${normalizeOutputId(entry.output)}`))
    .reduce((total, entry) => total + (Number(entry.bytes) || 0), 0);
  const raw = { sampled: sampled.events, counted: counted.events };
  if (!estimatedRaw || !streamBytes) {
    return {
      status: 'info',
      summary: 'Not enough data in the last 24 hours to compare.',
      details: [`Sampled events: ${String(row.events ?? 0)}. Stream bytes for this Dataset: ${formatBytes(streamBytes)}.`],
      raw,
    };
  }
  const delta = (streamBytes - estimatedRaw) / estimatedRaw;
  return {
    status: Math.abs(delta) <= 0.25 ? 'pass' : 'warn',
    summary: `Stream counted ${formatBytes(streamBytes)}; sampled event text is about ${formatBytes(estimatedRaw)} (${delta >= 0 ? '+' : ''}${formatPercent(delta)}).`,
    details: [
      `Estimate from a ${SAMPLE_RATE * 100}% sample (${String(row.events ?? 0)} events), so expect noise for small Datasets.`,
      'A large positive difference means Stream counts more than the event text (for example, fields outside _raw). The ratio uses Stream\u2019s count.',
    ],
    raw,
  };
}
