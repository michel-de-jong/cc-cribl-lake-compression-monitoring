import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { SavedSearch } from '../api/savedSearch.ts';
import { SCHEDULE, SCHEDULED_JOBS_LIMIT, SCHEDULED_JOBS_PAGES } from '../config.ts';
import { applySchedule, fileCountsFromRows, loadScheduledRuns } from '../data/scheduled.ts';
import { fitSnapshot, initialLoad } from '../data/snapshot.ts';
import type { MonitorData } from '../data/monitor.ts';
import { isOutdated } from './freshness.ts';
import { buildHistoryQuery } from './query.ts';
import {
  SCHEDULED_SEARCHES,
  buildFilesQuery,
  frequentVolumeSearches,
  plannedSearches,
  presetCrons,
  presetFor,
  runStatus,
  savedCrons,
  scheduleDrift,
  scheduleLoad,
} from './schedule.ts';

const T = Date.UTC(2026, 11, 10, 9, 0, 0);
const HOUR_MS = 3_600_000;

describe('runStatus', () => {
  const job = (id: string, status: string, timeCreated: number, extra: object = {}) => ({ id, status, timeCreated, ...extra });

  it('picks the latest completed run of one saved search, matched by correlation ID or job ID prefix', () => {
    const status = runStatus(
      [
        job(`${SCHEDULE.historyId}.1.a`, 'completed', T - 4 * HOUR_MS),
        job('other', 'completed', T, { correlationId: SCHEDULE.historyId }),
        job(`${SCHEDULE.packId}.1.b`, 'completed', T + HOUR_MS),
        job(`${SCHEDULE.historyId}_copy.1.c`, 'completed', T + 2 * HOUR_MS),
      ],
      SCHEDULE.historyId,
    );
    assert.deepEqual(status.completed, { jobId: 'other', ranAt: T });
    assert.equal(status.failed, undefined);
  });

  it('reports a failed run only when it is newer than the latest completed one', () => {
    const jobs = [job(`${SCHEDULE.historyId}.1`, 'completed', T - HOUR_MS), job(`${SCHEDULE.historyId}.2`, 'failed', T, { completionInfo: 'boom' })];
    assert.deepEqual(runStatus(jobs, SCHEDULE.historyId).failed, { jobId: `${SCHEDULE.historyId}.2`, ranAt: T, status: 'failed', detail: 'boom' });
    const recovered = [...jobs, job(`${SCHEDULE.historyId}.3`, 'completed', T + HOUR_MS)];
    assert.equal(runStatus(recovered, SCHEDULE.historyId).failed, undefined);
  });

  it('ignores a run that is still going', () => {
    const jobs = [job(`${SCHEDULE.historyId}.1`, 'completed', T - HOUR_MS), job(`${SCHEDULE.historyId}.2`, 'running', T)];
    const status = runStatus(jobs, SCHEDULE.historyId);
    assert.equal(status.completed?.ranAt, T - HOUR_MS);
    assert.equal(status.failed, undefined);
  });

  it('accepts epoch seconds', () => {
    const status = runStatus([job(`${SCHEDULE.historyId}.1`, 'completed', T / 1000)], SCHEDULE.historyId);
    assert.equal(status.completed?.ranAt, T);
  });
});

