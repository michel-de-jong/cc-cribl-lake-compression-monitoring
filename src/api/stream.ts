import { STREAM_PRODUCT } from '../config.ts';
import { requestJson } from './http.ts';
import type { ConfigGroup, GitCommitSummary, GitStatusResult, LakeOutput, ListEnvelope, PackInfo, RouteTable, StreamInput } from './types.ts';

const enc = encodeURIComponent;
const groupsPath = `/products/${STREAM_PRODUCT}/groups`;
const inGroup = (groupId: string) => `/m/${enc(groupId)}`;
const inPack = (groupId: string, packId: string) => `${inGroup(groupId)}/p/${enc(packId)}`;

export async function listStreamGroups(signal?: AbortSignal): Promise<ConfigGroup[]> {
  const response = await requestJson<ListEnvelope<ConfigGroup>>('GET', groupsPath, undefined, signal);
  return response.items ?? [];
}

export async function getStreamGroup(groupId: string, signal?: AbortSignal): Promise<ConfigGroup> {
  const response = await requestJson<ListEnvelope<ConfigGroup>>('GET', `${groupsPath}/${enc(groupId)}?fields=git.commit`, undefined, signal);
  return response.items[0];
}

export async function listLakeOutputs(groupId: string, signal?: AbortSignal): Promise<LakeOutput[]> {
  const response = await requestJson<ListEnvelope<LakeOutput>>('GET', `${inGroup(groupId)}/system/outputs?type=cribl_lake`, undefined, signal);
  return (response.items ?? []).filter((output) => output.type === 'cribl_lake');
}

export async function listInputs(groupId: string, signal?: AbortSignal): Promise<StreamInput[]> {
  const response = await requestJson<ListEnvelope<StreamInput>>('GET', `${inGroup(groupId)}/system/inputs`, undefined, signal);
  return response.items ?? [];
}

export async function createOutput(groupId: string, output: { id: string }): Promise<void> {
  await requestJson('POST', `${inGroup(groupId)}/system/outputs`, output);
}

export async function updateOutput(groupId: string, output: { id: string }): Promise<void> {
  await requestJson('PATCH', `${inGroup(groupId)}/system/outputs/${enc(output.id)}`, output);
}

export async function deleteOutput(groupId: string, outputId: string): Promise<void> {
  await requestJson('DELETE', `${inGroup(groupId)}/system/outputs/${enc(outputId)}`);
}

export async function getRouteTable(groupId: string, tableId: string): Promise<RouteTable> {
  const response = await requestJson<ListEnvelope<RouteTable>>('GET', `${inGroup(groupId)}/routes/${enc(tableId)}`);
  return response.items[0];
}

export async function updateRouteTable(groupId: string, table: RouteTable): Promise<void> {
  await requestJson('PATCH', `${inGroup(groupId)}/routes/${enc(table.id)}`, table);
}

export async function listPacks(groupId: string, signal?: AbortSignal): Promise<PackInfo[]> {
  const response = await requestJson<ListEnvelope<PackInfo>>('GET', `${inGroup(groupId)}/packs`, undefined, signal);
  return response.items ?? [];
}

export type PackCreateBody = {
  id: string;
  version: string;
  displayName: string;
  description: string;
  author: string;
  /** Overwrite an existing Pack with the same ID. */
  force?: boolean;
};

export async function createEmptyPack(groupId: string, body: PackCreateBody): Promise<void> {
  await requestJson('POST', `${inGroup(groupId)}/packs`, body);
}

export async function deletePack(groupId: string, packId: string): Promise<void> {
  await requestJson('DELETE', `${inGroup(groupId)}/packs/${enc(packId)}`);
}

export async function listPackItems(groupId: string, packId: string, collection: 'pipelines' | 'system/outputs'): Promise<{ id: string }[]> {
  const response = await requestJson<ListEnvelope<{ id: string }>>('GET', `${inPack(groupId, packId)}/${collection}`);
  return response.items ?? [];
}

export async function createPackPipeline(groupId: string, packId: string, pipeline: { id: string }): Promise<void> {
  await requestJson('POST', `${inPack(groupId, packId)}/pipelines`, pipeline);
}

export async function updatePackPipeline(groupId: string, packId: string, pipeline: { id: string }): Promise<void> {
  await requestJson('PATCH', `${inPack(groupId, packId)}/pipelines/${enc(pipeline.id)}`, pipeline);
}

/** Removes a Destination that earlier App versions created inside the Pack. */
export async function deletePackOutput(groupId: string, packId: string, outputId: string): Promise<void> {
  await requestJson('DELETE', `${inPack(groupId, packId)}/system/outputs/${enc(outputId)}`);
}

export async function updatePackRoutes(groupId: string, packId: string, routes: { id: string; routes: unknown[] }): Promise<void> {
  await requestJson('PATCH', `${inPack(groupId, packId)}/routes/${enc(routes.id)}`, routes);
}

export async function getVersionStatus(groupId: string): Promise<GitStatusResult> {
  const response = await requestJson<ListEnvelope<GitStatusResult>>('GET', `/version/status?group=${enc(groupId)}`);
  return response.items?.[0] ?? {};
}

export async function commitFiles(groupId: string, message: string, files: string[]): Promise<GitCommitSummary | undefined> {
  const response = await requestJson<ListEnvelope<GitCommitSummary>>('POST', '/version/commit', { message, group: groupId, files });
  return response.items?.[0];
}

export async function deployCommit(groupId: string, version: string): Promise<void> {
  await requestJson('PATCH', `/master/groups/${enc(groupId)}/deploy`, { version });
}
