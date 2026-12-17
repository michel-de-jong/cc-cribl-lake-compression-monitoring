import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import { PACK, SCHEDULE, SEARCH_PACK } from '../config.ts';
import { createLakeDataset, listLakeDatasets } from './lake.ts';
import {
  createSavedSearch,
  createSearchPack,
  deleteSavedSearch,
  deleteSearchPack,
  listSavedSearches,
  listSearchPacks,
  moveSavedSearchOutOfPack,
  updateSavedSearch,
} from './savedSearch.ts';
import { listScheduledJobs, runSearch } from './search.ts';
import {
  commitFiles,
  createEmptyPack,
  createOutput,
  createPackPipeline,
  deleteOutput,
  deletePack,
  deletePackOutput,
  deployCommit,
  getRouteTable,
  getStreamGroup,
  getVersionStatus,
  listInputs,
  listLakeOutputs,
  listPackItems,
  listPacks,
  listStreamGroups,
  updateOutput,
  updatePackPipeline,
  updatePackRoutes,
  updateRouteTable,
} from './stream.ts';
import { getSystemInfo, queryLeaderMetrics } from './system.ts';

type Policy = { object: string; actions: string[] };

/** Reads the flat `- object: / actions:` list used in config/policies.yml. */
function readPolicies(): Policy[] {
  const text = readFileSync(new URL('../../config/policies.yml', import.meta.url), 'utf8');
  const policies: Policy[] = [];
  for (const line of text.split('\n')) {
    const object = line.match(/^\s*-\s*object:\s*'([^']+)'/);
    if (object) policies.push({ object: object[1], actions: [] });
    const actions = line.match(/^\s*actions:\s*\[([^\]]*)\]/);
    if (actions) policies[policies.length - 1].actions = [...actions[1].matchAll(/'([^']+)'/g)].map((match) => match[1]);
  }
  return policies;
}

function matches(pattern: string, path: string): boolean {
  const want = pattern.split('/');
  const have = path.split('/');
  const segmentMatches = (segment: string, i: number) => segment === '*' || segment === have[i];
  if (want.at(-1) === '*') return have.length >= want.length && want.slice(0, -1).every(segmentMatches);
  return want.length === have.length && want.every(segmentMatches);
}

const calls: { method: string; path: string }[] = [];
const realFetch = globalThis.fetch;

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });

before(() => {
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input), 'http://app.invalid');
    const path = url.pathname.replace(/^\/api\/v1/, '');
    calls.push({ method: init?.method ?? 'GET', path });
    if (path.endsWith('/results')) {
      return new Response(`${JSON.stringify({ isFinished: true, offset: 0, limit: 0, persistedEventCount: 0, totalEventCount: 0 })}\n`);
    }
    return json({ items: [{ id: 'job-1', status: 'completed', commit: 'abc123', branch: 'main', files: [], routes: [] }], count: 1 });
  }) as typeof fetch;
});

after(() => {
  globalThis.fetch = realFetch;
});

describe('config/policies.yml', () => {
  it('uses * for variable segments, never :name placeholders', () => {
    assert.deepEqual(
      readPolicies().filter((policy) => policy.object.includes('/:')),
      [],
    );
  });

  it('declares every path and method the API clients call, and nothing unused', async () => {
    const group = 'g1';
    await getSystemInfo();
    await queryLeaderMetrics({ earliest: '-1h', latest: 'now', aggs: { aggregations: ['sum("x")'], cumulative: true } });
    await listLakeDatasets();
    await createLakeDataset({ id: 'x', retentionPeriodInDays: 1, format: 'json' });
    await listStreamGroups();
    await getStreamGroup(group);
    await deployCommit(group, 'abc123');
    await listLakeOutputs(group);
    await listInputs(group);
    await createOutput(group, { id: PACK.outputId });
    await updateOutput(group, { id: PACK.outputId });
    await deleteOutput(group, PACK.outputId);
    await getRouteTable(group, PACK.routeTable);
    await updateRouteTable(group, { id: PACK.routeTable, routes: [] });
    await listPacks(group);
    await createEmptyPack(group, { id: PACK.id, version: '1', displayName: 'd', description: 'd', author: 'a' });
    await deletePack(group, PACK.id);
    await listPackItems(group, PACK.id, 'pipelines');
    await listPackItems(group, PACK.id, 'system/outputs');
    await createPackPipeline(group, PACK.id, { id: PACK.pipelineId });
    await updatePackPipeline(group, PACK.id, { id: PACK.pipelineId });
    await deletePackOutput(group, PACK.id, PACK.outputId);
    await updatePackRoutes(group, PACK.id, { id: 'default', routes: [] });
    await getVersionStatus(group);
    await commitFiles(group, 'm', ['f']);
    await runSearch({ query: 'q', earliest: '-1h', latest: 'now' });
    await listScheduledJobs(0);
    const saved = { name: 'n', query: 'q', earliest: '-1h', latest: 'now' };
    await listSearchPacks();
    await createSearchPack({ ...SEARCH_PACK });
    await deleteSearchPack(SEARCH_PACK.id);
    for (const packId of [undefined, SEARCH_PACK.id]) {
      await listSavedSearches(packId);
      await createSavedSearch({ id: SCHEDULE.historyId, ...saved }, packId);
      for (const id of [SCHEDULE.historyId, SCHEDULE.packId, SCHEDULE.filesId]) {
        await updateSavedSearch({ id, ...saved }, packId);
        await deleteSavedSearch(id, packId);
      }
    }
    for (const id of [SCHEDULE.historyId, SCHEDULE.packId, SCHEDULE.filesId]) await moveSavedSearchOutOfPack(id, SEARCH_PACK.id);

    const policies = readPolicies();
    const undeclared = calls.filter(
      (call) => !policies.some((policy) => policy.actions.includes(call.method) && matches(policy.object, call.path)),
    );
    assert.deepEqual(undeclared, []);

    // Never called directly: the platform needs them to include the App's Packs in GET /m/*/packs.
    const listVisibility = new Set([`GET /m/*/packs/${PACK.id}`, `GET /m/default_search/packs/${SEARCH_PACK.id}`]);
    const unused = policies.flatMap((policy) =>
      policy.object.endsWith('/*')
        ? []
        : policy.actions
            .filter((action) => !listVisibility.has(`${action} ${policy.object}`))
            .filter((action) => !calls.some((call) => call.method === action && matches(policy.object, call.path)))
            .map((action) => `${action} ${policy.object}`),
    );
    assert.deepEqual(unused, []);
  });
});