describe('saved searches', () => {
  it('lists the files of every Dataset in one command, quoting only IDs that need it', () => {
    assert.equal(
      buildFilesQuery(['pulse_metrics', 'web_logs', 'odd-id']),
      '.show objects(pulse_metrics, web_logs, "odd-id")\n| summarize files=count(), bytes=sum(size) by dataset',
    );
  });

  it('plans the history Search always, the Pack Search with the Pack, and the files Search with Datasets', () => {
    const ids = (plan: Parameters<typeof plannedSearches>[0]) => plannedSearches(plan).map((search) => search.id);
    assert.deepEqual(ids({ crons: presetCrons('daily'), includePack: false, filesDatasets: [] }), [SCHEDULE.historyId]);
    assert.deepEqual(ids({ crons: presetCrons('daily'), includePack: true, filesDatasets: ['a'] }), [SCHEDULE.historyId, SCHEDULE.packId, SCHEDULE.filesId]);
    const [history] = plannedSearches({ crons: presetCrons('hourly'), includePack: false, filesDatasets: [] });
    assert.equal(history.query, buildHistoryQuery());
    assert.equal(history.isPrivate, false);
    assert.deepEqual(history.schedule, { enabled: true, cronSchedule: '5 * * * *', tz: 'UTC', keepLastN: SCHEDULE.keepLastN });
  });

  it('uses names Cribl Search accepts: letters, digits, spaces, underscores, and hyphens, up to 256 characters', () => {
    const searches = plannedSearches({ crons: presetCrons('daily'), includePack: true, filesDatasets: ['a'] });
    assert.equal(searches.length, Object.keys(SCHEDULED_SEARCHES).length);
    for (const search of searches) {
      assert.match(search.name, /^[a-zA-Z0-9 _-]+$/);
      assert.ok(search.name.length <= 256);
    }
  });

  it('gives every Search its own cron, normalising the spacing', () => {
    const searches = plannedSearches({ crons: { history: ' 0  */6 * * * ', pack: '30 1 * * *', files: '0 3 * * 1-5' }, includePack: true, filesDatasets: ['a'] });
    assert.deepEqual(
      searches.map((search) => search.schedule?.cronSchedule),
      ['0 */6 * * *', '30 1 * * *', '0 3 * * 1-5'],
    );
  });

  it('recognises a preset from the saved crons, and anything else as custom', () => {
    const fromPlan = (crons: Parameters<typeof plannedSearches>[0]['crons'], includePack = true) =>
      new Map<string, SavedSearch>(plannedSearches({ crons, includePack, filesDatasets: ['a'] }).map((search) => [search.id, search]));
    assert.equal(presetFor(new Map()), 'every4h');
    assert.equal(presetFor(fromPlan(presetCrons('every12h'))), 'every12h');
    assert.equal(presetFor(fromPlan(presetCrons('hourly'), false)), 'hourly');
    assert.equal(presetFor(fromPlan({ ...presetCrons('daily'), pack: '0 0 * * *' })), undefined);
    assert.equal(presetFor(fromPlan({ ...presetCrons('daily'), files: '0 4 * * *' })), undefined);
    assert.equal(presetFor(fromPlan({ ...presetCrons('daily'), history: '0 0 * * 1' })), undefined);
  });

  it('reads the saved crons, filling in a missing Pack or files Search', () => {
    const custom = { history: '0 */6 * * *', pack: '15 */6 * * *', files: '0 4 * * *' };
    const all = new Map<string, SavedSearch>(plannedSearches({ crons: custom, includePack: true, filesDatasets: ['a'] }).map((search) => [search.id, search]));
    assert.deepEqual(savedCrons(all), custom);
    const historyOnly = new Map([...all].filter(([id]) => id === SCHEDULE.historyId));
    assert.deepEqual(savedCrons(historyOnly), { history: custom.history, pack: custom.history, files: SCHEDULE.filesCron });
  });

  it('counts runs per day across the planned Searches, and flags volume Searches that run more than hourly', () => {
    assert.deepEqual(scheduleLoad({ crons: presetCrons('every4h'), includePack: true, filesDatasets: ['a'] }), { runsPerDay: 13, everyDay: true });
    assert.deepEqual(scheduleLoad({ crons: { ...presetCrons('daily'), history: '0 8 * * 1-5' }, includePack: false, filesDatasets: [] }), {
      runsPerDay: 1,
      everyDay: false,
    });
    assert.equal(scheduleLoad({ crons: { ...presetCrons('daily'), files: 'often' }, includePack: false, filesDatasets: ['a'] }), undefined);
    assert.equal(scheduleLoad({ crons: { ...presetCrons('daily'), files: 'often' }, includePack: false, filesDatasets: [] })?.runsPerDay, 1);

    const frequent = { history: '*/30 * * * *', pack: '*/30 * * * *', files: '*/10 * * * *' };
    assert.deepEqual(frequentVolumeSearches({ crons: frequent, includePack: true, filesDatasets: ['a'] }), ['history', 'pack']);
    assert.deepEqual(frequentVolumeSearches({ crons: presetCrons('hourly'), includePack: true, filesDatasets: ['a'] }), []);
  });

  it('reports drift when the saved searches no longer match the plan', () => {
    const plan = { crons: presetCrons('every4h'), includePack: true, filesDatasets: ['a'] } as const;
    const current = new Map<string, SavedSearch>(plannedSearches(plan).map((search) => [search.id, search]));
    assert.deepEqual(scheduleDrift(current, plan), []);
    assert.deepEqual(scheduleDrift(new Map(), plan), []);

    assert.equal(scheduleDrift(current, { ...plan, filesDatasets: ['a', 'b'] }).length, 1);
    assert.match(scheduleDrift(current, { ...plan, includePack: false })[0], /no longer needed/);
    const withoutPack = new Map(current);
    withoutPack.delete(SCHEDULE.packId);
    assert.match(scheduleDrift(withoutPack, plan)[0], /missing/);
  });
});

