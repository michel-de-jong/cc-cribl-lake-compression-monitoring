import type { RouteConf, RouteTable, StreamInput } from '../api/types.ts';
import { INTERNAL_SOURCE_TYPES, LAKE_OUTPUT_PREFIX, METRICS_DATASET_ID, PACK, SOURCE_METRIC_SUFFIX } from '../config.ts';

/** Pipeline with PipelineFunctionAggregation and PipelineFunctionEval */
export type PackPipeline = {
  id: string;
  conf: {
    description: string;
    functions: (
      | {
          id: 'aggregation';
          filter: string;
          description: string;
          conf: {
            timeWindow: string;
            aggregations: string[];
            groupbys: string[];
            passthrough: boolean;
            metricsMode: boolean;
            cumulative: boolean;
          };
        }
      | {
          id: 'eval';
          filter: string;
          description: string;
          conf: { add: { name: string; value: string }[]; keep: string[]; remove: string[] };
        }
    )[];
  };
};

/** OutputCriblLake, created at group level */
export type MetricsOutput = {
  id: string;
  type: 'cribl_lake';
  destPath: string;
  format: 'json';
  description: string;
};

/** The Pack's own routing table: everything through the rollup, then back to the group Route's Destination. */
export type PackRoutes = {
  id: 'default';
  routes: {
    id: string;
    name: string;
    filter: string;
    pipeline: string;
    output: '__group';
    targetContext: 'group';
    final: boolean;
    description: string;
  }[];
};

export type PackComponents = {
  pipeline: PackPipeline;
  packRoutes: PackRoutes;
  output: MetricsOutput;
  route: RouteConf;
};

/** Field names the Pack writes to the metrics Dataset. The metrics Search reads exactly these. */
export const METRICS_EVENT_FIELDS = ['_time', 'bytes', 'output', 'worker_group', 'metric_name', 'schema_version'] as const;

/** JavaScript string literal for a Cribl expression. */
const jsString = (value: string) => JSON.stringify(value);

/**
 * Keeps total.out_bytes (any metric-name prefix) from the built-in Cribl Internal Source for Cribl Lake Destinations,
 * except the App's own writer, so it never measures itself. The Search maps each output to its Lake Dataset.
 */
export function routeFilter(): string {
  const internal = INTERNAL_SOURCE_TYPES.map((type) => `__inputId.startsWith(${jsString(`${type}:`)})`).join(' || ');
  return [
    `typeof __inputId === 'string'`,
    `(${internal})`,
    `typeof _metric === 'string'`,
    `_metric.endsWith(${jsString(SOURCE_METRIC_SUFFIX)})`,
    `typeof output === 'string'`,
    `output.startsWith(${jsString(LAKE_OUTPUT_PREFIX)})`,
    `!output.includes(${jsString(PACK.outputId)})`,
  ].join(' && ');
}

