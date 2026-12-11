import { Alert, Breadcrumb, Breadcrumbs, Button, Card, EMPTY_CELL_PLACEHOLDER, EmptyState, PageHeader, Spinner, Tag, Text } from '@capra/core';
import { ArrowLeft } from '@capra/icons';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { SMALL_FILE_ADVICE } from '../config';
import { useMonitor } from '../data/monitorState';
import { usePreferences } from '../data/preferencesState';
import { formatCredits, monthlyCredits } from '../domain/cost';
import { formatDays, type DatasetRow } from '../domain/coverage';
import { formatBytes, formatPercent, formatRatio } from '../domain/format';
import { stateInfo } from '../domain/table';
import { useHostTheme } from '../host-theme';
import { DailyBars } from '../ui/DailyBars';
import { MetricCard } from './overview/SummaryCards';

const orDash = (value: string | undefined) => value ?? EMPTY_CELL_PLACEHOLDER;

function Facts({ items }: { items: [string, string][] }) {
  return (
    <dl className="facts">
      {items.map(([term, value]) => (
        <div key={term} className="facts__row">
          <dt>
            <Text variant="body-sm-normal" color="secondary">
              {term}
            </Text>
          </dt>
          <dd>
            <Text variant="body-sm-normal">{value}</Text>
          </dd>
        </div>
      ))}
    </dl>
  );
}

function GrowthCard({ row, rate }: { row: DatasetRow; rate: number }) {
  const cost = (bytes: number | undefined) => (bytes === undefined ? undefined : `≈ ${formatCredits(monthlyCredits(bytes, rate))} per month`);
  const grows = row.projectedStoredBytes !== undefined && row.storedBytes !== undefined && row.projectedStoredBytes > row.storedBytes * 1.01;
  const dailyAverage = row.daily.length > 0 ? row.daily.reduce((sum, [, bytes]) => sum + bytes, 0) / row.daily.length : undefined;
  return (
    <Card>
      <Card.Header>
        <Card.Title>Growth and cost</Card.Title>
        <Card.Description>Estimates at {rate} credits per GB per month. Actual usage is in FinOps Center.</Card.Description>
      </Card.Header>
      <Card.Content>
        <Facts
          items={[
            ['Storage cost now', orDash(cost(row.storedBytes))],
            [
              `At full retention (${row.retentionDays ?? '?'} days)`,
              row.projectedStoredBytes === undefined
                ? 'Unknown until the days of data the Dataset holds are known'
                : grows
                  ? `${formatBytes(row.projectedStoredBytes)} stored, ${cost(row.projectedStoredBytes)}`
                  : 'Already holds its full retention',
            ],
            ['Stored uncompressed it would cost', orDash(cost(row.uncompressedBytes))],
            ['Average daily volume Stream sent', dailyAverage === undefined ? EMPTY_CELL_PLACEHOLDER : formatBytes(dailyAverage)],
          ]}
        />
      </Card.Content>
    </Card>
  );
}

function FilesCard({ row }: { row: DatasetRow }) {
  const files = row.files;
  return (
    <Card>
      <Card.Header>
        <Card.Title>File sizes</Card.Title>
        <Card.Description>
          {files
            ? `Files written in the 24 hours before ${new Date(files.ranAt).toLocaleString()}.`
            : 'Run Settings → Diagnostics → File sizes, or turn on the daily files Search in Settings → Preferences.'}
        </Card.Description>
      </Card.Header>
      {files && (
        <Card.Content>
          <div className="stack">
            <Facts
              items={[
                ['Files per day', Math.round(files.files).toLocaleString('en-US')],
                ['Events per file', files.eventsPerFile === undefined ? EMPTY_CELL_PLACEHOLDER : Math.round(files.eventsPerFile).toLocaleString('en-US')],
                ['Sent per file', files.sentBytesPerFile === undefined ? EMPTY_CELL_PLACEHOLDER : formatBytes(files.sentBytesPerFile)],
                ['Stored per file (average)', files.storedBytesPerFile === undefined ? EMPTY_CELL_PLACEHOLDER : formatBytes(files.storedBytesPerFile)],
              ]}
            />
            {files.smallFiles ? (
              <Alert appearance="warning" title="Small files">
                Per-file overhead lowers the ratio and adds storage. On the Cribl Lake Destination, set Max file open time to{' '}
                {SMALL_FILE_ADVICE.maxFileOpenTimeSec} seconds and Max file idle time to {SMALL_FILE_ADVICE.maxFileIdleTimeSec} seconds.
              </Alert>
            ) : (
              <Text variant="body-sm-normal" color="secondary" as="p">
                Files are large enough that per-file overhead does not dominate.
              </Text>
            )}
          </div>
        </Card.Content>
      )}
    </Card>
  );
}

function FeedsCard({ row }: { row: DatasetRow }) {
  return (
    <Card>
      <Card.Header>
        <Card.Title>Stream feeds</Card.Title>
        <Card.Description>Cribl Lake Destinations that write to this Dataset.</Card.Description>
      </Card.Header>
      <Card.Content>
        {row.feeds.length === 0 ? (
          <Text variant="body-sm-normal" color="secondary" as="p">
            No Stream Destination writes to this Dataset.
          </Text>
        ) : (
          <ul className="plain-list">
            {row.feeds.map((feed) => (
              <li key={`${feed.groupId}/${feed.outputId}`}>
                <Text variant="body-sm-normal">
                  {feed.groupId} / {feed.outputId}
                  {row.missingGroups.includes(feed.groupId) ? ' (no Pack: only about 30 days of history)' : ''}
                </Text>
              </li>
            ))}
          </ul>
        )}
      </Card.Content>
    </Card>
  );
}