describe('file counts from the scheduled files Search', () => {
  it('keeps rows with a Dataset and a file count, and bytes when the row has them', () => {
    const counts = fileCountsFromRows(
      [
        { dataset: 'a', files: '2', bytes: 3_000 },
        { dataset: 'old_query', files: 4 },
        { dataset: 'b', files: 'x', bytes: 1 },
        { files: 1, bytes: 1 },
      ],
      T,
    );
    assert.deepEqual(
      [...counts],
      [
        ['a', { files: 2, bytes: 3_000, ranAt: T }],
        ['old_query', { files: 4, bytes: undefined, ranAt: T }],
      ],
    );
  });
});

const monitorData = (overrides: Partial<MonitorData> = {}): MonitorData => ({
  rows: [],
  unmapped: [],
  groups: [],
  problems: [],
  datasetsLoaded: true,
  refreshedAt: T,
  origin: { kind: 'live' },
  ...overrides,
});

describe('opening the App', () => {
  it('reads newer scheduled results, runs Searches only without a snapshot or schedule, and otherwise starts nothing', () => {
    assert.equal(initialLoad(undefined, undefined), 'live');
    assert.equal(initialLoad(undefined, T), 'scheduled');
    assert.equal(initialLoad(monitorData(), T + HOUR_MS), 'scheduled');
    assert.equal(initialLoad(monitorData(), T - HOUR_MS), 'none');
    assert.equal(initialLoad(monitorData(), undefined), 'none');
    assert.equal(initialLoad(monitorData({ origin: { kind: 'scheduled', ranAt: T } }), T), 'none');
  });

  it('calls a view outdated once its volume is older than a day and a bit', () => {
    assert.equal(isOutdated({ kind: 'live' }, T, T + 2 * HOUR_MS), false);
    assert.equal(isOutdated({ kind: 'scheduled', ranAt: T }, T + 30 * HOUR_MS, T + 30 * HOUR_MS), true);
  });
});

describe('snapshot size', () => {
  const row = (id: string, days: number) => ({
    id,
    format: 'json',
    storageLocationId: undefined,
    retentionDays: 90,
    storedBytes: 1,
    metricsDate: undefined,
    uncompressedBytes: 1,
    ratio: 1,
    percentSaved: 0,
    coverageDays: 1,
    coverageTargetDays: 1,
    state: 'measured' as const,
    warnings: [],
    feedGroups: [],
    missingGroups: [],
    feeds: [],
    daily: Array.from({ length: days }, (_, i): [number, number] => [T - i * 86_400_000, 123_456_789]),
    projectedStoredBytes: undefined,
    files: undefined,
  });

  it('saves everything when it fits', () => {
    const text = fitSnapshot(monitorData({ rows: [row('a', 90)] }));
    assert.ok(text);
    assert.equal(JSON.parse(text).data.rows[0].daily.length, 90);
  });

  it('trims daily volume to fit the KV value limit, and gives up when even that is too large', () => {
    const trimmed = fitSnapshot(monitorData({ rows: Array.from({ length: 60 }, (_, i) => row(`dataset_${i}`, 90)) }));
    assert.ok(trimmed);
    assert.ok(trimmed.length <= 90_000);
    assert.ok(JSON.parse(trimmed).data.rows[0].daily.length < 90);
    assert.equal(fitSnapshot(monitorData({ rows: Array.from({ length: 5_000 }, (_, i) => row(`dataset_${i}`, 0)) })), undefined);
  });
});

