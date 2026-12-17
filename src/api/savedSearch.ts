import { SEARCH_GROUP } from '../config.ts';
import { requestJson } from './http.ts';
import type { PackCreateBody } from './stream.ts';
import type { ListEnvelope, PackInfo } from './types.ts';

/** Saved searches inside the Search Pack `packId`, or outside every Pack without one. */
const savedPath = (packId: string | undefined) => `/m/${SEARCH_GROUP}${packId === undefined ? '' : `/p/${encodeURIComponent(packId)}`}/search/saved`;
const packsPath = `/m/${SEARCH_GROUP}/packs`;

/** SavedQuery (subset). Only fields from the bundled OpenAPI schema. */
export type SavedSearch = {
  id: string;
  name: string;
  description?: string;
  query: string;
  earliest: string;
  latest: string;
  isPrivate?: boolean;
  sampleRate?: number;
  schedule?: {
    enabled: boolean;
    cronSchedule: string;
    tz?: string;
    keepLastN?: number;
  };
};

export async function listSavedSearches(packId: string | undefined, signal?: AbortSignal): Promise<SavedSearch[]> {
  const response = await requestJson<{ items?: SavedSearch[] }>('GET', savedPath(packId), undefined, signal);
  return response?.items ?? [];
}

export async function createSavedSearch(saved: SavedSearch, packId: string | undefined, signal?: AbortSignal): Promise<void> {
  await requestJson('POST', savedPath(packId), saved, signal);
}

export async function updateSavedSearch(saved: SavedSearch, packId: string | undefined, signal?: AbortSignal): Promise<void> {
  await requestJson('PATCH', `${savedPath(packId)}/${encodeURIComponent(saved.id)}`, saved, signal);
}

export async function deleteSavedSearch(id: string, packId: string | undefined, signal?: AbortSignal): Promise<void> {
  await requestJson('DELETE', `${savedPath(packId)}/${encodeURIComponent(id)}`, undefined, signal);
}

/** Moves a saved search out of the Search Pack `packId`, keeping its ID. Cribl moves the saved search but not its scheduler job. */
export async function moveSavedSearchOutOfPack(id: string, packId: string, signal?: AbortSignal): Promise<void> {
  await requestJson('PUT', `${savedPath(packId)}/${encodeURIComponent(id)}/move`, { context: null }, signal);
}

export async function listSearchPacks(signal?: AbortSignal): Promise<PackInfo[]> {
  const response = await requestJson<ListEnvelope<PackInfo>>('GET', packsPath, undefined, signal);
  return response?.items ?? [];
}

/** POST /packs without `source` creates an empty Pack. */
export async function createSearchPack(body: PackCreateBody, signal?: AbortSignal): Promise<void> {
  await requestJson('POST', packsPath, body, signal);
}

export async function deleteSearchPack(packId: string, signal?: AbortSignal): Promise<void> {
  await requestJson('DELETE', `${packsPath}/${encodeURIComponent(packId)}`, undefined, signal);
}
