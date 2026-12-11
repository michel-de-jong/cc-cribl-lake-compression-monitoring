import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { DatasetRow } from './coverage.ts';
import { toCsv } from './csv.ts';
import { formatBytesIn, formatPercent, formatRatio, unitForColumn } from './format.ts';
import { buildHistoryQuery, buildMetricsQuery } from './query.ts';

const row: DatasetRow = {
  id: 'web_logs',
  format: 'json',
  storageLocationId: 'default',
  retentionDays: 30,
  storedBytes: 1_000,
  metricsDate: '2026-12-08',
  uncompressedBytes: 3_000,
  ratio: 3,
  percentSaved: 2 / 3,
  coverageDays: 10,
  coverageTargetDays: 30,
  state: 'estimated',
  warnings: [{ kind: 'estimated', message: 'Estimated: 10 d measured, the rest extrapolated.' }],
  feedGroups: ['wg1'],
  missingGroups: [],
  feeds: [],
  daily: [],
  projectedStoredBytes: undefined,
  files: undefined,
};

describe('toCsv', () => {
  it('carries retention, measured and held days, the estimate flag, and warnings with every ratio', () => {
    const [header, line] = toCsv([row]).trim().split('\r\n');
    assert.equal(
      header,
      'dataset,format,storage_location,retention_days,stored_bytes,stored_size_date,uncompressed_bytes,ratio,percent_saved,measured_days,held_days,ratio_is_estimate,status,warnings',
    );
    assert.equal(line, 'web_logs,json,default,30,1000,2026-12-08,3000,3,66.67,10,30,true,estimated,"Estimated: 10 d measured, the rest extrapolated."');
  });

  it('escapes quotes and leaves unknown values empty', () => {
    const csv = toCsv([{ ...row, id: 'a"b', ratio: undefined, percentSaved: undefined, uncompressedBytes: undefined, warnings: [] }]);
    assert.match(csv, /^.*\r\n"a""b",json,default,30,1000,2026-12-08,,,,10,30,,estimated,\r\n$/s);
  });
});

describe('format', () => {
  it('uses one unit per column', () => {
    const unit = unitForColumn([1_500, 2_500_000_000, undefined]);
    assert.equal(unit, 'GB');
    assert.equal(formatBytesIn(1_500, unit), '0.00 GB');
    assert.equal(formatBytesIn(2_500_000_000, unit), '2.50 GB');
  });

  it('formats ratio and percent', () => {
    assert.equal(formatRatio(7.25), '7.3:1');
    assert.equal(formatPercent(0.8621), '86.2%');
  });
});

describe('metrics query', () => {
  it('reads the fields the Pack writes and groups by output, Worker Group, and day', () => {
    const query = buildMetricsQuery();
    assert.match(query, /^dataset="cc_lake_compression_metrics" metric_name="lake_out_bytes"/);
    assert.match(query, /where output startswith "cribl_lake:"/);
    assert.match(query, /summarize bytes=sum\(bytes\), first=min\(_time\) by output, worker_group, day/);
  });

  it('reads total.out_bytes for Cribl Lake Destinations from cribl_metrics, without the own writer Destination', () => {
    const query = buildHistoryQuery();
    assert.match(query, /^dataset="cribl_metrics"/);
    assert.match(query, /by output, worker_group, day, namespace$/);
    assert.match(query, /metric == "total\.out_bytes" and output startswith "cribl_lake:" and output != "cribl_lake:lake_compression_metrics_writer"/);
    assert.match(query, /summarize bytes=sum\(bytes\), first=min\(_time\) by output, worker_group, day/);
  });
});
