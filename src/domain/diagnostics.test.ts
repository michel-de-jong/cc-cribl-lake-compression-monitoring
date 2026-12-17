import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { alignedWindow, bytesByDataset, bytesByOutput, compareVersions, crossCheck, eventsByDataset, fileSizeParts, fileSizeRow } from './diagnostics.ts';
import { formatBytes } from './format.ts';
import { buildOutputIndex } from './mapping.ts';

describe('compareVersions', () => {
  it('orders numerically, ignoring build suffixes', () => {
    assert.ok((compareVersions('4.21.1-abc123', '4.20.3') ?? 0) > 0);
    assert.ok((compareVersions('4.9.0', '4.20.3') ?? 0) < 0);
    assert.equal(compareVersions('4.20.3', '4.20.3'), 0);
    assert.equal(compareVersions('4.20', '4.20.0'), 0);
  });

  it('returns undefined for unparseable input', () => {
    assert.equal(compareVersions(undefined, '4.20.3'), undefined);
    assert.equal(compareVersions('dev', '4.20.3'), undefined);
  });
});

describe('crossCheck', () => {
  it('sums rows per output and computes the relative delta', () => {
    const pack = bytesByOutput(
      [
        { output: 'cribl_lake:a', bytes: 60 },
        { output: 'cribl_lake:a', bytes: '45' },
        { output: 'cribl_lake:b', bytes: 10 },
        { output: 42, bytes: 1 },
      ],
      'bytes',
    );
    const leader = bytesByOutput([{ output: 'cribl_lake:a', out: 100 }], 'out');
    assert.deepEqual(crossCheck(pack, leader), [
      { output: 'cribl_lake:a', packBytes: 105, leaderBytes: 100, delta: 0.05 },
      { output: 'cribl_lake:b', packBytes: 10, leaderBytes: 0, delta: undefined },
    ]);
  });
});

describe('alignedWindow', () => {
  it('ends on a 5-minute boundary at least the lag ago', () => {
    const now = Date.UTC(2026, 11, 9, 12, 13, 30);
    assert.deepEqual(alignedWindow(now, 60, 10), { startMs: Date.UTC(2026, 11, 9, 11, 0), endMs: Date.UTC(2026, 11, 9, 12, 0) });
  });
});

describe('eventsByDataset', () => {
  it('sums events per Dataset and keeps the Data Insights copy apart', () => {
    const index = buildOutputIndex([{ groupId: 'default', outputs: [{ id: 'web', type: 'cribl_lake', destPath: 'web_logs' }] }]);
    const rows = [
      { output: 'cribl_lake:web', worker_group: 'default', namespace: '', events: 2_000 },
      { output: 'cribl_lake:web', worker_group: 'default', namespace: 'data_insights', events: 1_990 },
      { output: 'cribl_lake:web', worker_group: 'other', events: 5 },
    ];
    assert.deepEqual(eventsByDataset(rows, index), [{ datasetId: 'web_logs', events: 2_000, duplicateEvents: 1_990 }]);
  });
});

describe('bytesByDataset', () => {
  it('sums bytes per Dataset through the output index', () => {
    const index = buildOutputIndex([{ groupId: 'wg1', outputs: [{ id: 'web', type: 'cribl_lake', destPath: 'web_logs' }] }]);
    const rows = [
      { output: 'cribl_lake:web', worker_group: 'wg1', bytes: 10 },
      { output: 'cribl_lake:web', worker_group: 'wg1', bytes: '5' },
      { output: 'cribl_lake:web', worker_group: 'other', bytes: 99 },
    ];
    assert.deepEqual([...bytesByDataset(rows, index)], [['web_logs', 15]]);
  });
});

describe('fileSizeRow', () => {
  const lowVolume = {
    datasetId: 'firewall_logs',
    format: 'parquet',
    files: 2_000,
    fileBytes: undefined,
    streamBytes: 9_000_000,
    storedBytes: 150_000_000,
    heldDays: 15,
  };

  it('flags the many small files of a low-volume Parquet Dataset', () => {
    const row = fileSizeRow(lowVolume);
    assert.ok(Math.abs(row.sentBytesPerFile! - 4_500) < 1);
    assert.ok(Math.abs(row.storedBytesPerFile! - 5_000) < 1);
    assert.equal(row.storedIsEstimate, true);
    assert.equal(row.smallFiles, true);
    assert.deepEqual(fileSizeParts(row), [`${formatBytes(4_500)} sent`, `about ${formatBytes(5_000)} stored`]);
  });

  it('uses the listed stored bytes of the files instead of the estimate', () => {
    const row = fileSizeRow({ ...lowVolume, fileBytes: 2_000_000 });
    assert.equal(row.storedBytesPerFile, 1_000);
    assert.equal(row.storedIsEstimate, false);
    assert.deepEqual(fileSizeParts(row), [`${formatBytes(4_500)} sent`, `${formatBytes(1_000)} stored`]);
  });

  it('falls back to the stored size per file when Stream bytes are unknown, and does not flag large files', () => {
    const row = fileSizeRow({ ...lowVolume, streamBytes: undefined, files: 2, heldDays: 10 });
    assert.equal(row.sentBytesPerFile, undefined);
    assert.equal(row.storedBytesPerFile, 7_500_000);
    assert.equal(row.smallFiles, false);
  });

  it('has no sizes without files', () => {
    const row = fileSizeRow({ ...lowVolume, files: 0, fileBytes: 0 });
    assert.equal(row.sentBytesPerFile, undefined);
    assert.equal(row.storedBytesPerFile, undefined);
    assert.equal(row.storedIsEstimate, false);
    assert.equal(row.smallFiles, false);
  });
});
