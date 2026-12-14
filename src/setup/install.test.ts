import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { PACK } from '../config.ts';
import { installInGroup, sameCommit, uninstallFromGroup, type GroupRun } from './install.ts';

describe('sameCommit', () => {
  const full = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2';

  it('matches a short deployed version against the full commit, in either order', () => {
    assert.equal(sameCommit('a1b2c3d', full), true);
    assert.equal(sameCommit(full, 'a1b2c3d4e5f6'), true);
    assert.equal(sameCommit(full, full), true);
  });

  it('rejects different commits, too-short prefixes, and missing values', () => {
    assert.equal(sameCommit('abc1234', full), false);
    assert.equal(sameCommit('a1b2', full), false);
    assert.equal(sameCommit(undefined, full), false);
    assert.equal(sameCommit('', full), false);
  });
});

type Fake = {
  inputs: { id: string; type: string; disabled?: boolean }[];
  outputs: { id: string; type: string }[];
  routes: { id: string; final?: boolean }[];
  packs: { id: string; version?: string }[];
  refusePackDelete?: boolean;
  refusePackCreate?: boolean;
  refuseRouteToMissingPack?: boolean;
  /** Routes as last committed: like git, the routes file is pending only while its content differs. */
  committedRoutes: string;
  pending: string[];
  commits: { group: string; files: string[] }[];
  deployed?: string;
};

const COMMIT = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2';
const ROUTES_FILE = 'groups/wg1/local/cribl/routes.yml';
const realFetch = globalThis.fetch;
let fake: Fake;

const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const list = (items: unknown[]) => reply({ items, count: items.length });

/** A Worker Group "wg1" that behaves like the Cribl API for the calls Setup makes. */
function simulate(request: string | URL | Request, init?: RequestInit): Response {
  const url = new URL(String(request), 'http://app.invalid');
  const path = url.pathname.replace(/^\/api\/v1/, '');
  const method = init?.method ?? 'GET';
  const body = init?.body ? JSON.parse(String(init.body)) : undefined;
  const touch = (file: string) => !fake.pending.includes(file) && fake.pending.push(file);
  const packDir = `groups/wg1/default/${PACK.id}/`;
  switch (`${method} ${path}`) {
    case 'GET /m/wg1/system/inputs':
      return list(fake.inputs);
    case 'GET /m/wg1/system/outputs':
      return list(fake.outputs);
    case 'POST /m/wg1/system/outputs':
      fake.outputs.push(body);
      touch('groups/wg1/local/cribl/outputs.yml');
      return list([body]);
    case `PATCH /m/wg1/system/outputs/${PACK.outputId}`:
      fake.outputs = [...fake.outputs.filter((output) => output.id !== PACK.outputId), body];
      touch('groups/wg1/local/cribl/outputs.yml');
      return list([body]);
    case `DELETE /m/wg1/system/outputs/${PACK.outputId}`:
      fake.outputs = fake.outputs.filter((output) => output.id !== PACK.outputId);
      touch('groups/wg1/local/cribl/outputs.yml');
      return list([]);
    case 'GET /m/wg1/routes/default':
      return list([{ id: 'default', routes: fake.routes }]);
    case 'PATCH /m/wg1/routes/default':
      if (fake.refuseRouteToMissingPack && body.routes.some((route: { id: string }) => route.id === PACK.routeId) && fake.packs.length === 0) {
        return reply({ message: `Pipeline pack:${PACK.id} not found` }, 400);
      }
      fake.routes = body.routes;
      if (JSON.stringify(fake.routes) !== fake.committedRoutes) touch(ROUTES_FILE);
      else fake.pending = fake.pending.filter((file) => file !== ROUTES_FILE);
      return list([body]);
    case 'GET /m/wg1/packs':
      return list(fake.packs);
    case 'POST /m/wg1/packs':
      if (fake.refusePackCreate) return reply({ message: 'failed to create: disk full' }, 500);
      if (fake.packs.some((pack) => pack.id === body.id)) {
        return reply({ message: `failed to create: Pack Id conflicts with existing Pack "${body.id}". Pack Ids are case-insensitive and must be unique.` }, 500);
      }
      fake.packs.push({ id: body.id, version: body.version });
      touch(packDir);
      return list([body]);
    case `DELETE /m/wg1/packs/${PACK.id}`:
      if (fake.routes.some((route) => route.id === PACK.routeId)) {
        return reply({ message: `failed to uninstall: Cannot uninstall Pack since it is being referenced by the route "${PACK.routeId}".` }, 500);
      }
      if (fake.refusePackDelete) return reply({ message: 'Pack is in use' }, 500);
      fake.packs = [];
      touch(packDir);
      return list([]);
    case `GET /m/wg1/p/${PACK.id}/pipelines`:
    case `GET /m/wg1/p/${PACK.id}/system/outputs`:
      return list([]);
    case `POST /m/wg1/p/${PACK.id}/pipelines`:
    case `PATCH /m/wg1/p/${PACK.id}/routes/default`:
      return list([body]);
    case 'GET /version/status':
      return list([{ modified: fake.pending.filter((file) => !file.endsWith('/')), not_added: fake.pending.filter((file) => file.endsWith('/')) }]);
    case 'POST /version/commit':
      fake.commits.push({ group: body.group, files: body.files });
      fake.pending = fake.pending.filter((file) => !body.files.includes(file));
      if (body.files.includes(ROUTES_FILE)) fake.committedRoutes = JSON.stringify(fake.routes);
      return list([{ commit: COMMIT, branch: 'main' }]);
    case 'PATCH /master/groups/wg1/deploy':
      fake.deployed = body.version.slice(0, 7);
      return list([]);
    case 'GET /products/stream/groups/wg1':
      return list([{ id: 'wg1', configVersion: fake.deployed, deployingWorkerCount: 0, workerCount: 2 }]);
    default:
      return reply({ message: `unexpected ${method} ${path}` }, 404);
  }
}

