import { HISTORY_DATASET_ID, METRICS_DATASET_ID, METRICS_QUERY_EARLIEST_DAYS, PACK, SOURCE_METRIC_SUFFIX } from '../config.ts';

const PER_DAY = `| extend day=strftime(_time, '%Y-%m-%d')`;
const SUMS = 'bytes=sum(bytes), first=min(_time)';

/** The metrics Dataset the Pack writes, Cribl Lake Destinations only. Field names are the ones in src/pack/definition.ts. */
export function buildMetricsQuery(): string {
  return [
    `dataset="${METRICS_DATASET_ID}" metric_name="${PACK.metricName}"`,
    `| where output startswith "cribl_lake:"`,
    PER_DAY,
    `| summarize ${SUMS} by output, worker_group, day`,
  ].join('\n');
}

/**
 * Stream's own metrics in cribl_metrics, which also cover the time before Setup. Grouped by namespace as well, because
 * cribl_metrics holds a second copy of every metric under another namespace; see dropDuplicateCopies.
 */
export function buildHistoryQuery(): string {
  return [
    `dataset="${HISTORY_DATASET_ID}"`,
    `| where metric == "${SOURCE_METRIC_SUFFIX}" and output startswith "cribl_lake:" and output != "cribl_lake:${PACK.outputId}"`,
    `| extend bytes=value`,
    PER_DAY,
    `| summarize ${SUMS} by output, worker_group, day, namespace`,
  ].join('\n');
}

/** Events per Cribl Lake Destination in cribl_metrics, for the Diagnostics cross-check against stored events. */
export function buildHistoryEventsQuery(): string {
  return [
    `dataset="${HISTORY_DATASET_ID}"`,
    `| where metric == "total.out_events" and output startswith "cribl_lake:" and output != "cribl_lake:${PACK.outputId}"`,
    `| summarize events=sum(value) by output, worker_group, namespace`,
  ].join('\n');
}

export const METRICS_QUERY_EARLIEST = `-${METRICS_QUERY_EARLIEST_DAYS}d`;
