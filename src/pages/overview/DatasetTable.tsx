import { CustomTooltipTrigger, EMPTY_CELL_PLACEHOLDER, IconButton, Link, Progress, Table, Tag, Text, Tooltip, defineColumns } from '@capra/core';
import { WarningOutlined } from '@capra/icons';
import { useMemo } from 'react';
import { Link as RouterLink, useLocation } from 'react-router-dom';
import { formatDays, type DatasetRow } from '../../domain/coverage';
import { formatBytesIn, formatPercent, formatRatio, unitForColumn, type ByteUnit } from '../../domain/format';
import { SORTABLE_COLUMNS, stateInfo, type SortColumn, type SortDirection } from '../../domain/table';

const datasetPath = (id: string) => `/datasets/${encodeURIComponent(id)}`;

const placeholder = (value: string | number | undefined) => (value === undefined || value === '' ? EMPTY_CELL_PLACEHOLDER : value);

function RatioCell({ row }: { row: DatasetRow }) {
  if (row.ratio === undefined) return <>{EMPTY_CELL_PLACEHOLDER}</>;
  return (
    <span className="cell-inline">
      <span>
        {row.state === 'estimated' ? '≈ ' : ''}
        {formatRatio(row.ratio)}
        {row.percentSaved !== undefined && (
          <Text variant="body-sm-normal" color="secondary">
            {' '}
            ({formatPercent(row.percentSaved)} saved)
          </Text>
        )}
      </span>
      {row.warnings.length > 0 && (
        <Tooltip title={row.warnings.map((warning) => warning.message).join(' ')}>
          <IconButton icon={WarningOutlined} aria-label={`Warnings for ${row.id}`} variant="tertiary" size="sm" />
        </Tooltip>
      )}
    </span>
  );
}

function CoverageCell({ row }: { row: DatasetRow }) {
  if (row.coverageDays === undefined) return <>{EMPTY_CELL_PLACEHOLDER}</>;
  const percent = row.coverageTargetDays > 0 ? Math.min(100, (row.coverageDays / row.coverageTargetDays) * 100) : 0;
  return (
    <span className="cell-coverage">
      <Text variant="body-sm-normal">
        {formatDays(row.coverageDays)} / {formatDays(row.coverageTargetDays)}
      </Text>
      <Progress value={percent} size="sm" aria-label={`Measured share of the data ${row.id} holds`} />
    </span>
  );
}

function SizeDateCell({ row }: { row: DatasetRow }) {
  if (!row.metricsDate) return <>{EMPTY_CELL_PLACEHOLDER}</>;
  const stale = row.warnings.some((warning) => warning.kind === 'staleSize');
  return <Text color={stale ? 'warning' : 'inherit'}>{row.metricsDate}</Text>;
}

function StatusCell({ row }: { row: DatasetRow }) {
  const info = stateInfo(row.state);
  const extra = row.state === 'waiting' && row.missingGroups.length > 0 ? ` Install the Pack in: ${row.missingGroups.join(', ')}.` : '';
  return (
    <Tooltip title={`${info.description}${extra}`}>
      <CustomTooltipTrigger>
        <span role="button" tabIndex={0} className="tooltip-trigger" aria-label={`${info.label}: ${info.description}`}>
          <Tag color={info.color} size="sm">
            {info.label}
          </Tag>
        </span>
      </CustomTooltipTrigger>
    </Tooltip>
  );
}

/** `overview` is the Overview URL with its filter and sort, so the Dataset page can return to the same view. */
function buildColumns(storedUnit: ByteUnit, uncompressedUnit: ByteUnit, overview: string) {
  return defineColumns<DatasetRow>([
    {
      id: 'id',
      label: 'Dataset',
      allowsSorting: true,
      render: (value) => (
        <Link as={RouterLink} to={datasetPath(value)} state={{ overview }}>
          {value}
        </Link>
      ),
    },
    { id: 'format', label: 'Format', allowsSorting: true, render: (value) => placeholder(value) },
    { id: 'storageLocationId', label: 'Storage location', allowsSorting: true, render: (value) => placeholder(value) },
    { id: 'retentionDays', label: 'Retention (days)', allowsSorting: true, render: (value) => placeholder(value) },
    {
      id: 'storedBytes',
      label: 'Stored size',
      allowsSorting: true,
      render: (value) => (value === undefined ? EMPTY_CELL_PLACEHOLDER : formatBytesIn(value, storedUnit)),
    },
    {
      id: 'uncompressedBytes',
      label: 'Uncompressed size',
      allowsSorting: true,
      render: (value) => (value === undefined ? EMPTY_CELL_PLACEHOLDER : formatBytesIn(value, uncompressedUnit)),
    },
    { id: 'ratio', label: 'Ratio', allowsSorting: true, render: (_value, row) => <RatioCell row={row} /> },
    { id: 'coverageDays', label: 'Measured / held', allowsSorting: true, render: (_value, row) => <CoverageCell row={row} /> },
    { id: 'metricsDate', label: 'Size date (UTC)', allowsSorting: true, render: (_value, row) => <SizeDateCell row={row} /> },
    { id: 'state', label: 'Status', allowsSorting: true, render: (_value, row) => <StatusCell row={row} /> },
  ]);
}

const isSortColumn = (value: unknown): value is SortColumn => SORTABLE_COLUMNS.some((column) => column === value);

type DatasetTableProps = {
  rows: DatasetRow[];
  isLoading: boolean;
  sort: SortColumn;
  direction: SortDirection;
  onSortChange: (sort: SortColumn, direction: SortDirection) => void;
};

export function DatasetTable({ rows, isLoading, sort, direction, onSortChange }: DatasetTableProps) {
  const { search } = useLocation();
  const columns = useMemo(
    () =>
      buildColumns(
        unitForColumn(rows.map((row) => row.storedBytes)),
        unitForColumn(rows.map((row) => row.uncompressedBytes)),
        `/${search}`,
      ),
    [rows, search],
  );

  return (
    <Table
      aria-label="Lake Datasets"
      items={rows}
      columns={columns}
      visibleColumns={columns.map((column) => column.id)}
      isLoading={isLoading}
      sortDescriptor={{ column: sort, direction }}
      onSortChange={(descriptor) => {
        if (isSortColumn(descriptor.column)) onSortChange(descriptor.column, descriptor.direction);
      }}
    />
  );
}
