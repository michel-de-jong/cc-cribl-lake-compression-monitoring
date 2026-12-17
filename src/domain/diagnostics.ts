import { HISTORY_DUPLICATE_NAMESPACE, SMALL_FILE_BYTES } from '../config.ts';
import { formatBytes } from './format.ts';
import { normalizeOutputId, type OutputRef } from './mapping.ts';

/** Compares dotted numeric versions such as 4.20.3 or 4.21.1-abc123. Returns undefined if either is unparseable. */
export function compareVersions(left: string | undefined, right: string): number | undefined {
  const parse = (version: string | undefined) => {
    const match = version?.match(/^(\d+)\.(\d+)(?:\.(\d+))?/);
    return match ? [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)] : undefined;
  };
  const a = parse(left);
  const b = parse(right);
  if (!a || !b) return undefined;
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

export type BytesByOutput = { output: string; bytes: number };

export type CrossCheckRow = {
  output: string;
  packBytes: number;
  leaderBytes: number;
  /** (pack - leader) / leader; undefined when the Leader reports 0 */
  delta: number | undefined;
};

const toNumber = (value: unknown) => (typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN);

export function bytesByOutput(rows: Record<string, unknown>[], bytesField: string): BytesByOutput[] {
  const totals = new Map<string, number>();
  for (const row of rows) {
    const bytes = toNumber(row[bytesField]);
    if (typeof row.output !== 'string' || !Number.isFinite(bytes)) continue;
    totals.set(row.output, (totals.get(row.output) ?? 0) + bytes);
  }
  return [...totals].map(([output, bytes]) => ({ output, bytes }));
}

/** Joins per-output byte totals from the Pack and the Leader. Only outputs the Pack recorded are compared. */
export function crossCheck(pack: BytesByOutput[], leader: BytesByOutput[]): CrossCheckRow[] {
  const leaderByOutput = new Map(leader.map((row) => [row.output, row.bytes]));
  return pack
    .map((row) => {
      const leaderBytes = leaderByOutput.get(row.output) ?? 0;
      return {
        output: row.output,
        packBytes: row.bytes,
        leaderBytes,
        delta: leaderBytes > 0 ? (row.bytes - leaderBytes) / leaderBytes : undefined,
      };
    })
    .sort((a, b) => b.leaderBytes - a.leaderBytes);
}

/** Aligns a window of `minutes` that ends `lagMinutes` ago to 5-minute boundaries, so both sides cover the same rollup buckets. */
export function alignedWindow(now: number, minutes: number, lagMinutes: number): { startMs: number; endMs: number } {
  const bucket = 5 * 60_000;
  const endMs = Math.floor((now - lagMinutes * 60_000) / bucket) * bucket;
  return { startMs: endMs - minutes * 60_000, endMs };
}

/** Sums bytes per Dataset for rows with `output` and `worker_group`. */
export function bytesByDataset(rows: Record<string, unknown>[], index: ReadonlyMap<string, OutputRef>): Map<string, number> {
  const refs = [...index.values()];
  const totals = new Map<string, number>();
  for (const row of rows) {
    const bytes = toNumber(row.bytes);
    if (typeof row.output !== 'string' || typeof row.worker_group !== 'string' || !Number.isFinite(bytes)) continue;
    const outputId = normalizeOutputId(row.output);
    const ref = refs.find((candidate) => candidate.groupId === row.worker_group && candidate.outputId === outputId);
    if (ref?.datasetId) totals.set(ref.datasetId, (totals.get(ref.datasetId) ?? 0) + bytes);
  }
  return totals;
}

export type FileSizeInput = {
  datasetId: string;
  format: string | undefined;
  /** Files written in the last 24 hours. */
  files: number;
  /** Stored bytes of those files, when listed. */
  fileBytes: number | undefined;
  /** Bytes Stream sent to the Dataset in the same 24 hours, when known. */
  streamBytes: number | undefined;
  /** With `heldDays`, estimates the stored bytes per file when `fileBytes` is unknown. */
  storedBytes: number | undefined;
  /** Days of data the Dataset holds, when known. */
  heldDays: number | undefined;
};

export type FileSizeRow = FileSizeInput & {
  sentBytesPerFile: number | undefined;
  /** Average stored bytes per file. */
  storedBytesPerFile: number | undefined;
  /** The stored bytes per file assume the last 24 hours are typical of the held days. */
  storedIsEstimate: boolean;
  smallFiles: boolean;
};

export function fileSizeRow(input: FileSizeInput): FileSizeRow {
  const { files, fileBytes, streamBytes, storedBytes, heldDays } = input;
  const perFile = (value: number | undefined) => (value !== undefined && files > 0 ? value / files : undefined);
  const storedPerDay = storedBytes !== undefined && heldDays !== undefined && heldDays >= 1 ? storedBytes / heldDays : undefined;
  const sentBytesPerFile = perFile(streamBytes);
  const listedBytesPerFile = perFile(fileBytes);
  const storedBytesPerFile = listedBytesPerFile ?? perFile(storedPerDay);
  const sizePerFile = sentBytesPerFile ?? storedBytesPerFile;
  return {
    ...input,
    sentBytesPerFile,
    storedBytesPerFile,
    storedIsEstimate: listedBytesPerFile === undefined && storedBytesPerFile !== undefined,
    smallFiles: sizePerFile !== undefined && sizePerFile < SMALL_FILE_BYTES,
  };
}

/** Sizes per file for messages, such as `4.4 KB sent` and `about 1.2 KB stored`. */
export function fileSizeParts(row: FileSizeRow): string[] {
  return [
    row.sentBytesPerFile !== undefined && `${formatBytes(row.sentBytesPerFile)} sent`,
    row.storedBytesPerFile !== undefined && `${row.storedIsEstimate ? 'about ' : ''}${formatBytes(row.storedBytesPerFile)} stored`,
  ].filter((part): part is string => typeof part === 'string');
}

export type DatasetEvents = { datasetId: string; events: number; duplicateEvents: number };

/** Sums cribl_metrics total.out_events per Dataset, keeping the Data Insights copy apart so the check can show it. */
export function eventsByDataset(rows: Record<string, unknown>[], index: ReadonlyMap<string, OutputRef>): DatasetEvents[] {
  const refs = [...index.values()];
  const totals = new Map<string, DatasetEvents>();
  for (const row of rows) {
    const events = toNumber(row.events);
    if (typeof row.output !== 'string' || typeof row.worker_group !== 'string' || !Number.isFinite(events)) continue;
    const outputId = normalizeOutputId(row.output);
    const ref = refs.find((candidate) => candidate.groupId === row.worker_group && candidate.outputId === outputId);
    if (!ref?.datasetId) continue;
    const entry = totals.get(ref.datasetId) ?? { datasetId: ref.datasetId, events: 0, duplicateEvents: 0 };
    if (row.namespace === HISTORY_DUPLICATE_NAMESPACE) entry.duplicateEvents += events;
    else entry.events += events;
    totals.set(ref.datasetId, entry);
  }
  return [...totals.values()].sort((a, b) => b.events - a.events);
}
