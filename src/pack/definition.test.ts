import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import versionStatus from '../__fixtures__/spec/version-status.json' with { type: 'json' };
import { METRICS_DATASET_ID, PACK } from '../config.ts';
import {
  buildPackComponents,
  dirtyGroupFiles,
  internalSourceState,
  METRICS_EVENT_FIELDS,
  pendingFiles,
  routeFilter,
  scopedCommitFiles,
  withAppRoute,
} from './definition.ts';

describe('METRICS_DATASET_ID', () => {
  it('avoids the prefixes and names Cribl Lake reserves', () => {
    for (const prefix of ['cribl_', 'metrics_', 'traces_', 'profiles_', 'lake_']) assert.ok(!METRICS_DATASET_ID.startsWith(prefix), prefix);
    assert.ok(!['main', 'metrics', 'traces', 'profiles', 'lake'].includes(METRICS_DATASET_ID));
  });
});

/** Evaluates a Cribl filter expression as plain JavaScript against one event. */
function matches(filter: string, event: Record<string, unknown>): boolean {
  const names = ['__inputId', '_metric', 'output'];
  return Boolean(new Function(...names, `return (${filter});`)(...names.map((name) => event[name])));
}

describe('PACK.version', () => {
  it('changes whenever what Setup installs changes', () => {
    const installed = { pack: { ...PACK, version: undefined }, components: buildPackComponents('wg1') };
    const fingerprint = createHash('sha256').update(JSON.stringify(installed)).digest('hex').slice(0, 16);
    assert.deepEqual(
      { version: PACK.version, fingerprint },
      { version: '1.2.0', fingerprint: '4c51a375e21b756f' },
      'The Pack, its Route, or its Destination changed: bump PACK.version in src/config.ts, then update both values here.',
    );
  });
});

describe('routeFilter', () => {
  const filter = routeFilter();
  const internal = { __inputId: 'criblmetrics:CriblMetrics' };

  it('keeps total.out_bytes of Cribl Lake Destinations from the Cribl Internal Source, with or without the cribl.logstream. prefix', () => {
    assert.equal(matches(filter, { ...internal, _metric: 'cribl.logstream.total.out_bytes', output: 'cribl_lake:web' }), true);
    assert.equal(matches(filter, { ...internal, _metric: 'total.out_bytes', output: 'cribl_lake:web' }), true);
    assert.equal(matches(filter, { __inputId: 'cribl:CriblLogs', _metric: 'total.out_bytes', output: 'cribl_lake:web' }), true);
  });

  it('drops other Destination types, which count bytes differently, and bare output IDs', () => {
    for (const output of ['s3:archive', 'splunk_lb:splunk', 'router:fanout', 'cribl_http:to_cloud', 'web']) {
      assert.equal(matches(filter, { ...internal, _metric: 'cribl.logstream.total.out_bytes', output }), false, output);
    }
  });

  it('drops other Sources, other metrics, events without an output, and the App’s own writer', () => {
    assert.equal(matches(filter, { __inputId: 'http:in_http', _metric: 'total.out_bytes', output: 'cribl_lake:web' }), false);
    assert.equal(matches(filter, { _metric: 'total.out_bytes', output: 'cribl_lake:web' }), false);
    assert.equal(matches(filter, { ...internal, _metric: 'cribl.logstream.total.out_events', output: 'cribl_lake:web' }), false);
    assert.equal(matches(filter, { ...internal, _metric: 'cribl.logstream.total.out_bytes' }), false);
    assert.equal(matches(filter, { ...internal, _metric: 'cribl.logstream.total.out_bytes', output: `cribl_lake:${PACK.outputId}` }), false);
  });
});

describe('withAppRoute', () => {
  const route = buildPackComponents('wg1').route;
  const table = { id: 'default', routes: [{ id: 'a', final: true }, { id: PACK.routeId, final: false }, { id: 'catch_all' }] };

  it('puts the App’s Route first, once, and keeps the other Routes in order', () => {
    assert.deepEqual(withAppRoute(table, route).routes.map((entry) => entry.id), [PACK.routeId, 'a', 'catch_all']);
  });

  it('removes the App’s Route', () => {
    assert.deepEqual(withAppRoute(table, undefined).routes.map((entry) => entry.id), ['a', 'catch_all']);
  });
});

