import { errorMessage, isForbidden } from '../api/http.ts';
import { createLakeDataset, listLakeDatasets } from '../api/lake.ts';
import {
  commitFiles,
  createEmptyPack,
  createOutput,
  createPackPipeline,
  deleteOutput,
  deletePack,
  deletePackOutput,
  deployCommit,
  getRouteTable,
  getStreamGroup,
  getVersionStatus,
  listInputs,
  listLakeOutputs,
  listPackItems,
  listPacks,
  updateOutput,
  updatePackPipeline,
  updatePackRoutes,
  updateRouteTable,
} from '../api/stream.ts';
import { DEPLOY_POLL_INTERVAL_MS, DEPLOY_POLL_TIMEOUT_MS, METRICS_DATASET_ID, METRICS_RETENTION_DAYS, PACK } from '../config.ts';
import {
  buildPackComponents,
  dirtyGroupFiles,
  internalSourceState,
  pendingFiles,
  scopedCommitFiles,
  withAppRoute,
} from '../pack/definition.ts';

export type StepState = 'pending' | 'running' | 'done' | 'skipped' | 'failed';

export type StepStatus = {
  label: string;
  state: StepState;
  detail?: string;
};

export type GroupRun = {
  groupId: string;
  steps: StepStatus[];
  committedFiles: string[];
};

type Reporter = (run: GroupRun) => void;

type StepApi = { skip: (detail: string) => void; note: (detail: string) => void };

class StepFailed extends Error {}

/** Runs labelled steps in order, reporting each state change; stops at the first failure. */
async function runSteps(
  groupId: string,
  labels: string[],
  work: ((step: StepApi) => Promise<void>)[],
  report: Reporter,
  committedFiles: string[],
): Promise<boolean> {
  const steps: StepStatus[] = labels.map((label) => ({ label, state: 'pending' }));
  const emit = () => report({ groupId, steps: steps.map((step) => ({ ...step })), committedFiles: [...committedFiles] });
  emit();
  for (let i = 0; i < work.length; i += 1) {
    steps[i] = { ...steps[i], state: 'running' };
    emit();
    let skipped: string | undefined;
    let note: string | undefined;
    try {
      await work[i]({ skip: (detail) => (skipped = detail), note: (detail) => (note = detail) });
      steps[i] = skipped !== undefined ? { ...steps[i], state: 'skipped', detail: skipped } : { ...steps[i], state: 'done', detail: note };
      emit();
    } catch (error) {
      steps[i] = { ...steps[i], state: 'failed', detail: errorMessage(error) };
      emit();
      return false;
    }
  }
  return true;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** True when two commit hashes name the same commit; Cribl reports deployed versions as short hashes. */
export function sameCommit(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b) return false;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return short.length >= 7 && long.startsWith(short);
}

const alreadyExists = (error: unknown) => /already exists|conflicts with existing|exists already|duplicate/i.test(errorMessage(error));
const nothingToCommit = (error: unknown) => /nothing to commit|no changes|working tree clean/i.test(errorMessage(error));

async function waitForDeploy(groupId: string, version: string): Promise<string> {
  const deadline = Date.now() + DEPLOY_POLL_TIMEOUT_MS;
  for (;;) {
    const group = await getStreamGroup(groupId);
    const deploying = group.deployingWorkerCount ?? 0;
    if (sameCommit(group.configVersion, version) && deploying === 0) {
      return `${group.workerCount ?? 0} Workers on ${version.slice(0, 8)}.`;
    }
    if (Date.now() > deadline) {
      throw new StepFailed(
        `Workers did not report ${version.slice(0, 8)} within ${DEPLOY_POLL_TIMEOUT_MS / 60_000} minutes (deployed: ${group.configVersion ?? 'unknown'}, still deploying: ${deploying}). Deployment is eventually consistent; check the group in Cribl and run Setup again.`,
      );
    }
    await sleep(DEPLOY_POLL_INTERVAL_MS);
  }
}