describe('applySchedule', () => {
  it('updates saved searches that exist, creates missing ones, and deletes the ones the plan dropped', async () => {
    const calls: string[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${new URL(String(input), 'http://app.invalid').pathname.replace(/^\/api\/v1/, '')}`);
      return new Response('{}', { status: 200 });
    }) as typeof fetch;
    try {
      const existing = new Map<string, SavedSearch>(
        plannedSearches({ crons: presetCrons('daily'), includePack: true, filesDatasets: [] }).map((search) => [search.id, search]),
      );
      await applySchedule({ crons: presetCrons('hourly'), includePack: false, filesDatasets: ['a'] }, existing);
    } finally {
      globalThis.fetch = realFetch;
    }
    const saved = '/m/default_search/search/saved';
    assert.deepEqual(calls, [`PATCH ${saved}/${SCHEDULE.historyId}`, `POST ${saved}`, `DELETE ${saved}/${SCHEDULE.packId}`]);
  });
});

describe('loadScheduledRuns', () => {
  const savedPath = '/m/default_search/search/saved';
  const jobsPath = '/m/default_search/search/jobs';
  const filler = (offset: number) =>
    Array.from({ length: SCHEDULED_JOBS_LIMIT }, (_, i) => ({ id: `someone_else.${offset + i}`, status: 'completed', timeCreated: T - offset - i }));

  async function withFakeFetch(savedIds: string[], pages: (offset: number) => object[]) {
    const requests: URL[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = new URL(String(input), 'http://app.invalid');
      requests.push(url);
      const path = url.pathname.replace(/^\/api\/v1/, '');
      if (path === savedPath) return Response.json({ items: savedIds.map((id) => ({ id, name: id, query: 'q', earliest: '-1h', latest: 'now' })) });
      if (path === jobsPath) return Response.json({ items: pages(Number(url.searchParams.get('offset'))) });
      return new Response('{}', { status: 404 });
    }) as typeof fetch;
    try {
      return { runs: await loadScheduledRuns(), jobRequests: requests.filter((url) => url.pathname.endsWith(jobsPath)) };
    } finally {
      globalThis.fetch = realFetch;
    }
  }

  it('sends offset with limit and pages back until every saved search has a completed run', async () => {
    const { runs, jobRequests } = await withFakeFetch([SCHEDULE.historyId, SCHEDULE.filesId], (offset) =>
      offset === 0
        ? [{ id: `${SCHEDULE.historyId}.1`, status: 'completed', timeCreated: T }, ...filler(offset).slice(1)]
        : [{ id: `${SCHEDULE.filesId}.1`, status: 'failed', timeCreated: T - offset }, ...filler(offset).slice(1)],
    );
    assert.deepEqual(
      jobRequests.map((url) => [url.searchParams.get('limit'), url.searchParams.get('offset'), url.searchParams.get('sortDir')]),
      Array.from({ length: SCHEDULED_JOBS_PAGES }, (_, page) => [String(SCHEDULED_JOBS_LIMIT), String(page * SCHEDULED_JOBS_LIMIT), 'desc']),
    );
    assert.equal(runs.history.completed?.ranAt, T);
    assert.equal(runs.files.completed, undefined);
    assert.equal(runs.files.failed?.status, 'failed');
  });

  it('stops at the first page that finds every saved search, or at the end of the list', async () => {
    const found = await withFakeFetch([SCHEDULE.historyId], () => [{ id: `${SCHEDULE.historyId}.1`, status: 'completed', timeCreated: T }, ...filler(0)]);
    assert.equal(found.jobRequests.length, 1);
    const short = await withFakeFetch([SCHEDULE.historyId, SCHEDULE.packId], () => [{ id: `${SCHEDULE.historyId}.1`, status: 'completed', timeCreated: T }]);
    assert.equal(short.jobRequests.length, 1);
    assert.equal(short.runs.pack.completed, undefined);
  });

  it('lists no jobs when the App has no saved searches', async () => {
    const { runs, jobRequests } = await withFakeFetch(['someone_elses_search'], filler);
    assert.equal(jobRequests.length, 0);
    assert.equal(runs.history.completed, undefined);
  });
});
