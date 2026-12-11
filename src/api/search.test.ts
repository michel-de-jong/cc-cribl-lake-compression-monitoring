import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { parseResultsPage, readJobStatus } from './search.ts';

const specPage = readFileSync(new URL('../__fixtures__/spec/search-results.ndjson', import.meta.url), 'utf8');

describe('readJobStatus', () => {
  it('reads the status from a job list response and from a bare status object', () => {
    assert.equal(readJobStatus({ items: [{ status: 'running' }] }), 'running');
    assert.equal(readJobStatus({ status: 'completed' }), 'completed');
    assert.equal(readJobStatus({ items: [] }), undefined);
  });
});

describe('parseResultsPage', () => {
  it('splits the documented NDJSON page into the header and events', () => {
    const { header, events } = parseResultsPage<Record<string, unknown>>(specPage);
    assert.equal(header?.isFinished, true);
    assert.equal(header?.totalEventCount, 2);
    assert.equal(events.length, 1);
    assert.equal(events[0]._raw, 'GET /healthz 200');
  });

  it('tolerates blank lines and a missing header', () => {
    const { header, events } = parseResultsPage('\n{"a":1}\n\n{"a":2}\n');
    assert.equal(header, undefined);
    assert.deepEqual(events, [{ a: 1 }, { a: 2 }]);
  });
});
