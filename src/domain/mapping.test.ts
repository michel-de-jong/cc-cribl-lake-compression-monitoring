import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import specOutput from '../__fixtures__/spec/output-cribl-lake.json' with { type: 'json' };
import { parseUtcDay } from './dates.ts';
import { attributeMetrics, buildOutputIndex, dropDuplicateCopies, feedsByDataset, mergeMetricRows, normalizeOutputId } from './mapping.ts';

const index = buildOutputIndex([
  {
    groupId: 'wg1',
    outputs: [
      { id: 'lake_web', type: 'cribl_lake', destPath: 'web_logs' },
      { id: 'lake_dyn', type: 'cribl_lake', destPath: 'ignored', dynamicDataset: true },
    ],
  },
  { groupId: 'wg2', outputs: [{ id: 'lake_web', type: 'cribl_lake', destPath: 'web_logs' }] },
]);

describe('normalizeOutputId', () => {
  it('accepts both a bare ID and the type:id form', () => {
    assert.equal(normalizeOutputId('lake_web'), 'lake_web');
    assert.equal(normalizeOutputId('cribl_lake:lake_web'), 'lake_web');
    assert.equal(normalizeOutputId(' cribl_lake:lake_web '), 'lake_web');
  });
});

describe('buildOutputIndex', () => {
  it('reads the Dataset from destPath, or from dataset as in the spec example', () => {
    const fromExample = buildOutputIndex([{ groupId: 'g', outputs: [specOutput] }]);
    assert.equal([...fromExample.values()][0].datasetId, 'my-dataset');
  });

  it('groups feeding outputs per Dataset and skips dynamic Destinations', () => {
    const feeds = feedsByDataset(index);
    assert.deepEqual(
      feeds.get('web_logs')!.map((f) => f.groupId).sort(),
      ['wg1', 'wg2'],
    );
    assert.equal(feeds.has('ignored'), false);
  });
});

describe('attributeMetrics', () => {
  it('sums several outputs and Worker Groups per Dataset and day', () => {
    const { byDataset, unmapped } = attributeMetrics(
      [
        { output: 'cribl_lake:lake_web', worker_group: 'wg1', day: '2026-12-01', bytes: 100, first: 1_764_547_200 },
        { output: 'lake_web', worker_group: 'wg2', day: '2026-12-01', bytes: 50, first: 1_764_550_000 },
        { output: 'lake_web', worker_group: 'wg1', day: '2026-12-02', bytes: '25', first: 1_764_633_600 },
      ],
      index,
    );
    assert.deepEqual(unmapped, []);
    const web = byDataset.get('web_logs')!;
    assert.equal(web.dailyBytes.get(parseUtcDay('2026-12-01')!), 150);
    assert.equal(web.dailyBytes.get(parseUtcDay('2026-12-02')!), 25);
    assert.equal(web.earliestMetricMs, 1_764_547_200_000);
  });

  it('lists outputs that no longer exist or write to a dynamic Dataset instead of dropping them', () => {
    const { byDataset, unmapped } = attributeMetrics(
      [
        { output: 'cribl_lake:gone', worker_group: 'wg1', day: '2026-12-01', bytes: 10 },
        { output: 'cribl_lake:gone', worker_group: 'wg1', day: '2026-12-02', bytes: 5 },
        { output: 'cribl_lake:lake_dyn', worker_group: 'wg1', day: '2026-12-01', bytes: 7 },
        { output: 'lake_web', worker_group: 'wg3', day: '2026-12-01', bytes: 3 },
      ],
      index,
    );
    assert.equal(byDataset.size, 0);
    assert.deepEqual(unmapped, [
      { groupId: 'wg1', output: 'cribl_lake:gone', reason: 'unknownOutput', bytes: 15 },
      { groupId: 'wg1', output: 'cribl_lake:lake_dyn', reason: 'dynamicDataset', bytes: 7 },
      { groupId: 'wg3', output: 'lake_web', reason: 'unknownOutput', bytes: 3 },
    ]);
  });

  it('reports rows with missing or invalid fields', () => {
    const { unmapped } = attributeMetrics([{ output: 'lake_web', worker_group: 'wg1', day: 'not-a-day', bytes: 1 }], index);
    assert.equal(unmapped[0].reason, 'invalidRow');
  });
});

describe('mergeMetricRows', () => {
  it('keeps the larger value per output, Worker Group, and day, and the earliest first time', () => {
    const pack = [
      { output: 'lake_web', worker_group: 'wg1', day: '2026-12-09', bytes: 400, first: 1_765_270_800 },
      { output: 'lake_web', worker_group: 'wg1', day: '2026-12-10', bytes: 900, first: 1_765_324_800 },
    ];
    const history = [
      { output: 'cribl_lake:lake_web', worker_group: 'wg1', day: '2026-12-09', bytes: 1_000, first: 1_765_238_400 },
      { output: 'cribl_lake:lake_web', worker_group: 'wg2', day: '2026-12-09', bytes: 50, first: 1_765_238_400 },
    ];
    const merged = mergeMetricRows(pack, history);
    assert.equal(merged.length, 3);
    const day9 = merged.find((row) => row.worker_group === 'wg1' && row.day === '2026-12-09');
    assert.equal(day9?.bytes, 1_000);
    assert.equal(day9?.first, 1_765_238_400_000);
    assert.equal(merged.find((row) => row.day === '2026-12-10')?.bytes, 900);
  });

  it('passes rows it cannot key through, so attribution still reports them', () => {
    assert.equal(mergeMetricRows([{ bytes: 5 }], []).length, 1);
  });
});

describe('dropDuplicateCopies', () => {
  it('drops the Data Insights copy of cribl_metrics and keeps the rows without a namespace', () => {
    // Shape of a real 2026-12-05 day: one copy without a namespace, one under data_insights split by Source.
    const rows = [
      { output: 'cribl_lake:lake_web', worker_group: 'wg1', day: '2026-12-05', bytes: 4_422_722, namespace: '' },
      { output: 'cribl_lake:lake_web', worker_group: 'wg1', day: '2026-12-05', bytes: 4_066_456, namespace: 'data_insights' },
      { output: 'cribl_lake:lake_web', worker_group: 'wg1', day: '2026-12-05', bytes: 138_240, namespace: 'data_insights' },
      { output: 'cribl_lake:lake_web', worker_group: 'wg2', day: '2026-12-05', bytes: 10 },
    ];
    const kept = dropDuplicateCopies(rows);
    assert.deepEqual(kept.map((row) => row.bytes), [4_422_722, 10]);
    const byDataset = attributeMetrics(mergeMetricRows([], kept), index).byDataset;
    assert.equal(byDataset.get('web_logs')?.dailyBytes.get(parseUtcDay('2026-12-05')!), 4_422_732);
  });

  it('keeps rows under any other namespace', () => {
    assert.equal(dropDuplicateCopies([{ bytes: 1, namespace: 'something_new' }]).length, 1);
  });
});