describe('internalSourceState', () => {
  it('prefers the criblmetrics Source and reports when its events cannot reach Routes', () => {
    assert.equal(internalSourceState([{ id: 'CriblLogs', type: 'cribl' }, { id: 'CriblMetrics', type: 'criblmetrics' }]).source?.id, 'CriblMetrics');
    assert.equal(internalSourceState([{ id: 'in', type: 'http' }]).state, 'missing');
    assert.equal(internalSourceState([{ id: 'm', type: 'criblmetrics', disabled: true }]).state, 'disabled');
    assert.equal(internalSourceState([{ id: 'm', type: 'criblmetrics', sendToRoutes: false }]).state, 'quickConnect');
    assert.equal(internalSourceState([{ id: 'm', type: 'criblmetrics' }]).state, 'ok');
  });
});

describe('commit scoping', () => {
  const pack = `groups/wg1/default/${PACK.id}`;

  it('reads every changed path from a /version/status result', () => {
    assert.deepEqual(pendingFiles(versionStatus.items[0]), ['groups/default/local/cribl/pipelines/http_input/conf.yml']);
    assert.deepEqual(pendingFiles({ not_added: [`${pack}/`], files: [{ path: 'groups/wg1/local/cribl/routes.yml' }] }), [
      `${pack}/`,
      'groups/wg1/local/cribl/routes.yml',
    ]);
  });

  it('flags pending routes.yml and outputs.yml in the group only', () => {
    const pending = ['groups/wg1/local/cribl/routes.yml', 'groups/wg2/local/cribl/outputs.yml', `${pack}/default/pipelines/route.yml`, 'groups/wg1/local/cribl/inputs.yml'];
    assert.deepEqual(dirtyGroupFiles(pending, 'wg1'), ['groups/wg1/local/cribl/routes.yml']);
  });

  it('commits the Pack and what changed since the baseline, in this group only', () => {
    const baseline = new Set(['groups/wg1/local/cribl/inputs.yml', `${pack}/package.json`, `groups/wg1/default/${PACK.id}-other/package.json`]);
    const pending = [
      'groups/wg1/local/cribl/inputs.yml',
      'groups/wg1/local/cribl/routes.yml',
      `${pack}/package.json`,
      'groups/wg2/local/cribl/routes.yml',
      `groups/wg1/default/${PACK.id}-other/package.json`,
    ];
    assert.deepEqual(scopedCommitFiles(pending, baseline, 'wg1'), ['groups/wg1/local/cribl/routes.yml', `${pack}/package.json`]);
  });
});

describe('buildPackComponents', () => {
  const components = buildPackComponents('wg-"1"');

  it('writes the Worker Group as a safely quoted literal', () => {
    const evalFn = components.pipeline.conf.functions.find((fn) => fn.id === 'eval');
    assert.ok(evalFn && evalFn.id === 'eval');
    const group = evalFn.conf.add.find((field) => field.name === 'worker_group');
    assert.equal(group?.value, '"wg-\\"1\\""');
    assert.equal(new Function(`return ${group?.value};`)(), 'wg-"1"');
  });

  it('keeps exactly the fields the metrics Search reads', () => {
    const evalFn = components.pipeline.conf.functions.find((fn) => fn.id === 'eval');
    assert.ok(evalFn && evalFn.id === 'eval');
    assert.deepEqual(evalFn.conf.keep, [...METRICS_EVENT_FIELDS]);
    assert.deepEqual(evalFn.conf.remove, ['*']);
  });

  it('uses a time window that matches the Aggregations schema pattern', () => {
    const agg = components.pipeline.conf.functions.find((fn) => fn.id === 'aggregation');
    assert.ok(agg && agg.id === 'aggregation');
    assert.match(agg.conf.timeWindow, /\d+[sm]$/);
  });

  it('sends the group Route through the Pack to the App’s Lake writer, without stopping other Routes', () => {
    const [packRoute] = components.packRoutes.routes;
    assert.equal(packRoute.pipeline, components.pipeline.id);
    assert.equal(packRoute.output, '__group');
    assert.equal(components.route.pipeline, `pack:${PACK.id}`);
    assert.equal(components.route.output, components.output.id);
    assert.equal(components.route.final, false);
    assert.equal(components.output.destPath, 'cc_lake_compression_metrics');
  });
});