/**
 * Records what is pending before Setup's first write, and refuses to touch a group whose routes.yml or
 * outputs.yml already has uncommitted edits: committing those files would deploy someone else's work.
 */
async function takeBaseline(groupId: string): Promise<Set<string>> {
  const pending = pendingFiles(await getVersionStatus(groupId));
  const dirty = dirtyGroupFiles(pending, groupId);
  if (dirty.length > 0) {
    throw new StepFailed(
      `Uncommitted changes in ${dirty.join(', ')}. Setup edits these files and would commit them too. Commit or discard those changes in Cribl first, then run Setup again.`,
    );
  }
  return new Set(pending);
}

/** Commit the Pack's files and what Setup changed since the baseline, then deploy that commit and wait for the Workers. */
function commitAndDeploySteps(groupId: string, message: string, baseline: () => Set<string>, committedFiles: string[]) {
  let commit: string | undefined;
  return [
    async ({ skip, note }: StepApi) => {
      const pending = pendingFiles(await getVersionStatus(groupId));
      const files = scopedCommitFiles(pending, baseline(), groupId);
      if (files.length === 0) {
        skip('Nothing to commit.');
        return;
      }
      try {
        commit = (await commitFiles(groupId, message, files))?.commit || undefined;
      } catch (error) {
        if (!nothingToCommit(error)) throw error;
      }
      if (!commit) {
        skip('Nothing to commit.');
        return;
      }
      committedFiles.push(...files);
      const others = pending.length - files.length;
      note(`Committed ${files.length} file(s) as ${commit.slice(0, 8)}.${others > 0 ? ` ${others} other pending change(s) left uncommitted.` : ''}`);
    },
    async ({ skip, note }: StepApi) => {
      if (!commit) {
        const group = await getStreamGroup(groupId);
        if (group.git?.commit && group.configVersion && !sameCommit(group.git.commit, group.configVersion)) {
          skip(
            `Nothing new to deploy from this run, but the group has committed changes that are not deployed (${group.git.commit.slice(0, 8)}). Review and deploy them in Cribl; the App does not deploy changes it did not commit.`,
          );
        } else {
          skip('Nothing to deploy.');
        }
        return;
      }
      await deployCommit(groupId, commit);
      note(`Deploy of ${commit.slice(0, 8)} requested.`);
    },
    async ({ skip, note }: StepApi) => {
      if (!commit) {
        skip('No deploy to wait for.');
        return;
      }
      note(await waitForDeploy(groupId, commit));
    },
  ];
}

export type DatasetResult = { state: 'created' | 'exists' | 'failed'; message: string };

export async function ensureMetricsDataset(): Promise<DatasetResult> {
  try {
    const datasets = await listLakeDatasets();
    if (datasets.some((dataset) => dataset.id === METRICS_DATASET_ID)) {
      return { state: 'exists', message: `Lake Dataset ${METRICS_DATASET_ID} already exists.` };
    }
    await createLakeDataset({
      id: METRICS_DATASET_ID,
      retentionPeriodInDays: METRICS_RETENTION_DAYS,
      format: 'json',
      description: 'Stream total.out_bytes per Destination, written by the Cribl Lake Compression Monitoring Pack.',
    });
    return { state: 'created', message: `Created Lake Dataset ${METRICS_DATASET_ID} (${METRICS_RETENTION_DAYS} days, JSON).` };
  } catch (error) {
    return { state: 'failed', message: errorMessage(error) };
  }
}

/** Create, or update when it already exists (lists can hide items the App may not read). */
async function upsert(create: () => Promise<void>, update: () => Promise<void>, exists: boolean): Promise<'created' | 'updated'> {
  if (exists) {
    await update();
    return 'updated';
  }
  try {
    await create();
    return 'created';
  } catch (error) {
    if (isForbidden(error) || !alreadyExists(error)) throw error;
    await update();
    return 'updated';
  }
}

