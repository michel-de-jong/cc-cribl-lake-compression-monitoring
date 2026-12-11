import { SEARCH_GROUP } from '../config.ts';
import { requestJson } from './http.ts';

const savedPath = `/m/${SEARCH_GROUP}/search/saved`;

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

export async function listSavedSearches(signal?: AbortSignal): Promise<SavedSearch[]> {
  const response = await requestJson<{ items?: SavedSearch[] }>('GET', savedPath, undefined, signal);
  return response?.items ?? [];
}

export async function createSavedSearch(saved: SavedSearch, signal?: AbortSignal): Promise<void> {
  await requestJson('POST', savedPath, saved, signal);
}

export async function updateSavedSearch(saved: SavedSearch, signal?: AbortSignal): Promise<void> {
  await requestJson('PATCH', `${savedPath}/${encodeURIComponent(saved.id)}`, saved, signal);
}

export async function deleteSavedSearch(id: string, signal?: AbortSignal): Promise<void> {
  await requestJson('DELETE', `${savedPath}/${encodeURIComponent(id)}`, undefined, signal);
}
