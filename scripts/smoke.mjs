// Browser smoke test: serves dist/ with a mocked Cribl API and loads each page in headless Chrome.
// Checks that pages render and that reopening the Overview starts no Search job (snapshot, then scheduled results).
// Usage: npx vite build && node scripts/smoke.mjs [path to Chrome]
// Set SMOKE_SCREENSHOTS=<directory> to also save screenshots of the Overview, a Dataset page, and Preferences.
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { promisify } from 'node:util';

const chrome = process.argv[2] ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dist = new URL('../dist/', import.meta.url).pathname;
const DAY_MS = 86_400_000;
const today = Math.floor(Date.now() / DAY_MS) * DAY_MS;
const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);

const datasets = [
  { id: 'web_logs', format: 'json', retentionPeriodInDays: 30, storageLocationId: 'default', metrics: { currentSizeBytes: 6e9, metricsDate: isoDay(today - DAY_MS) } },
  { id: 'firewall_logs', format: 'parquet', retentionPeriodInDays: 30, storageLocationId: 'default', metrics: { currentSizeBytes: 9e8, metricsDate: isoDay(today - DAY_MS) } },
  { id: 'audit', format: 'json', retentionPeriodInDays: 365, storageLocationId: 'default', metrics: { currentSizeBytes: 2e9, metricsDate: isoDay(today - DAY_MS) } },
  { id: 'unfed', format: 'json', retentionPeriodInDays: 30, storageLocationId: 'default', metrics: { currentSizeBytes: 1e6, metricsDate: isoDay(today - DAY_MS) } },
];
const outputs = [
  { id: 'lake_web', type: 'cribl_lake', destPath: 'web_logs' },
  { id: 'lake_firewall', type: 'cribl_lake', destPath: 'firewall_logs' },
  { id: 'lake_audit', type: 'cribl_lake', destPath: 'audit' },
];
const dailyBytes = { lake_web: 2e9, lake_firewall: 3e8, lake_audit: 1e8 };

function historyRows() {
  const rows = [];
  for (let d = 29; d >= 0; d--) {
    const dayMs = today - d * DAY_MS;
    for (const [output, bytes] of Object.entries(dailyBytes)) {
      rows.push({ output: `cribl_lake:${output}`, worker_group: 'default', day: isoDay(dayMs), bytes: bytes * (0.8 + ((d * 7) % 5) / 10), first: dayMs / 1000, namespace: '' });
    }
  }
  return rows;
}

const SEARCH_PACK = 'cc-lake-compression-searches';
const state = { kv: new Map(), saved: new Map(), packSaved: new Map(), searchPack: false, jobs: new Map(), scheduled: [], scheduledFails: false, searchPosts: 0, seq: 0 };

function resultsFor(query) {
  if (query.includes('cribl_metrics') && query.includes('total.out_bytes')) return historyRows();
  if (query.includes('| limit 1')) return [{ _time: Date.now() / 1000 }];
  if (query.startsWith('.show objects(')) return [{ dataset: 'firewall_logs', files: 2000, bytes: 1e7 }, { dataset: 'web_logs', files: 48, bytes: 4e9 }];
  return [];
}

const json = (res, status, body) => {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
};

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

