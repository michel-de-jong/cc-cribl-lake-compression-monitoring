import { Alert, Button, EMPTY_CELL_PLACEHOLDER, Modal, Table, Text, Toast, defineColumns, type Key } from '@capra/core';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { errorMessage, isForbidden } from '../../api/http';
import { listLakeDatasets } from '../../api/lake';
import { METRICS_DATASET_ID, METRICS_RETENTION_DAYS, PACK } from '../../config';
import { loadGroups, type GroupSummary, type LoadProblem } from '../../data/monitor';
import { ensureMetricsDataset, installInGroup, uninstallFromGroup, type DatasetResult, type GroupRun } from '../../setup/install';
import { LoadProblems } from '../overview/LoadProblems';
import { RunProgress } from './RunProgress';

type GroupItem = {
  id: string;
  name: string;
  lakeOutputs: number | undefined;
  pack: string;
  /** Only set when the Pack is installed; Capra shows a placeholder for empty cells. */
  uninstall: string | undefined;
};

const packLabel = (group: GroupSummary) => {
  if (group.pack === undefined) return 'Unknown (could not read Packs)';
  if (group.pack === null) return 'Not installed';
  return `Installed ${group.pack.version ?? ''}`.trim();
};

type Run = { kind: 'install' | 'uninstall'; run: GroupRun };

type SetupState = { groups: GroupSummary[]; problems: LoadProblem[]; datasetExists: boolean | undefined };

async function fetchSetupState(): Promise<SetupState> {
  const problems: LoadProblem[] = [];
  const [groups, datasets] = await Promise.all([
    loadGroups(problems),
    listLakeDatasets().catch((error: unknown) => {
      problems.push({ scope: 'Lake Datasets', message: errorMessage(error), forbidden: isForbidden(error) });
      return undefined;
    }),
  ]);
  return { groups, problems, datasetExists: datasets?.some((dataset) => dataset.id === METRICS_DATASET_ID) };
}

