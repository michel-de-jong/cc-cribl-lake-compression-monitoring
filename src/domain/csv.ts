import type { DatasetRow } from './coverage.ts';

const COLUMNS: { header: string; value: (row: DatasetRow) => string | number | boolean | undefined }[] = [
  { header: 'dataset', value: (row) => row.id },
  { header: 'format', value: (row) => row.format },
  { header: 'storage_location', value: (row) => row.storageLocationId },
  { header: 'retention_days', value: (row) => row.retentionDays },
  { header: 'stored_bytes', value: (row) => row.storedBytes },
  { header: 'stored_size_date', value: (row) => row.metricsDate },
  { header: 'uncompressed_bytes', value: (row) => row.uncompressedBytes },
  { header: 'ratio', value: (row) => (row.ratio === undefined ? undefined : Number(row.ratio.toFixed(3))) },
  { header: 'percent_saved', value: (row) => (row.percentSaved === undefined ? undefined : Number((row.percentSaved * 100).toFixed(2))) },
  { header: 'measured_days', value: (row) => (row.coverageDays === undefined ? undefined : Number(row.coverageDays.toFixed(2))) },
  { header: 'held_days', value: (row) => Number(row.coverageTargetDays.toFixed(2)) },
  { header: 'ratio_is_estimate', value: (row) => (row.ratio === undefined ? undefined : row.state === 'estimated') },
  { header: 'status', value: (row) => row.state },
  { header: 'warnings', value: (row) => row.warnings.map((warning) => warning.message).join(' | ') },
];

function escapeCell(value: string | number | boolean | undefined): string {
  if (value === undefined) return '';
  const text = String(value);
  return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function toCsv(rows: DatasetRow[]): string {
  const lines = [COLUMNS.map((column) => column.header).join(',')];
  for (const row of rows) {
    lines.push(COLUMNS.map((column) => escapeCell(column.value(row))).join(','));
  }
  return `${lines.join('\r\n')}\r\n`;
}