async function api(req, res, path, url) {
  const method = req.method ?? 'GET';
  if (path.startsWith('/kvstore/')) {
    if (method === 'PUT') {
      state.kv.set(path, await readBody(req));
      return json(res, 200, {});
    }
    return state.kv.has(path) ? res.end(state.kv.get(path)) : json(res, 404, { message: 'not found' });
  }
  if (path === '/products/lake/lakes/default/datasets') return json(res, 200, { items: datasets, count: datasets.length });
  if (path === '/products/stream/groups') return json(res, 200, { items: [{ id: 'default', name: 'default' }], count: 1 });
  if (path === '/m/default/system/outputs') return json(res, 200, { items: outputs, count: outputs.length });
  if (path === '/m/default/packs') return json(res, 200, { items: [], count: 0 });
  if (path === '/m/default_search/packs') {
    if (method === 'POST') state.searchPack = true;
    const items = state.searchPack ? [{ id: SEARCH_PACK, version: '1.0.0' }] : [];
    return json(res, 200, { items, count: items.length });
  }
  if (path === `/m/default_search/packs/${SEARCH_PACK}` && method === 'DELETE') {
    state.searchPack = false;
    state.packSaved.clear();
    return json(res, 200, { items: [], count: 0 });
  }
  const moveOutMatch = path.match(/^\/m\/default_search\/p\/([^/]+)\/search\/saved\/([^/]+)\/move$/);
  if (moveOutMatch && method === 'PUT') {
    const id = decodeURIComponent(moveOutMatch[2]);
    const { context } = JSON.parse(await readBody(req));
    if (moveOutMatch[1] !== SEARCH_PACK || !state.packSaved.has(id) || context !== null || state.saved.has(id)) return json(res, 400, { message: 'Cannot move' });
    state.saved.set(id, state.packSaved.get(id));
    state.packSaved.delete(id);
    return json(res, 200, { items: [state.saved.get(id)], count: 1 });
  }
  const savedList = path.match(/^\/m\/default_search(\/p\/[^/]+)?\/search\/saved$/);
  const savedItem = path.match(/^\/m\/default_search(\/p\/[^/]+)?\/search\/saved\/([^/]+)$/);
  if (savedList || savedItem) {
    const inPack = Boolean((savedList ?? savedItem)[1]);
    if (inPack && !state.searchPack) return json(res, 404, { message: 'Pack not found' });
    const store = inPack ? state.packSaved : state.saved;
    if (savedList) {
      if (method === 'POST') {
        const body = JSON.parse(await readBody(req));
        store.set(body.id, body);
        return json(res, 200, { items: [body], count: 1 });
      }
      return json(res, 200, { items: [...store.values()], count: store.size });
    }
    const id = decodeURIComponent(savedItem[2]);
    if (method === 'DELETE') store.delete(id);
    if (method === 'PATCH') store.set(id, JSON.parse(await readBody(req)));
    return json(res, 200, { items: [store.get(id)].filter(Boolean), count: 1 });
  }
  if (path === '/m/default_search/search/jobs') {
    if (method === 'POST') {
      state.searchPosts += 1;
      const body = JSON.parse(await readBody(req));
      const id = `job-${++state.seq}`;
      state.jobs.set(id, resultsFor(body.query));
      return json(res, 200, { items: [{ id, status: 'new' }], count: 1 });
    }
    if (url.searchParams.get('type') === 'scheduled') {
      // Cribl Search answers this way when `limit` comes without `offset`.
      if (url.searchParams.has('limit') && !url.searchParams.has('offset')) {
        return json(res, 400, { message: "missing 'offset' parameter, 'offset' is required when 'limit' is provided" });
      }
      if (state.scheduledFails) return json(res, 500, { message: 'jobs list unavailable' });
      const offset = Number(url.searchParams.get('offset'));
      const page = state.scheduled.slice(offset, offset + Number(url.searchParams.get('limit') ?? state.scheduled.length));
      return json(res, 200, { items: page, count: page.length });
    }
  }
  const resultsMatch = path.match(/^\/m\/default_search\/search\/jobs\/([^/]+)\/results$/);
  if (resultsMatch) {
    const events = state.jobs.get(decodeURIComponent(resultsMatch[1])) ?? [];
    const offset = Number(url.searchParams.get('offset') ?? 0);
    const page = offset === 0 ? events : [];
    const header = { isFinished: true, offset, limit: 5000, persistedEventCount: events.length, totalEventCount: events.length };
    return res.end([header, ...page].map((line) => JSON.stringify(line)).join('\n'));
  }
  if (/^\/m\/default_search\/search\/jobs\/[^/]+$/.test(path)) return json(res, 200, { items: [{ status: 'completed' }], count: 1 });
  return json(res, 404, { message: `No mock for ${method} ${path}` });
}

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json' };