export function SetupTab() {
  const [groups, setGroups] = useState<GroupSummary[]>();
  const [problems, setProblems] = useState<LoadProblem[]>([]);
  const [datasetExists, setDatasetExists] = useState<boolean>();
  const [isLoading, setIsLoading] = useState(true);
  const [selected, setSelected] = useState<Set<string>>();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [uninstallTarget, setUninstallTarget] = useState<string>();
  const [isRunning, setIsRunning] = useState(false);
  const [datasetResult, setDatasetResult] = useState<DatasetResult>();
  const [runs, setRuns] = useState<Record<string, Run>>({});

  const apply = useCallback((state: SetupState) => {
    setGroups(state.groups);
    setProblems(state.problems);
    setDatasetExists(state.datasetExists);
    setSelected((current) => current ?? new Set(state.groups.filter((group) => (group.lakeOutputs?.length ?? 0) > 0).map((group) => group.id)));
    setIsLoading(false);
  }, []);

  useEffect(() => {
    let active = true;
    void fetchSetupState().then((state) => {
      if (active) apply(state);
    });
    return () => {
      active = false;
    };
  }, [apply]);

  const reload = async () => {
    setIsLoading(true);
    apply(await fetchSetupState());
  };

  const items = useMemo<GroupItem[]>(
    () =>
      (groups ?? []).map((group) => ({
        id: group.id,
        name: group.name,
        lakeOutputs: group.lakeOutputs?.length,
        pack: packLabel(group),
        uninstall: group.pack ? group.id : undefined,
      })),
    [groups],
  );

  const columns = useMemo(
    () =>
      defineColumns<GroupItem>([
        { id: 'id', label: 'Worker Group' },
        { id: 'lakeOutputs', label: 'Cribl Lake Destinations', render: (value) => (value === undefined ? EMPTY_CELL_PLACEHOLDER : value) },
        { id: 'pack', label: `Pack ${PACK.id}` },
        {
          id: 'uninstall',
          label: 'Actions',
          render: (groupId) => (
            <Button variant="tertiary" appearance="danger" size="sm" disabled={isRunning} onClick={() => setUninstallTarget(groupId)}>
              Uninstall
            </Button>
          ),
        },
      ]),
    [isRunning],
  );

  const selectedIds = items.filter((item) => selected?.has(item.id)).map((item) => item.id);

  const record = (kind: Run['kind']) => (run: GroupRun) => setRuns((current) => ({ ...current, [run.groupId]: { kind, run } }));

  const install = async () => {
    setConfirmOpen(false);
    setIsRunning(true);
    setRuns({});
    const dataset = await ensureMetricsDataset();
    setDatasetResult(dataset);
    let failures = 0;
    if (dataset.state === 'failed') {
      failures = selectedIds.length;
    } else {
      for (const groupId of selectedIds) {
        if (!(await installInGroup(groupId, record('install')))) failures += 1;
      }
    }
    setIsRunning(false);
    if (failures === 0) Toast.success(`Pack installed in ${selectedIds.length} Worker Groups. First ratios appear in 5 to 10 minutes.`);
    else Toast.error(`Setup did not finish in ${failures} of ${selectedIds.length} Worker Groups. See the details below.`);
    await reload();
  };

  const uninstall = async (groupId: string) => {
    setUninstallTarget(undefined);
    setIsRunning(true);
    setDatasetResult(undefined);
    setRuns({});
    const ok = await uninstallFromGroup(groupId, record('uninstall'));
    setIsRunning(false);
    if (ok) Toast.success(`Pack removed from ${groupId}.`);
    else Toast.error(`Uninstall did not finish in ${groupId}. See the details below.`);
    await reload();
  };

  const onSelectionChange = (keys: 'all' | Set<Key>) => {
    setSelected(keys === 'all' ? new Set(items.map((item) => item.id)) : new Set([...keys].map(String)));
  };

  return (
    <div className="stack">
      <Text as="p" color="secondary">
        Setup installs the Pack <code>{PACK.id}</code> in the Worker Groups you select, with a Route that feeds it the bytes each
        Destination sends (from the built-in Cribl Internal metrics Source) and a Destination that writes them to the Lake Dataset{' '}
        <code>{METRICS_DATASET_ID}</code>. Run it again at any time to repair or update an installation.
      </Text>

      <LoadProblems problems={problems} title="Some Worker Group details could not be loaded" />

      {datasetExists === false && (
        <Alert appearance="info" layout="inline">
          {`The Lake Dataset ${METRICS_DATASET_ID} does not exist yet. Setup creates it (${METRICS_RETENTION_DAYS} days retention, JSON).`}
        </Alert>
      )}

      <Table
        aria-label="Stream Worker Groups"
        items={items}
        columns={columns}
        visibleColumns={columns.map((column) => column.id)}
        isLoading={isLoading && !groups}
        selectionMode="multiple"
        selectedKeys={new Set(selectedIds)}
        onSelectionChange={onSelectionChange}
      />
      {groups && groups.length === 0 && !isLoading && (
        <Text as="p" color="secondary">
          No Stream Worker Groups found. If your Workspace has Worker Groups, the App cannot see them: check its permissions and run Diagnostics.
        </Text>
      )}

      <div className="actions-row">
        <Button variant="primary" disabled={selectedIds.length === 0 || isRunning} pending={isRunning} onClick={() => setConfirmOpen(true)}>
          {selectedIds.length === 1 ? 'Install in 1 Worker Group' : `Install in ${selectedIds.length} Worker Groups`}
        </Button>
        <Button variant="secondary" disabled={isRunning} onClick={() => void reload()}>
          Reload
        </Button>
      </div>

      {datasetResult && (
        <Alert appearance={datasetResult.state === 'failed' ? 'danger' : 'success'} layout="inline">
          {datasetResult.state === 'failed' ? `Could not create ${METRICS_DATASET_ID}: ${datasetResult.message} The Pack was not installed.` : datasetResult.message}
        </Alert>
      )}
      {Object.values(runs).map(({ kind, run }) => (
        <RunProgress key={run.groupId} run={run} title={`${kind === 'install' ? 'Install in' : 'Uninstall from'} ${run.groupId}`} />
      ))}

      <Modal
        isOpen={confirmOpen}
        onIsOpenChange={setConfirmOpen}
        title="Install compression metrics"
        confirmButtonText="Install and deploy"
        cancelButtonText="Cancel"
        onConfirm={() => void install()}
      >
        <div className="stack">
          <Text as="p">This changes your Workspace:</Text>
          <ol className="numbered-list">
            <li>
              {datasetExists
                ? `Keep the existing Lake Dataset ${METRICS_DATASET_ID}.`
                : `Create the Lake Dataset ${METRICS_DATASET_ID} (${METRICS_RETENTION_DAYS} days retention, JSON).`}
            </li>
            <li>
              {`In ${selectedIds.join(', ')}: create or update the Pack ${PACK.id} ${PACK.version} (a ${PACK.rollupWindow} rollup Pipeline) and the Cribl Lake Destination ${PACK.outputId}, which writes to ${METRICS_DATASET_ID}. An installed Pack with another version is removed and created again at ${PACK.version}, with the App's Route taken out meanwhile and put back, in the same commit.`}
            </li>
            <li>
              {`Add the Route ${PACK.routeId} at the top of the ${PACK.routeTable} routing table. It copies total.out_bytes of Cribl Lake Destinations from the built-in Cribl Internal metrics Source through the Pack. It is not final, so your other Routes still receive every event. The Source itself is not changed.`}
            </li>
            <li>
              Commit only the Pack and these changes. Other pending changes stay uncommitted; a group whose routes.yml or outputs.yml
              already has uncommitted changes is skipped.
            </li>
            <li>Deploy that commit to every Worker in the group and wait until the Workers run it.</li>
          </ol>
          <Text as="p" variant="body-sm-normal" color="secondary">
            Worker Groups are processed one at a time. The metrics Dataset grows with the number of Cribl Lake Destinations; see
            Diagnostics for the measured volume.
          </Text>
        </div>
      </Modal>

      <Modal
        isOpen={uninstallTarget !== undefined}
        onIsOpenChange={(open) => !open && setUninstallTarget(undefined)}
        title={`Uninstall the Pack from ${uninstallTarget ?? ''}?`}
        footer={
          <div className="actions-row actions-row--end">
            <Button variant="secondary" onClick={() => setUninstallTarget(undefined)}>
              Cancel
            </Button>
            <Button variant="primary" appearance="danger" onClick={() => uninstallTarget && void uninstall(uninstallTarget)}>
              Uninstall and deploy
            </Button>
          </div>
        }
      >
        <div className="stack">
          <Text as="p">
            {`This removes the Route ${PACK.routeId}, the Destination ${PACK.outputId}, and the Pack ${PACK.id} from ${uninstallTarget ?? ''}, commits only those removals, and deploys them to the group.`}
          </Text>
          <Text as="p">
            {`This cannot be undone; run Setup again to reinstall. Collection stops for this group, and Datasets it feeds show a warning until the Pack is installed again. Metrics already written stay in ${METRICS_DATASET_ID} until their retention ends; the Dataset itself is not deleted.`}
          </Text>
        </div>
      </Modal>
    </div>
  );
}
