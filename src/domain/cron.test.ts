import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { checkCron } from './cron.ts';

const runs = (expression: string) => {
  const check = checkCron(expression);
  return check.ok ? [check.runsPerDay, check.everyDay] : check.error;
};

describe('checkCron', () => {
  it('counts the runs per day of the preset schedules', () => {
    assert.deepEqual(runs('5 * * * *'), [24, true]);
    assert.deepEqual(runs('5 */4 * * *'), [6, true]);
    assert.deepEqual(runs('5 */12 * * *'), [2, true]);
    assert.deepEqual(runs('20 2 * * *'), [1, true]);
  });

  it('accepts lists, ranges, steps, and month and weekday names', () => {
    assert.deepEqual(runs('0,30 8-17 * * *'), [20, true]);
    assert.deepEqual(runs('*/15 0 * * *'), [4, true]);
    assert.deepEqual(runs('10/20 * * * *'), [72, true]);
    assert.deepEqual(runs('0 6 * * MON-FRI'), [1, false]);
    assert.deepEqual(runs('0 0 1 jan,jul *'), [1, false]);
    assert.deepEqual(runs('  0   3  *  *  0  '), [1, false]);
  });

  it('rejects anything that is not a 5-field expression in range', () => {
    for (const bad of ['', '* * * *', '* * * * * *', '60 * * * *', '* 24 * * *', '* * 0 * *', '* * * 13 *', '* * * * 8', '*/0 * * * *', '5-1 * * * *', 'x * * * *', '1,,2 * * * *', '@daily']) {
      assert.equal(typeof runs(bad), 'string', bad);
    }
    assert.match(String(runs('61 * * * *')), /minute field "61"/);
  });
});