const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  if (url.pathname.startsWith('/api/v1/')) {
    api(req, res, url.pathname.slice('/api/v1'.length), url).catch((error) => json(res, 500, { message: String(error) }));
    return;
  }
  // Asset URLs are relative, so a nested route such as /datasets/x requests /datasets/assets/...
  const assetAt = url.pathname.lastIndexOf('/assets/');
  const relative = assetAt >= 0 ? url.pathname.slice(assetAt) : extname(url.pathname) ? `/${url.pathname.split('/').pop()}` : '/index.html';
  const file = join(dist, relative);
  let content;
  try {
    content = readFileSync(file);
  } catch {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream' });
  res.end(content);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const run = promisify(execFile);

async function chromeAt(path, output) {
  const profile = mkdtempSync(join(tmpdir(), 'lake-smoke-'));
  try {
    const { stdout } = await run(
      chrome,
      ['--headless=new', '--disable-gpu', '--no-first-run', '--hide-scrollbars', `--user-data-dir=${profile}`, '--virtual-time-budget=15000', '--window-size=1400,1300', output, `${base}${path}`],
      { maxBuffer: 64 * 1024 * 1024, timeout: 60_000 },
    );
    return stdout;
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
}
const dom = (path) => chromeAt(path, '--dump-dom');

const failures = [];
function expect(name, condition) {
  console.log(`${condition ? 'ok  ' : 'FAIL'} ${name}`);
  if (!condition) failures.push(name);
}
const has = (html, text) => html.includes(text);

try {
  let html = await dom('/');
  expect('first visit renders the Overview with Datasets', has(html, 'web_logs') && has(html, 'Storage cost per month'));
  expect('first visit runs Searches (no snapshot, no schedule)', state.searchPosts > 0 && has(html, 'Results of the Searches run at'));
  expect('the Overview offers Run Searches now', has(html, 'Run Searches now'));
  expect('first visit saves a snapshot', state.kv.has('/kvstore/overview/snapshot'));
  expect('no error boundary on the Overview', !has(html, 'Something went wrong'));

  const before = state.searchPosts;
  html = await dom('/');
  expect('second visit shows the snapshot without starting a Search job', state.searchPosts === before && has(html, 'web_logs'));

  const scheduledSaved = { enabled: true, cronSchedule: '5 */4 * * *', tz: 'UTC', keepLastN: 2 };
  state.searchPack = true;
  state.packSaved.set('cc_lake_compression_history', { id: 'cc_lake_compression_history', name: 'Lake compression - Stream volume history', query: 'x', schedule: scheduledSaved });
  state.packSaved.set('cc_lake_compression_files', { id: 'cc_lake_compression_files', name: 'Lake compression - files per Dataset', query: 'y', schedule: scheduledSaved });
  state.scheduledFails = true;
  html = await dom('/');
  expect('a failed scheduled-runs lookup is shown and keeps the snapshot', state.searchPosts === before && has(html, 'Could not check for newer scheduled results'));
  state.scheduledFails = false;

  state.jobs.set('cc_lake_compression_history.1.a', historyRows());
  state.jobs.set('cc_lake_compression_files.1.b', resultsFor('.show objects(firewall_logs, web_logs)'));
  state.scheduled = [
    { id: 'cc_lake_compression_history.1.a', correlationId: 'cc_lake_compression_history', status: 'completed', timeCreated: Date.now(), timeCompleted: Date.now() },
    { id: 'cc_lake_compression_files.1.b', correlationId: 'cc_lake_compression_files', status: 'completed', timeCreated: Date.now(), timeCompleted: Date.now() },
  ];
  html = await dom('/');
  expect('a newer scheduled run replaces the snapshot without starting a Search job', state.searchPosts === before && has(html, 'Cached results of the scheduled Searches'));
  expect('the Overview says its results are cached and that running the Searches takes a while', has(html, 'cached results of the scheduled saved searches') && has(html, 'can take several minutes'));
  expect('scheduled file counts flag small files on the Overview', has(html, 'writes small files') && has(html, 'firewall_logs'));

  html = await dom('/datasets/firewall_logs');
  expect('detail page renders numbers, chart, cost, and file sizes', ['Daily volume Stream sent', 'Growth and cost', 'File sizes', 'Files per day', 'Stream feeds'].every((text) => has(html, text)));
  expect('detail page draws one bar per day', (html.match(/class="daily-bars__bar"/g) ?? []).length >= 28);
  expect('detail page has a back button to the Overview', has(html, 'Back to Overview'));

  html = await dom('/datasets/missing');
  expect('unknown Dataset shows not found', has(html, 'Dataset not found'));

  html = await dom('/settings/preferences');
  expect('Preferences lists the saved searches in the Search Pack', has(html, `in the Pack ${SEARCH_PACK}`) && has(html, 'cc_lake_compression_history'));

  state.searchPack = false;
  state.packSaved.clear();
  const settingsBefore = state.searchPosts;
  html = await dom('/settings/preferences');
  expect('Preferences tab renders the schedule and the cost rate', has(html, 'Scheduled refresh') && has(html, 'Storage cost rate') && has(html, 'Set up schedule'));
  expect('opening Settings starts no Search job', state.searchPosts === settingsBefore);

  const schedule = (cronSchedule) => ({ enabled: true, cronSchedule, tz: 'UTC', keepLastN: 2 });
  state.saved.set('cc_lake_compression_history', { id: 'cc_lake_compression_history', name: 'Lake compression - Stream volume history', query: 'x', schedule: schedule('15 */6 * * *') });
  state.saved.set('cc_lake_compression_files', { id: 'cc_lake_compression_files', name: 'Lake compression - files per Dataset', query: 'y', schedule: schedule('20 2 * * *') });
  html = await dom('/settings/preferences');
  expect(
    'a saved custom cron reopens as a custom schedule with a cron field per Search',
    has(html, 'Custom cron per Search') && has(html, 'Stream volume history cron (UTC)') && has(html, 'Files per Dataset cron (UTC)') && has(html, '4 runs a day'),
  );
  expect('saved searches from before the Search Pack show as outside it, to move on the next save', has(html, '(outside the Pack)') && has(html, 'Search Pack yet'));

  const shots = process.env.SMOKE_SCREENSHOTS;
  if (shots) {
    for (const [name, path] of [['overview', '/'], ['dataset', '/datasets/firewall_logs'], ['preferences', '/settings/preferences']]) {
      await chromeAt(path, `--screenshot=${join(shots, `${name}.png`)}`);
    }
    console.log(`Screenshots in ${shots}`);
  }
} finally {
  server.close();
}

if (failures.length > 0) {
  console.error(`\n${failures.length} smoke check(s) failed.`);
  process.exit(1);
}
console.log('\nAll smoke checks passed.');
