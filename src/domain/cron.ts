type CronField = { name: string; min: number; max: number; names?: readonly string[] };

const FIELDS: readonly CronField[] = [
  { name: 'minute', min: 0, max: 59 },
  { name: 'hour', min: 0, max: 23 },
  { name: 'day of month', min: 1, max: 31 },
  { name: 'month', min: 1, max: 12, names: ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'] },
  { name: 'day of week', min: 0, max: 7, names: ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'] },
];

/** `runsPerDay` counts the runs on a day it runs; `everyDay` is false when the day or month fields skip days. */
export type CronCheck = { ok: true; runsPerDay: number; everyDay: boolean } | { ok: false; error: string };

function toValue(token: string, field: CronField): number | undefined {
  if (/^\d+$/.test(token)) return Number(token);
  const index = field.names?.indexOf(token.toUpperCase()) ?? -1;
  return index === -1 ? undefined : index + field.min;
}

function expand(text: string, field: CronField): Set<number> | undefined {
  const values = new Set<number>();
  for (const part of text.split(',')) {
    const match = /^(\*|[A-Za-z0-9]+(?:-[A-Za-z0-9]+)?)(?:\/(\d+))?$/.exec(part);
    if (!match) return undefined;
    const [, range, stepText] = match;
    const step = stepText === undefined ? 1 : Number(stepText);
    const [from, to] = range === '*' ? [undefined, undefined] : range.split('-');
    const start = from === undefined ? field.min : toValue(from, field);
    const end = range === '*' || (to === undefined && stepText !== undefined) ? field.max : to === undefined ? start : toValue(to, field);
    if (start === undefined || end === undefined || step < 1 || start < field.min || end > field.max || start > end) return undefined;
    for (let value = start; value <= end; value += step) values.add(value);
  }
  return values;
}

/** Checks a 5-field Unix cron expression, the format Cribl Search schedules use, and counts its runs per day. */
export function checkCron(expression: string): CronCheck {
  const parts = expression.trim().split(/\s+/);
  if (parts.length !== FIELDS.length) return { ok: false, error: 'Use 5 fields: minute, hour, day of month, month, day of week.' };
  const sets: Set<number>[] = [];
  for (const [index, field] of FIELDS.entries()) {
    const values = expand(parts[index], field);
    if (!values) return { ok: false, error: `The ${field.name} field "${parts[index]}" is not valid (${field.min} to ${field.max}).` };
    sets.push(values);
  }
  return { ok: true, runsPerDay: sets[0].size * sets[1].size, everyDay: parts.slice(2).every((part) => part === '*') };
}