export const INSTALL_STEP_LABELS = ['Check group', 'Install Pack', 'Configure Pack', 'Destination and Route', 'Commit', 'Deploy', 'Wait for Workers'];
export const UNINSTALL_STEP_LABELS = ['Check group', 'Remove Route', 'Remove Destination', 'Remove Pack', 'Commit', 'Deploy', 'Wait for Workers'];

const sourceProblem: Record<'missing' | 'disabled' | 'quickConnect', string> = {
  missing: 'This Worker Group has no Cribl Internal metrics Source (type criblmetrics). Stream creates it with every Worker Group; restore it in Cribl, then run Setup again.',
  disabled:
    'The Cribl Internal metrics Source is disabled, so there are no metrics to count. Enable it in Cribl (Data → Sources → Cribl Internal) and run Setup again. Enabling it sends all internal metrics through your Routes; check where your catch-all Route sends them.',
  quickConnect:
    'The Cribl Internal metrics Source uses QuickConnect, so its events never reach Routes and the App’s Route cannot see them. Switch it to Send to Routes in Cribl, or ask for a QuickConnect variant of Setup.',
};

export async function installInGroup(groupId: string, report: Reporter): Promise<boolean> {
  const committedFiles: string[] = [];
  const components = buildPackComponents(groupId);
  let baseline = new Set<string>();
  return runSteps(
    groupId,
    INSTALL_STEP_LABELS,
    [
      async ({ note }) => {
        const source = internalSourceState(await listInputs(groupId));
        if (source.state !== 'ok') throw new StepFailed(sourceProblem[source.state]);
        baseline = await takeBaseline(groupId);
        note(`Uses the built-in Source ${source.source.id}; it is not changed.`);
      },
      async ({ note }) => {
        const pack = { id: PACK.id, version: PACK.version, displayName: PACK.displayName, description: PACK.description, author: PACK.author };
        const existing = (await listPacks(groupId)).find((item) => item.id === PACK.id);
        const from = existing?.version;
        if (existing && (from === PACK.version || typeof from !== 'string')) {
          note(`Pack ${PACK.id}${from ? ` ${from}` : ''} already installed; its configuration is refreshed in the next step.`);
          return;
        }
        if (existing) {
          // Cribl cannot overwrite an empty Pack and refuses to remove one a Route references, so the upgrade takes the
          // App's Route out, removes the Pack, and creates it again; the next steps rebuild the Pack and put the Route back.
          // None of it reaches the Workers before the commit and deploy at the end of this run.
          const table = await getRouteTable(groupId, PACK.routeTable);
          const routed = table.routes.some((route) => route.id === PACK.routeId);
          const restoreRoute = async () => !routed || (await updateRouteTable(groupId, table).then(() => true, () => false));
          try {
            if (routed) await updateRouteTable(groupId, withAppRoute(table, undefined));
            await deletePack(groupId, PACK.id);
          } catch (error) {
            await restoreRoute();
            note(`Pack ${PACK.id} ${from} could not be upgraded to ${PACK.version} (${errorMessage(error)}); its configuration is refreshed in the next step.`);
            return;
          }
          try {
            await createEmptyPack(groupId, pack);
          } catch (error) {
            const restored = await restoreRoute();
            throw new StepFailed(
              `Removed Pack ${PACK.id} ${from} to upgrade it, but creating ${PACK.version} failed: ${errorMessage(error)}. Nothing was committed or deployed, so the Workers still run ${from}. ${
                restored
                  ? 'Run Setup again to create the Pack.'
                  : `The App's Route ${PACK.routeId} could not be put back in the ${PACK.routeTable} routing table either; discard this group's uncommitted changes in Cribl, then run Setup again.`
              }`,
            );
          }
          note(
            `Pack ${PACK.id} upgraded from ${from} to ${PACK.version} (removed and created again${routed ? `, with Route ${PACK.routeId} taken out meanwhile` : ''}); the next steps add its Pipeline and put the Route back.`,
          );
          return;
        }
        try {
          await createEmptyPack(groupId, pack);
        } catch (error) {
          if (!alreadyExists(error)) throw error;
          note(`Pack ${PACK.id} already installed; its configuration is refreshed in the next step.`);
          return;
        }
        note(`Created Pack ${PACK.id} ${PACK.version}.`);
      },
      async ({ note }) => {
        const pipelines = await listPackItems(groupId, PACK.id, 'pipelines');
        const pipeline = await upsert(
          () => createPackPipeline(groupId, PACK.id, components.pipeline),
          () => updatePackPipeline(groupId, PACK.id, components.pipeline),
          pipelines.some((item) => item.id === PACK.pipelineId),
        );
        await updatePackRoutes(groupId, PACK.id, components.packRoutes);
        const leftovers = (await listPackItems(groupId, PACK.id, 'system/outputs')).filter((item) => item.id === PACK.outputId);
        for (const item of leftovers) await deletePackOutput(groupId, PACK.id, item.id);
        note(`Pipeline ${pipeline}, Pack route updated${leftovers.length > 0 ? ', Destination from an earlier version removed from the Pack' : ''}.`);
      },
      async ({ note }) => {
        const outputs = await listLakeOutputs(groupId);
        const destination = await upsert(
          () => createOutput(groupId, components.output),
          () => updateOutput(groupId, components.output),
          outputs.some((output) => output.id === PACK.outputId),
        );
        const table = await getRouteTable(groupId, PACK.routeTable);
        await updateRouteTable(groupId, withAppRoute(table, components.route));
        note(`Destination ${PACK.outputId} ${destination}; Route ${PACK.routeId} placed first in the ${PACK.routeTable} routing table (not final).`);
      },
      ...commitAndDeploySteps(groupId, `Install ${PACK.id} ${PACK.version} (Cribl Lake Compression Monitoring App)`, () => baseline, committedFiles),
    ],
    report,
    committedFiles,
  );
}

