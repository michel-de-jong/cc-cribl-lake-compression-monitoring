import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { findOldestDataMs, heldDays, isUsableAge } from './age.ts';
import { DAY_MS } from './dates.ts';

const NOW = Date.UTC(2026, 11, 10, 9, 0, 0);
const HOUR_MS = 3_600_000;

/** A Dataset whose oldest event is `ageHours` old; records the probes it answers. */
function datasetAged(ageHours: number | undefined) {
  const probes: number[] = [];
  const probe = async (hoursAgo: number) => {
    probes.push(hoursAgo);
    return ageHours !== undefined && ageHours > hoursAgo;
  };
  return { probe, probes };
}

describe('findOldestDataMs', () => {
  it('needs one probe for a Dataset that holds its full retention', async () => {
    const { probe, probes } = datasetAged(400 * 24);
    assert.equal(await findOldestDataMs(probe, 360, NOW), NOW - 360 * DAY_MS);
    assert.deepEqual(probes, [359 * 24]);
  });

  it('finds the oldest data to the hour with a binary search', async () => {
    const { probe, probes } = datasetAged(37.5 * 24);
    const oldest = await findOldestDataMs(probe, 365, NOW);
    assert.equal(oldest, NOW - (37 * 24 + 12) * HOUR_MS);
    assert.ok(probes.length <= 16, `${probes.length} probes`);
  });

  it('handles a Dataset only hours old', async () => {
    const { probe } = datasetAged(5);
    assert.equal(await findOldestDataMs(probe, 30, NOW), NOW - 5 * HOUR_MS);
  });

  it('returns undefined for a Dataset without data', async () => {
    const { probe } = datasetAged(undefined);
    assert.equal(await findOldestDataMs(probe, 30, NOW), undefined);
  });
});

describe('isUsableAge', () => {
  it('accepts a saved age only for the same retention', () => {
    const saved = { version: 1, retentionDays: 30, oldestMs: NOW - DAY_MS, checkedAt: NOW };
    assert.equal(isUsableAge(saved, 30), true);
    assert.equal(isUsableAge(saved, 60), false);
    assert.equal(isUsableAge({ ...saved, oldestMs: 'x' }, 30), false);
    assert.equal(isUsableAge(undefined, 30), false);
  });
});

describe('heldDays', () => {
  it('counts days up to the stored size date, capped at the retention', () => {
    assert.equal(heldDays(NOW - 10 * DAY_MS, NOW, 30), 10);
    assert.equal(heldDays(NOW - 100 * DAY_MS, NOW, 30), 30);
    assert.equal(heldDays(NOW + DAY_MS, NOW, 30), 0);
  });
});
