import { Alert, Breadcrumb, Breadcrumbs, Button, EmptyState, FilterToolbar, PageHeader, SelectPillter, Text } from '@capra/core';
import { Download, Reload } from '@capra/icons';
import { useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { METRICS_RETENTION_DAYS, SMALL_FILE_ADVICE } from '../config';
import { useMonitor, type MonitorActivity } from '../data/monitorState';
import { usePreferences } from '../data/preferencesState';
import { summarize } from '../domain/coverage';
import { toCsv } from '../domain/csv';
import { formatUtcDay } from '../domain/dates';
import { describeOrigin, isOutdated } from '../domain/freshness';
import { ROW_STATES, filterRows, sortRows, stateInfo, viewFromParams, viewToParams, type TableView } from '../domain/table';
import { useHostTheme } from '../host-theme';
import { downloadText } from '../ui/download';
import { DatasetTable } from './overview/DatasetTable';
import { LoadProblems } from './overview/LoadProblems';
import { SummaryCards } from './overview/SummaryCards';
import { UnmappedOutputs } from './overview/UnmappedOutputs';

const STATUS_OPTIONS = ROW_STATES.map((state) => ({ value: state, label: stateInfo(state).label }));

const ACTIVITY_TEXT: Record<MonitorActivity, string> = {
  checking: 'Checking for newer results…',
  scheduled: 'Loading the latest scheduled results…',
  live: 'Running Searches; this can take several minutes…',
};

export function OverviewPage() {
  const { data, source, activity, error, saveProblem, scheduleProblem, runSearches } = useMonitor();
  const { preferences } = usePreferences();
  const isLoading = activity !== undefined;
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const theme = useHostTheme();
  const view = viewFromParams(params);

  const updateView = (patch: Partial<TableView>) => setParams(viewToParams({ ...view, ...patch }), { replace: true });

  const allRows = useMemo(() => data?.rows ?? [], [data]);
  const visibleRows = useMemo(() => {
    const current = viewFromParams(params);
    return sortRows(filterRows(allRows, current), current.sort, current.direction);
  }, [allRows, params]);
  const summary = useMemo(() => summarize(allRows), [allRows]);

  const packWouldHelp = allRows.some((row) => row.state === 'estimated' && row.missingGroups.length > 0);
  const smallFileRows = allRows.filter((row) => row.files?.smallFiles);
  const [now] = useState(() => Date.now());
  const outdated = data !== undefined && source === 'snapshot' && !isLoading && isOutdated(data.origin, data.refreshedAt, now);
  const fromSchedule = data?.origin.kind === 'scheduled';

  const exportCsv = () => downloadText(`lake-compression-${formatUtcDay(Date.now())}.csv`, toCsv(visibleRows), 'text/csv;charset=utf-8');

  return (
    <div className="page">
      <PageHeader
        breadcrumbs={
          <Breadcrumbs>
            <Breadcrumb>Lake compression</Breadcrumb>
          </Breadcrumbs>
        }
        actions={
          <div className="header-actions">
            {(data || activity) && (
              <Text variant="body-sm-normal" color="secondary">
                {[data && describeOrigin(data.origin, data.refreshedAt, now), activity && ACTIVITY_TEXT[activity]].filter(Boolean).join(' · ')}
              </Text>
            )}
            <Button variant="secondary" leadingIcon={Download} onClick={exportCsv} disabled={visibleRows.length === 0}>
              Export CSV
            </Button>
            <Button variant="secondary" leadingIcon={Reload} onClick={runSearches} pending={activity === 'live'}>
              Run Searches now
            </Button>
          </div>
        }
      />
      <div className="page-body">
        {data && (fromSchedule || source === 'snapshot') && (
          <Text as="p" variant="body-sm-normal" color="secondary">
            {fromSchedule
              ? 'These are the cached results of the scheduled saved searches, so opening the App starts no Search.'
              : 'This is the view saved after the Searches last ran.'}{' '}
            Run Searches now measures again and can take several minutes.
          </Text>
        )}
        {scheduleProblem && (
          <Alert appearance="warning" title="Could not check for newer scheduled results">
            {scheduleProblem}
          </Alert>
        )}
        {error && (
          <Alert appearance="danger" title="Could not load compression data">
            {error}
          </Alert>
        )}
        {data && <LoadProblems problems={data.problems} title="Some data could not be loaded" />}
        {outdated && !scheduleProblem && (
          <Alert
            appearance="info"
            title={fromSchedule ? 'The scheduled Searches have not completed recently' : 'This view may be out of date'}
            action={{ label: fromSchedule ? 'Check the schedule' : 'Set up a schedule', onClick: () => navigate('/settings/preferences') }}
          >
            {fromSchedule
              ? 'Settings → Preferences shows the last run of each scheduled Search and why it failed. Run Searches now to measure without waiting.'
              : 'Run Searches now to measure again, or let a scheduled Search keep the Overview current so the App opens with recent results.'}
          </Alert>
        )}
        {saveProblem && (
          <Alert appearance="warning" title="Could not save this view for the next visit">
            {saveProblem}
          </Alert>
        )}
        {packWouldHelp && (
          <Alert appearance="info" title="Setup recommended" action={{ label: 'Open Setup', onClick: () => navigate('/settings/setup') }}>
            Some Datasets hold more days than Stream&apos;s own metrics keep (about 30), so part of their uncompressed size is estimated.
            Setup installs a small Pack in the Worker Groups that write to Cribl Lake and keeps {METRICS_RETENTION_DAYS} days of measured
            volume.
          </Alert>
        )}
        {smallFileRows.length > 0 && (
          <Alert appearance="warning" title={`${smallFileRows.length === 1 ? '1 Dataset writes' : `${smallFileRows.length} Datasets write`} small files`}>
            {smallFileRows.map((row) => row.id).join(', ')}: each file holds under a megabyte, so per-file overhead lowers the ratio and
            adds storage. On the Cribl Lake Destination, set Max file open time to {SMALL_FILE_ADVICE.maxFileOpenTimeSec} seconds and Max
            file idle time to {SMALL_FILE_ADVICE.maxFileIdleTimeSec} seconds. Open a Dataset for its numbers.
          </Alert>
        )}
        {summary.isEstimate && (
          <Alert appearance="warning" title="Ratios are estimates">
            Cribl Lake reports only the total stored size per Dataset, and the App has not measured every day of data it holds. For the
            days it has not measured, the App extrapolates from the average daily volume. This assumes a steady daily volume, so a ratio
            can be off when volume swings. A ratio becomes Measured once the measured days cover all the data the Dataset holds.
          </Alert>
        )}

        {data && data.datasetsLoaded && allRows.length === 0 ? (
          <EmptyState
            theme={theme}
            illustration="EmptyFolder"
            title="No Lake Datasets yet"
            description="Create a Dataset in Cribl Lake and send data to it from Stream. Its compression ratio appears here."
          />
        ) : (
          <>
            {data && <SummaryCards summary={summary} datasetCount={allRows.length} creditsPerGbMonth={preferences.creditsPerGbMonth} />}
            <section className="table-section" aria-label="Datasets">
              <FilterToolbar
                selectedKeys={new Set()}
                filterInputProps={{
                  'aria-label': 'Filter Datasets',
                  placeholder: 'Filter by Dataset, format, or storage location',
                  value: view.query,
                  onChange: (query) => updateView({ query }),
                }}
                renderActions={() => (
                  <SelectPillter
                    label="Status"
                    multiSelect
                    options={STATUS_OPTIONS}
                    selectedValues={view.states}
                    onChange={(values) => updateView({ states: ROW_STATES.filter((state) => values.includes(state)) })}
                    onClear={() => updateView({ states: [] })}
                  />
                )}
              />
              <DatasetTable
                rows={visibleRows}
                isLoading={isLoading && !data}
                sort={view.sort}
                direction={view.direction}
                onSortChange={(sort, direction) => updateView({ sort, direction })}
              />
              {data && allRows.length > 0 && visibleRows.length === 0 && (
                <Text as="p" variant="body-sm-normal" color="secondary">
                  No Datasets match the filter.
                </Text>
              )}
            </section>
            {data && <UnmappedOutputs outputs={data.unmapped} />}
          </>
        )}
      </div>
    </div>
  );
}
