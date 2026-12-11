const UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'] as const;
export type ByteUnit = (typeof UNITS)[number];

const STEP = 1000;

export function unitFor(bytes: number): ByteUnit {
  let index = 0;
  let value = Math.abs(bytes);
  while (value >= STEP && index < UNITS.length - 1) {
    value /= STEP;
    index += 1;
  }
  return UNITS[index];
}

/** One unit for a whole column, chosen from its largest value, so cells never mix units. */
export function unitForColumn(values: (number | undefined)[]): ByteUnit {
  const max = values.reduce<number>((acc, value) => (value !== undefined && value > acc ? value : acc), 0);
  return unitFor(max);
}

export function formatBytesIn(bytes: number, unit: ByteUnit): string {
  const value = bytes / STEP ** UNITS.indexOf(unit);
  const digits = value !== 0 && value < 10 ? 2 : value < 100 ? 1 : 0;
  return `${value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })} ${unit}`;
}

export function formatBytes(bytes: number): string {
  return formatBytesIn(bytes, unitFor(bytes));
}

export function formatRatio(ratio: number): string {
  return `${ratio.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}:1`;
}

export function formatPercent(fraction: number): string {
  return `${(fraction * 100).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;
}
