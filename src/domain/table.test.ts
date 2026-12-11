import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { DatasetRow } from './coverage.ts';
import { DEFAULT_VIEW, filterRows, sortRows, viewFromParams, viewToParams } from './table.ts';

const row = (id: string, overrides: Partial<DatasetRow> = {}): DatasetRow => ({
  id,
  format: 'json',
  storageLocationId: undefined,
  retentionDays: 30,
  storedBytes: undefined,
  metricsDate: undefined,
  uncompressedBytes: undefined,
  ratio: undefined,
  percentSaved: undefined,
  coverageDays: undefined,
  coverageTargetDays: 30,
  state: 'noFeed',
  warnings: [],
  feedGroups: [],
  missingGroups: [],
  feeds: [],
  daily: [],
  projectedStoredBytes: undefined,
  files: undefined,
  ...overrides,
});

describe('sortRows', () => {
  const rows = [row('b', { ratio: 2 }), row('a'), row('c', { ratio: 7 }), row('d', { ratio: 2 })];

  it('sorts numbers descending with missing values last and ties by id', () => {
    assert.deepEqual(
      sortRows(rows, 'ratio', 'descending').map((r) => r.id),
      ['c', 'b', 'd', 'a'],
    );
  });

  it('keeps missing values last when ascending', () => {
    assert.deepEqual(
      sortRows(rows, 'ratio', 'ascending').map((r) => r.id),
      ['b', 'd', 'c', 'a'],
    );
  });

  it('sorts state by severity order, not label', () => {
    const states = [row('x', { state: 'waiting' }), row('y', { state: 'measured' })];
    assert.deepEqual(
      sortRows(states, 'state', 'ascending').map((r) => r.id),
      ['y', 'x'],
    );
  });
});

describe('filterRows', () => {
  const rows = [row('web_logs', { state: 'measured' }), row('fw', { storageLocationId: 'Archive-S3', state: 'waiting' })];

  it('matches id or storage location case-insensitively', () => {
    assert.deepEqual(
      filterRows(rows, { query: 'archive', states: [] }).map((r) => r.id),
      ['fw'],
    );
  });

  it('filters by state', () => {
    assert.deepEqual(
      filterRows(rows, { query: '', states: ['measured'] }).map((r) => r.id),
      ['web_logs'],
    );
  });
});

describe('URL view state', () => {
  it('round-trips a non-default view', () => {
    const view = { query: 'web', states: ['waiting' as const, 'estimated' as const], sort: 'ratio' as const, direction: 'ascending' as const };
    assert.deepEqual(viewFromParams(viewToParams(view)), view);
  });

  it('omits defaults and ignores unknown values', () => {
    assert.equal(viewToParams(DEFAULT_VIEW).toString(), '');
    assert.deepEqual(viewFromParams(new URLSearchParams('sort=evil&dir=up&status=nope,measured')), {
      ...DEFAULT_VIEW,
      states: ['measured'],
    });
  });
});
