import type { LakeOutput } from '../api/types.ts';
import { HISTORY_DUPLICATE_NAMESPACE } from '../config.ts';
import { eventTimeToMs, parseUtcDay } from './dates.ts';

/** One row of the metrics Search: bytes per output, Worker Group, and UTC day. */
export type MetricRow = {
  output?: unknown;
  worker_group?: unknown;
  day?: unknown;
  bytes?: unknown;
  first?: unknown;
  /** Only in cribl_metrics rows. */
  namespace?: unknown;
};

export type OutputRef = {
  groupId: string;
  outputId: string;
  datasetId: string | undefined;
  dynamic: boolean;
};

export type GroupOutputs = {
  groupId: string;
  outputs: LakeOutput[];
};

export type DatasetMetrics = {
  /** Uncompressed bytes per UTC day start (epoch ms). */
  dailyBytes: Map<number, number>;
  earliestMetricMs: number | undefined;
};

export type UnmappedReason = 'unknownOutput' | 'dynamicDataset' | 'invalidRow';

export type UnmappedOutput = {
  groupId: string;
  output: string;
  reason: UnmappedReason;
  bytes: number;
};

export type Attribution = {
  byDataset: Map<string, DatasetMetrics>;
  unmapped: UnmappedOutput[];
};

const KEY_SEPARATOR = '\u0000';
const outputKey = (groupId: string, outputId: string) => `${groupId}${KEY_SEPARATOR}${outputId}`;

/**
 * The `output` dimension on Destination metrics is documented to exist, but its value format is not.
 * Accept both a bare Output ID and a `type:id` form such as `cribl_lake:my_output`.
 */
export function normalizeOutputId(raw: string): string {
  const value = raw.trim();
  const colon = value.indexOf(':');
  return colon === -1 ? value : value.slice(colon + 1);
}

export function buildOutputIndex(groups: GroupOutputs[]): Map<string, OutputRef> {
  const index = new Map<string, OutputRef>();
  for (const { groupId, outputs } of groups) {
    for (const output of outputs) {
      index.set(outputKey(groupId, output.id), {
        groupId,
        outputId: output.id,
        datasetId: output.dynamicDataset ? undefined : output.destPath || output.dataset || undefined,
        dynamic: output.dynamicDataset === true,
      });
    }
  }
  return index;
}

/** Output references that write to each Dataset, grouped by Dataset ID. */
export function feedsByDataset(index: Map<string, OutputRef>): Map<string, OutputRef[]> {
  const feeds = new Map<string, OutputRef[]>();
  for (const ref of index.values()) {
    if (!ref.datasetId) continue;
    const list = feeds.get(ref.datasetId) ?? [];
    list.push(ref);
    feeds.set(ref.datasetId, list);
  }
  return feeds;
}

function toBytes(value: unknown): number | undefined {
  const n = typeof value === 'string' ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : undefined;
}

/**
 * cribl_metrics stores every metric twice: once without a namespace and once under the Data Insights namespace, split by
 * the Source that carried it. Only the Data Insights copy is dropped, so any other namespace still reaches the merge.
 */
export function dropDuplicateCopies(rows: MetricRow[]): MetricRow[] {
  return rows.filter((row) => row.namespace !== HISTORY_DUPLICATE_NAMESPACE);
}

/**
 * The Pack and cribl_metrics measure the same total.out_bytes. Per output, Worker Group, and day the larger value wins, so a day
 * that only one source covers fully (such as the day of Setup) is neither lost nor counted twice. Rows that cannot be keyed pass through.
 */
export function mergeMetricRows(...sources: MetricRow[][]): MetricRow[] {
  const merged = new Map<string, MetricRow>();
  const passthrough: MetricRow[] = [];
  for (const rows of sources) {
    for (const row of rows) {
      const groupId = typeof row.worker_group === 'string' ? row.worker_group : '';
      const output = typeof row.output === 'string' ? normalizeOutputId(row.output) : '';
      const day = typeof row.day === 'string' ? row.day : '';
      if (!groupId || !output || !day) {
        passthrough.push(row);
        continue;
      }
      const key = [groupId, output, day].join(KEY_SEPARATOR);
      const existing = merged.get(key);
      if (!existing) {
        merged.set(key, row);
        continue;
      }
      const firsts = [eventTimeToMs(existing.first), eventTimeToMs(row.first)].filter((ms): ms is number => ms !== undefined);
      merged.set(key, {
        ...existing,
        bytes: Math.max(toBytes(existing.bytes) ?? 0, toBytes(row.bytes) ?? 0),
        first: firsts.length > 0 ? Math.min(...firsts) : existing.first,
      });
    }
  }
  return [...merged.values(), ...passthrough];
}

export function attributeMetrics(rows: MetricRow[], index: Map<string, OutputRef>): Attribution {
  const byDataset = new Map<string, DatasetMetrics>();
  const unmappedTotals = new Map<string, UnmappedOutput>();

  const addUnmapped = (groupId: string, output: string, reason: UnmappedReason, bytes: number) => {
    const key = `${reason}${KEY_SEPARATOR}${outputKey(groupId, output)}`;
    const existing = unmappedTotals.get(key);
    if (existing) existing.bytes += bytes;
    else unmappedTotals.set(key, { groupId, output, reason, bytes });
  };

  for (const row of rows) {
    const groupId = typeof row.worker_group === 'string' ? row.worker_group : '';
    const rawOutput = typeof row.output === 'string' ? row.output : '';
    const bytes = toBytes(row.bytes);
    const dayMs = parseUtcDay(typeof row.day === 'string' ? row.day : undefined);
    if (!groupId || !rawOutput || bytes === undefined || dayMs === undefined) {
      addUnmapped(groupId, rawOutput, 'invalidRow', bytes ?? 0);
      continue;
    }

    const ref = index.get(outputKey(groupId, normalizeOutputId(rawOutput)));
    if (!ref) {
      addUnmapped(groupId, rawOutput, 'unknownOutput', bytes);
      continue;
    }
    if (!ref.datasetId) {
      addUnmapped(groupId, rawOutput, 'dynamicDataset', bytes);
      continue;
    }

    const metrics = byDataset.get(ref.datasetId) ?? { dailyBytes: new Map<number, number>(), earliestMetricMs: undefined };
    metrics.dailyBytes.set(dayMs, (metrics.dailyBytes.get(dayMs) ?? 0) + bytes);
    const firstMs = eventTimeToMs(row.first) ?? dayMs;
    metrics.earliestMetricMs = metrics.earliestMetricMs === undefined ? firstMs : Math.min(metrics.earliestMetricMs, firstMs);
    byDataset.set(ref.datasetId, metrics);
  }

  return { byDataset, unmapped: [...unmappedTotals.values()].sort((a, b) => b.bytes - a.bytes) };
}
