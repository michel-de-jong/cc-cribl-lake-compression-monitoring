import { MIN_OBSERVED_HOURS } from '../config.ts';
import type { DatasetRow, RowState } from './coverage.ts';

export type SortDirection = 'ascending' | 'descending';

export const SORTABLE_COLUMNS = [
  'id',
  'format',
  'storageLocationId',
  'retentionDays',
  'storedBytes',
  'uncompressedBytes',
  'ratio',
  'coverageDays',
  'metricsDate',
  'state',
] as const satisfies readonly (keyof DatasetRow)[];

export type SortColumn = (typeof SORTABLE_COLUMNS)[number];

export const ROW_STATES: readonly RowState[] = ['measured', 'estimated', 'waiting', 'ageUnknown', 'noFeed', 'noStoredSize', 'metricsUnavailable'];

export type StateInfo = {
  label: string;
  color: 'success' | 'warning' | 'info' | 'default' | 'danger';
  description: string;
};

export function stateInfo(state: RowState): StateInfo {
  switch (state) {
    case 'measured':
      return { label: 'Measured', color: 'success', description: 'The volume of every day of data the Dataset holds was measured.' };
    case 'estimated':
      return {
        label: 'Estimated',
        color: 'warning',
        description:
          'Part of the uncompressed size is extrapolated from the average daily volume. Assumes a steady daily volume, so it can be off when volume swings.',
      };
    case 'waiting':
      return {
        label: 'Waiting for metrics',
        color: 'info',
        description: `A Stream Destination writes to this Dataset, but less than ${MIN_OBSERVED_HOURS} hour of volume has been measured for the data it holds.`,
      };
    case 'ageUnknown':
      return {
        label: 'Age unknown',
        color: 'danger',
        description:
          'The App could not find how many days of data this Dataset holds, so it shows no ratio. See the error above the table; Refresh retries.',
      };
    case 'noFeed':
      return {
        label: 'No Stream feed',
        color: 'default',
        description: 'No Cribl Lake Destination in Stream writes to this Dataset (for example, data from Edge, Search, or direct ingest). The App cannot measure its uncompressed size.',
      };
    case 'noStoredSize':
      return { label: 'No stored size', color: 'default', description: 'Cribl Lake has not reported a stored size for this Dataset yet.' };
    case 'metricsUnavailable':
      return { label: 'Metrics unavailable', color: 'danger', description: 'The Search for uncompressed bytes failed. See the error above the table.' };
    default: {
      const unhandled: never = state;
      throw new Error(`Unhandled state: ${String(unhandled)}`);
    }
  }
}

export type TableView = {
  query: string;
  states: RowState[];
  sort: SortColumn;
  direction: SortDirection;
};

export const DEFAULT_VIEW: TableView = { query: '', states: [], sort: 'storedBytes', direction: 'descending' };

const isSortColumn = (value: string | null): value is SortColumn => SORTABLE_COLUMNS.some((column) => column === value);
const isRowState = (value: string): value is RowState => ROW_STATES.some((state) => state === value);

export function viewFromParams(params: URLSearchParams): TableView {
  const sort = params.get('sort');
  const direction = params.get('dir');
  return {
    query: params.get('q') ?? '',
    states: (params.get('status') ?? '').split(',').filter(isRowState),
    sort: isSortColumn(sort) ? sort : DEFAULT_VIEW.sort,
    direction: direction === 'ascending' || direction === 'descending' ? direction : DEFAULT_VIEW.direction,
  };
}

export function viewToParams(view: TableView): URLSearchParams {
  const params = new URLSearchParams();
  if (view.query) params.set('q', view.query);
  if (view.states.length > 0) params.set('status', view.states.join(','));
  if (view.sort !== DEFAULT_VIEW.sort || view.direction !== DEFAULT_VIEW.direction) {
    params.set('sort', view.sort);
    params.set('dir', view.direction);
  }
  return params;
}

export function filterRows(rows: DatasetRow[], view: Pick<TableView, 'query' | 'states'>): DatasetRow[] {
  const query = view.query.trim().toLowerCase();
  return rows.filter((row) => {
    if (view.states.length > 0 && !view.states.includes(row.state)) return false;
    if (!query) return true;
    return [row.id, row.format, row.storageLocationId].some((value) => value?.toLowerCase().includes(query));
  });
}

function sortValue(row: DatasetRow, column: SortColumn): string | number | undefined {
  if (column === 'state') return ROW_STATES.indexOf(row.state);
  return row[column];
}

/** Rows without a value sort last in both directions. */
export function sortRows(rows: DatasetRow[], column: SortColumn, direction: SortDirection): DatasetRow[] {
  const sign = direction === 'ascending' ? 1 : -1;
  return [...rows].sort((a, b) => {
    const left = sortValue(a, column);
    const right = sortValue(b, column);
    if (left === undefined && right === undefined) return a.id.localeCompare(b.id);
    if (left === undefined) return 1;
    if (right === undefined) return -1;
    const order = typeof left === 'number' && typeof right === 'number' ? left - right : String(left).localeCompare(String(right));
    return order === 0 ? a.id.localeCompare(b.id) : sign * order;
  });
}
