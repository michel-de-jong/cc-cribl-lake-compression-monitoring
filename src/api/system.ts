import { requestJson } from './http.ts';
import type { ListEnvelope, SystemInfo } from './types.ts';

export async function getSystemInfo(signal?: AbortSignal): Promise<SystemInfo> {
  const response = await requestJson<ListEnvelope<SystemInfo>>('GET', '/system/info', undefined, signal);
  return response.items[0];
}

/** SystemMetricsQueryRequest */
export type MetricsQuery = {
  earliest: string | number;
  latest: string | number;
  where?: string;
  alwaysBounds?: boolean;
  aggs: { aggregations: string[]; splitBys?: string[]; cumulative: true };
};

export type MetricsQueryRow = Record<string, unknown>;

export async function queryLeaderMetrics(query: MetricsQuery, signal?: AbortSignal): Promise<MetricsQueryRow[]> {
  const response = await requestJson<{ results?: MetricsQueryRow[] }>('POST', '/system/metrics/query', query, signal);
  return response.results ?? [];
}