export async function uninstallFromGroup(groupId: string, report: Reporter): Promise<boolean> {
  const committedFiles: string[] = [];
  let baseline = new Set<string>();
  return runSteps(
    groupId,
    UNINSTALL_STEP_LABELS,
    [
      async ({ note }) => {
        baseline = await takeBaseline(groupId);
        note('No uncommitted changes in routes.yml or outputs.yml.');
      },
      async ({ skip, note }) => {
        const table = await getRouteTable(groupId, PACK.routeTable);
        if (!table.routes.some((route) => route.id === PACK.routeId)) {
          skip(`Route ${PACK.routeId} is not in the ${PACK.routeTable} routing table.`);
          return;
        }
        await updateRouteTable(groupId, withAppRoute(table, undefined));
        note(`Removed Route ${PACK.routeId}.`);
      },
      async ({ skip, note }) => {
        if (!(await listLakeOutputs(groupId)).some((output) => output.id === PACK.outputId)) {
          skip(`Destination ${PACK.outputId} does not exist.`);
          return;
        }
        await deleteOutput(groupId, PACK.outputId);
        note(`Removed Destination ${PACK.outputId}. The Lake Dataset ${METRICS_DATASET_ID} and its data stay.`);
      },
      async ({ skip, note }) => {
        if (!(await listPacks(groupId)).some((pack) => pack.id === PACK.id)) {
          skip(`Pack ${PACK.id} is not installed.`);
          return;
        }
        await deletePack(groupId, PACK.id);
        note(`Removed Pack ${PACK.id}.`);
      },
      ...commitAndDeploySteps(groupId, `Uninstall ${PACK.id} (Cribl Lake Compression Monitoring App)`, () => baseline, committedFiles),
    ],
    report,
    committedFiles,
  );
}
