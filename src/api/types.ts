// Subsets of the schemas in the bundled openapi.json (4.21.1). Only fields the App reads are listed.

export type ListEnvelope<T> = {
  items: T[];
  count: number;
  totalCount?: number;
};

/** LakeDatasetMetrics */
export type LakeDatasetMetrics = {
  currentSizeBytes: number;
  /** YYYY-MM-DD calendar date */
  metricsDate: string;
};

/** CriblLakeDataset */
export type LakeDataset = {
  id: string;
  description?: string;
  format?: string;
  retentionPeriodInDays?: number;
  storageLocationId?: string;
  bucketName?: string;
  deletionStartedAt?: number;
  metrics?: LakeDatasetMetrics;
};

/** GitTypeConfigGroup */
export type GroupGit = {
  commit?: string;
  localChanges?: number;
};

/** ConfigGroup */
export type ConfigGroup = {
  id: string;
  name?: string;
  type?: string;
  onPrem?: boolean;
  configVersion?: string;
  workerCount?: number;
  deployingWorkerCount?: number;
  git?: GroupGit;
};

/** OutputCriblLake. The schema names the target Dataset `destPath`; the spec's own example uses `dataset`. */
export type LakeOutput = {
  id: string;
  type: string;
  destPath?: string;
  dataset?: string;
  storageLocationId?: string;
  format?: string;
  dynamicDataset?: boolean;
  disabled?: boolean;
};

/** PackInfo */
export type PackInfo = {
  id: string;
  version?: string;
  displayName?: string;
  isDisabled?: boolean;
};

/** GitStatusResult: arrays of changed paths (modified, not_added, ...) and `files` with a path each. */
export type GitStatusResult = Record<string, unknown>;

/** Input (subset) */
export type StreamInput = {
  id: string;
  type: string;
  disabled?: boolean;
  sendToRoutes?: boolean;
  [key: string]: unknown;
};

/** RouteConf (subset) */
export type RouteConf = {
  id: string;
  name?: string;
  filter?: string;
  pipeline?: string;
  output?: string;
  final?: boolean;
  disabled?: boolean;
  [key: string]: unknown;
};

/** Routes */
export type RouteTable = {
  id: string;
  routes: RouteConf[];
  [key: string]: unknown;
};

/** GitCommitSummary */
export type GitCommitSummary = {
  commit: string;
  branch: string;
  files?: { created?: string[]; deleted?: string[]; modified?: string[] };
};

/** SearchJob (subset) */
export type SearchJob = {
  id: string;
  status?: string;
};

/** StatusResponse.status */
export type SearchJobStatus = 'new' | 'queued' | 'running' | 'completed' | 'failed' | 'canceled';

/** First NDJSON line of GET /search/jobs/{id}/results */
export type SearchResultsHeader = {
  isFinished: boolean;
  offset: number;
  limit: number;
  persistedEventCount: number;
  totalEventCount: number;
  job?: { id: string; status?: string };
};

/** InputStatus / OutputStatus */
export type ComponentStatus = {
  id: string;
  type?: string;
  status: { health?: string; error?: unknown; timestamp?: number };
};

/** SystemInfo (subset) */
export type SystemInfo = {
  version?: string;
  BUILD?: string;
};