export function buildPackComponents(groupId: string): PackComponents {
  return {
    pipeline: {
      id: PACK.pipelineId,
      conf: {
        description: `Rolls up total.out_bytes per Cribl Lake Destination every ${PACK.rollupWindow}.`,
        functions: [
          {
            id: 'aggregation',
            filter: 'true',
            description: 'Sum bytes per Destination per rollup window.',
            conf: {
              timeWindow: PACK.rollupWindow,
              aggregations: ['sum(_value).as(bytes)'],
              groupbys: ['output'],
              passthrough: false,
              metricsMode: false,
              cumulative: false,
            },
          },
          {
            id: 'eval',
            filter: 'true',
            description: 'Tag with the Worker Group and keep only the fields the App reads.',
            conf: {
              add: [
                { name: 'metric_name', value: jsString(PACK.metricName) },
                { name: 'worker_group', value: jsString(groupId) },
                { name: 'schema_version', value: String(PACK.schemaVersion) },
              ],
              keep: [...METRICS_EVENT_FIELDS],
              remove: ['*'],
            },
          },
        ],
      },
    },
    packRoutes: {
      id: 'default',
      routes: [
        {
          id: PACK.packRouteId,
          name: 'Rollup',
          filter: 'true',
          pipeline: PACK.pipelineId,
          output: '__group',
          targetContext: 'group',
          final: true,
          description: 'Roll up, then hand the events back to the group Route’s Destination.',
        },
      ],
    },
    output: {
      id: PACK.outputId,
      type: 'cribl_lake',
      destPath: METRICS_DATASET_ID,
      format: 'json',
      description: 'Writes rolled-up byte metrics for the Cribl Lake Compression Monitoring App.',
    },
    route: {
      id: PACK.routeId,
      name: PACK.routeId,
      filter: routeFilter(),
      pipeline: `pack:${PACK.id}`,
      output: PACK.outputId,
      final: false,
      disabled: false,
      clones: [],
      description:
        'Cribl Lake Compression Monitoring: copies total.out_bytes of Cribl Lake Destinations from the Cribl Internal Source. Not final, so other Routes still see every event.',
    },
  };
}

/** The table with the App's Route first (replacing any earlier copy), or without it. */
export function withAppRoute(table: RouteTable, route: RouteConf | undefined): RouteTable {
  const others = table.routes.filter((entry) => entry.id !== PACK.routeId);
  return { ...table, routes: route ? [route, ...others] : others };
}

export type InternalSourceState = { state: 'ok'; source: StreamInput } | { state: 'missing' | 'disabled' | 'quickConnect'; source?: StreamInput };

/** The built-in Cribl Internal metrics Source, and whether its events reach the routing table. */
export function internalSourceState(inputs: StreamInput[]): InternalSourceState {
  const source = INTERNAL_SOURCE_TYPES.map((type) => inputs.find((input) => input.type === type)).find(Boolean);
  if (!source) return { state: 'missing' };
  if (source.disabled === true) return { state: 'disabled', source };
  if (source.sendToRoutes === false) return { state: 'quickConnect', source };
  return { state: 'ok', source };
}

/** Every changed path in a /version/status result: string arrays (modified, not_added, ...) and `files[].path`. */
export function pendingFiles(status: Record<string, unknown>): string[] {
  const paths = new Set<string>();
  for (const value of Object.values(status)) {
    if (!Array.isArray(value)) continue;
    for (const entry of value) {
      if (typeof entry === 'string') paths.add(entry);
      else if (entry && typeof entry === 'object' && typeof (entry as { path?: unknown }).path === 'string') paths.add((entry as { path: string }).path);
    }
  }
  return [...paths].sort();
}

const inPack = (path: string, packId: string) => path.replace(/\/$/, '').split('/').includes(packId);

/** Whether a path belongs to the Worker Group (paths of other groups start with groups/<other>/). */
function inGroup(path: string, groupId: string): boolean {
  const segments = path.split('/');
  const at = segments.indexOf('groups');
  return at === -1 || segments[at + 1] === groupId;
}

/** The group's routing table and Destinations, which Setup and Uninstall edit. Packs keep their own copies elsewhere. */
const GROUP_EDITED_FILE = /(^|\/)cribl\/(pipelines\/route|outputs)\.yml$/;

/** Group-level files Setup edits (Routes, Destinations) that already have uncommitted changes. */
export function dirtyGroupFiles(pending: string[], groupId: string, packId: string = PACK.id): string[] {
  return pending.filter((path) => inGroup(path, groupId) && !inPack(path, packId) && GROUP_EDITED_FILE.test(path));
}

/** Files to commit: everything in the Pack, plus what changed in the group since the baseline taken before Setup's first write. */
export function scopedCommitFiles(pending: string[], baseline: ReadonlySet<string>, groupId: string, packId: string = PACK.id): string[] {
  return pending.filter((path) => inGroup(path, groupId) && (inPack(path, packId) || !baseline.has(path)));
}