beforeEach(() => {
  fake = {
    inputs: [{ id: 'CriblMetrics', type: 'criblmetrics' }],
    outputs: [{ id: 'lake_web', type: 'cribl_lake' }],
    routes: [{ id: 'catch_all', final: true }],
    committedRoutes: JSON.stringify([{ id: 'catch_all', final: true }]),
    packs: [],
    pending: ['groups/wg1/local/cribl/pipelines/other/conf.yml'],
    commits: [],
  };
  globalThis.fetch = (async (request: string | URL | Request, init?: RequestInit) => simulate(request, init)) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

const lastRun = () => {
  let run: GroupRun | undefined;
  return { report: (next: GroupRun) => (run = next), get: () => run };
};

/** A group where an earlier App version installed the Pack at `version`, with its Destination and Route in place. */
async function installedAt(version: string) {
  assert.equal(await installInGroup('wg1', () => {}), true);
  fake.packs = [{ id: PACK.id, version }];
  fake.commits = [];
  fake.deployed = undefined;
}

describe('installInGroup and uninstallFromGroup', () => {
  it('installs the Pack, Destination, and a non-final first Route, then commits only those changes and deploys', async () => {
    const run = lastRun();
    assert.equal(await installInGroup('wg1', run.report), true, JSON.stringify(run.get()?.steps));
    assert.deepEqual(fake.routes.map((route) => route.id), [PACK.routeId, 'catch_all']);
    assert.ok(fake.outputs.some((output) => output.id === PACK.outputId));
    assert.deepEqual(fake.commits, [
      { group: 'wg1', files: [`groups/wg1/default/${PACK.id}/`, 'groups/wg1/local/cribl/outputs.yml', 'groups/wg1/local/cribl/routes.yml'] },
    ]);
    assert.deepEqual(fake.pending, ['groups/wg1/local/cribl/pipelines/other/conf.yml']);
    assert.equal(fake.deployed, COMMIT.slice(0, 7));
  });

  it('upgrades an installed Pack by taking the Route out, removing and creating the Pack, and putting the Route back, in one commit', async () => {
    await installedAt('1.0.0');
    const run = lastRun();
    assert.equal(await installInGroup('wg1', run.report), true, JSON.stringify(run.get()?.steps));
    assert.deepEqual(fake.packs, [{ id: PACK.id, version: PACK.version }]);
    assert.deepEqual(fake.routes.map((route) => route.id), [PACK.routeId, 'catch_all']);
    assert.equal(
      run.get()?.steps[1].detail,
      `Pack ${PACK.id} upgraded from 1.0.0 to ${PACK.version} (removed and created again, with Route ${PACK.routeId} taken out meanwhile); the next steps add its Pipeline and put the Route back.`,
    );
    assert.equal(fake.commits.length, 1);
    assert.ok(fake.commits[0].files.includes(`groups/wg1/default/${PACK.id}/`));
    assert.equal(fake.deployed, COMMIT.slice(0, 7));
  });

  it('leaves a Pack with the current version, or a version it cannot read, in place', async () => {
    for (const installed of [{ id: PACK.id, version: PACK.version }, { id: PACK.id }]) {
      fake.packs = [installed];
      const run = lastRun();
      assert.equal(await installInGroup('wg1', run.report), true, JSON.stringify(run.get()?.steps));
      assert.deepEqual(fake.packs, [installed]);
      assert.match(run.get()?.steps[1].detail ?? '', /already installed; its configuration is refreshed in the next step\.$/);
    }
  });

  it('keeps the installed Pack and Route and still refreshes them when Cribl refuses to remove the Pack', async () => {
    await installedAt('1.0.0');
    fake.refusePackDelete = true;
    const run = lastRun();
    assert.equal(await installInGroup('wg1', run.report), true, JSON.stringify(run.get()?.steps));
    assert.deepEqual(fake.packs, [{ id: PACK.id, version: '1.0.0' }]);
    assert.deepEqual(fake.routes.map((route) => route.id), [PACK.routeId, 'catch_all']);
    assert.match(run.get()?.steps[1].detail ?? '', /1\.0\.0 could not be upgraded to .*Pack is in use.*; its configuration is refreshed/);
  });

  it('puts the Route back and stops before committing when the new Pack cannot be created, and the next run recovers', async () => {
    await installedAt('1.0.0');
    const routesBefore = structuredClone(fake.routes);
    fake.refusePackCreate = true;
    const run = lastRun();
    assert.equal(await installInGroup('wg1', run.report), false);
    assert.match(run.get()?.steps[1].detail ?? '', /Nothing was committed or deployed, so the Workers still run 1\.0\.0\. Run Setup again to create the Pack\.$/);
    assert.deepEqual(fake.routes, routesBefore);
    assert.deepEqual(fake.commits, []);
    assert.equal(fake.deployed, undefined);

    fake.refusePackCreate = false;
    const retry = lastRun();
    assert.equal(await installInGroup('wg1', retry.report), true, JSON.stringify(retry.get()?.steps));
    assert.equal(retry.get()?.steps[1].detail, `Created Pack ${PACK.id} ${PACK.version}.`);
    assert.deepEqual(fake.packs, [{ id: PACK.id, version: PACK.version }]);
    assert.deepEqual(fake.routes.map((route) => route.id), [PACK.routeId, 'catch_all']);
  });

  it('says what to discard when neither the new Pack nor the Route can be put back', async () => {
    await installedAt('1.0.0');
    fake.refusePackCreate = true;
    fake.refuseRouteToMissingPack = true;
    const run = lastRun();
    assert.equal(await installInGroup('wg1', run.report), false);
    assert.match(run.get()?.steps[1].detail ?? '', /could not be put back .* discard this group's uncommitted changes in Cribl, then run Setup again\.$/);
    assert.deepEqual(fake.commits, []);
    assert.equal(fake.deployed, undefined);
  });

  it('stops before writing when routes.yml already has uncommitted changes', async () => {
    fake.pending.push('groups/wg1/local/cribl/routes.yml');
    const run = lastRun();
    assert.equal(await installInGroup('wg1', run.report), false);
    assert.match(run.get()?.steps[0].detail ?? '', /Uncommitted changes in groups\/wg1\/local\/cribl\/routes\.yml/);
    assert.deepEqual(fake.packs, []);
  });

  it('stops when the Cribl Internal metrics Source is disabled, without enabling it', async () => {
    fake.inputs[0].disabled = true;
    const run = lastRun();
    assert.equal(await installInGroup('wg1', run.report), false);
    assert.match(run.get()?.steps[0].detail ?? '', /disabled/);
    assert.equal(fake.inputs[0].disabled, true);
  });

  it('uninstall removes the Route, Destination, and Pack and commits the removals', async () => {
    await installInGroup('wg1', () => {});
    fake.commits = [];
    const run = lastRun();
    assert.equal(await uninstallFromGroup('wg1', run.report), true, JSON.stringify(run.get()?.steps));
    assert.deepEqual(fake.routes.map((route) => route.id), ['catch_all']);
    assert.ok(!fake.outputs.some((output) => output.id === PACK.outputId));
    assert.deepEqual(fake.packs, []);
    assert.equal(fake.commits.length, 1);
  });
});