function DatasetDetail({ row, rate }: { row: DatasetRow; rate: number }) {
  const info = stateInfo(row.state);
  const ratio = row.ratio === undefined ? EMPTY_CELL_PLACEHOLDER : `${row.state === 'estimated' ? '≈ ' : ''}${formatRatio(row.ratio)}`;
  return (
    <>
      <div className="actions-row">
        <Tag color={info.color}>{info.label}</Tag>
        <Text variant="body-sm-normal" color="secondary">
          {info.description}
        </Text>
      </div>
      {row.warnings.map((warning) => (
        <Alert key={warning.kind} appearance={warning.kind === 'estimated' ? 'info' : 'warning'} title={warningTitle(warning.kind)}>
          {warning.message}
        </Alert>
      ))}
      <div className="metric-grid">
        <MetricCard title="Stored size" value={row.storedBytes === undefined ? EMPTY_CELL_PLACEHOLDER : formatBytes(row.storedBytes)} description={`Size date ${orDash(row.metricsDate)} (UTC).`} />
        <MetricCard
          title="Uncompressed size"
          value={row.uncompressedBytes === undefined ? EMPTY_CELL_PLACEHOLDER : formatBytes(row.uncompressedBytes)}
          description="Bytes Stream sent for the data the Dataset holds."
        />
        <MetricCard title="Compression ratio" value={ratio} description={row.percentSaved === undefined ? info.label : `${formatPercent(row.percentSaved)} smaller than raw.`} />
        <MetricCard
          title="Measured / held"
          value={row.coverageDays === undefined ? EMPTY_CELL_PLACEHOLDER : `${formatDays(row.coverageDays)} / ${formatDays(row.coverageTargetDays)}`}
          description={`Retention ${row.retentionDays ?? '?'} days.`}
        />
      </div>
      <Card>
        <Card.Header>
          <Card.Title>Daily volume Stream sent</Card.Title>
          <Card.Description>Uncompressed bytes per UTC day, before Cribl Lake compresses them.</Card.Description>
        </Card.Header>
        <Card.Content>
          <DailyBars daily={row.daily} label={`Daily volume Stream sent to ${row.id}`} />
        </Card.Content>
      </Card>
      <div className="detail-grid">
        <GrowthCard row={row} rate={rate} />
        <FilesCard row={row} />
        <FeedsCard row={row} />
        <Card>
          <Card.Header>
            <Card.Title>Dataset</Card.Title>
          </Card.Header>
          <Card.Content>
            <Facts
              items={[
                ['Format', orDash(row.format)],
                ['Storage location', orDash(row.storageLocationId)],
                ['Retention', row.retentionDays === undefined ? EMPTY_CELL_PLACEHOLDER : `${row.retentionDays} days`],
                ['Size date (UTC)', orDash(row.metricsDate)],
              ]}
            />
          </Card.Content>
        </Card>
      </div>
    </>
  );
}

function warningTitle(kind: DatasetRow['warnings'][number]['kind']): string {
  switch (kind) {
    case 'estimated':
      return 'Estimated';
    case 'missingGroups':
      return 'Worker Groups without the Pack';
    case 'staleSize':
      return 'Stored size is out of date';
    case 'storedExceedsRaw':
      return 'Stored size exceeds uncompressed size';
    case 'smallFiles':
      return 'Small files';
    default: {
      const unreachable: never = kind;
      return String(unreachable);
    }
  }
}

/** The Overview the Dataset link came from, with its filter and sort; the plain Overview when the page was opened directly. */
function overviewPath(state: unknown): string {
  const overview = (state as { overview?: unknown } | null)?.overview;
  return typeof overview === 'string' && overview.startsWith('/') ? overview : '/';
}

export function DatasetPage() {
  const { id = '' } = useParams();
  const { state } = useLocation();
  const navigate = useNavigate();
  const { data, activity, error } = useMonitor();
  const { preferences } = usePreferences();
  const theme = useHostTheme();
  const row = data?.rows.find((candidate) => candidate.id === id);
  const overview = overviewPath(state);

  return (
    <div className="page">
      <PageHeader
        breadcrumbs={
          <Breadcrumbs>
            <Breadcrumb href={overview}>Lake compression</Breadcrumb>
            <Breadcrumb>{id}</Breadcrumb>
          </Breadcrumbs>
        }
      />
      <div className="page-body">
        <div className="actions-row">
          <Button variant="tertiary" leadingIcon={ArrowLeft} onClick={() => navigate(overview)}>
            Back to Overview
          </Button>
        </div>
        {error && (
          <Alert appearance="danger" title="Could not load compression data">
            {error}
          </Alert>
        )}
        {row ? (
          <DatasetDetail row={row} rate={preferences.creditsPerGbMonth} />
        ) : !data && activity ? (
          <Spinner aria-label="Loading the Dataset" />
        ) : (
          <EmptyState theme={theme} illustration="EmptyFolder" title="Dataset not found" description={`No Lake Dataset named ${id} is monitored.`} />
        )}
      </div>
    </div>
  );
}
