import { LAKE_ID } from '../config.ts';
import { requestJson } from './http.ts';
import type { LakeDataset, ListEnvelope } from './types.ts';

const datasetsPath = `/products/lake/lakes/${encodeURIComponent(LAKE_ID)}/datasets`;

export async function listLakeDatasets(signal?: AbortSignal): Promise<LakeDataset[]> {
  const response = await requestJson<ListEnvelope<LakeDataset>>('GET', `${datasetsPath}?includeMetrics=true`, undefined, signal);
  return response.items ?? [];
}

export type NewLakeDataset = Pick<LakeDataset, 'id' | 'retentionPeriodInDays' | 'format' | 'description'>;

export async function createLakeDataset(dataset: NewLakeDataset): Promise<LakeDataset> {
  const response = await requestJson<ListEnvelope<LakeDataset>>('POST', datasetsPath, dataset);
  return response.items[0];
}
