export const LAKE_ID = 'default';
export const SEARCH_GROUP = 'default_search';
export const STREAM_PRODUCT = 'stream';

export const METRICS_DATASET_ID = 'cc_lake_compression_metrics';
export const METRICS_RETENTION_DAYS = 90;
export const METRICS_WINDOW_DAYS = 90;
/** The metrics window plus one day of slack. */
export const METRICS_QUERY_EARLIEST_DAYS = METRICS_WINDOW_DAYS + 1;
export const STALE_AFTER_DAYS = 2;
/** Less measured volume than this gives no ratio, because the daily average would be too noisy. */
export const MIN_OBSERVED_HOURS = 1;
/** Built-in Dataset with Stream's own metrics (about 30 days), used for volume before Setup. */
export const HISTORY_DATASET_ID = 'cribl_metrics';
/** cribl_metrics also holds a second copy of every metric under this namespace (Data Insights). */
export const HISTORY_DUPLICATE_NAMESPACE = 'data_insights';
/** Datasets whose age is probed at the same time; each probe is one small Search job. */
export const AGE_PROBE_CONCURRENCY = 3;
/** Files that hold less data than this are dominated by per-file overhead (Parquet schema, statistics, footer). */
export const SMALL_FILE_BYTES = 1_000_000;
export const INTERNAL_DATASET_PREFIX = 'cribl_';
export const MIN_CRIBL_VERSION = '4.20.3';

export const SOURCE_METRIC_SUFFIX = 'total.out_bytes';
/**
 * `output` value of Cribl Lake Destinations in Stream metrics. Each Destination type counts total.out_bytes its own way; only
 * Cribl Lake's count (the content before compression) is comparable with what Lake stores, so the Pack and every Search keep only these.
 */
export const LAKE_OUTPUT_PREFIX = 'cribl_lake:';

/**
 * The Pack holds only the rollup Pipeline. Events reach it from the Worker Group's built-in Cribl Internal
 * metrics Source (a singleton that cannot be created) through a non-final group Route, and leave through a
 * group-level Cribl Lake Destination.
 */
export const PACK = {
  id: 'cribl-lake-compression-metrics',
  version: '1.1.0',
  displayName: 'Cribl Lake Compression Metrics',
  description:
    'Rolls up total.out_bytes per Cribl Lake Destination for the Cribl Lake Compression Monitoring App, which writes them to a Lake Dataset.',
  author: 'Cribl Lake Compression Monitoring App',
  pipelineId: 'lake_compression_rollup',
  packRouteId: 'lake_compression_rollup',
  /** Group-level Cribl Lake Destination; also excluded from measurement so the App never counts itself. */
  outputId: 'lake_compression_metrics_writer',
  /** Group Route in the "default" routing table. */
  routeId: 'lake_compression_out_bytes',
  routeTable: 'default',
  rollupWindow: '5m',
  metricName: 'lake_out_bytes',
  schemaVersion: 1,
} as const;

/** Source types of the built-in Cribl Internal Source; events carry `__inputId` as `<type>:<id>`. */
export const INTERNAL_SOURCE_TYPES = ['criblmetrics', 'cribl'] as const;

export const DEPLOY_POLL_INTERVAL_MS = 5_000;
export const DEPLOY_POLL_TIMEOUT_MS = 5 * 60_000;
export const SEARCH_POLL_INTERVAL_MS = 2_000;
export const SEARCH_TIMEOUT_MS = 5 * 60_000;
export const SEARCH_PAGE_SIZE = 5_000;
export const SCHEDULED_JOBS_LIMIT = 200;
/** Pages of scheduled jobs, newest first, to look through for the App's runs in a Workspace with many scheduled Searches. */
export const SCHEDULED_JOBS_PAGES = 5;

/** Cribl Search Pack that holds the App's scheduled saved searches. Packs are a Preview feature in Cribl Search. */
export const SEARCH_PACK = {
  id: 'cc-lake-compression-searches',
  version: '1.0.0',
  displayName: 'Cribl Lake Compression Monitoring searches',
  description: 'Scheduled saved searches of the Cribl Lake Compression Monitoring App. Their stored results feed the App Overview.',
  author: 'Cribl Lake Compression Monitoring App',
} as const;

/** Scheduled saved searches the App owns in Cribl Search. Their stored results feed the Overview without new Searches. */
export const SCHEDULE = {
  historyId: 'cc_lake_compression_history',
  packId: 'cc_lake_compression_pack',
  filesId: 'cc_lake_compression_files',
  /** Daily, after midnight UTC, over the previous 24 hours. */
  filesCron: '20 2 * * *',
  keepLastN: 2,
  /** A snapshot older than this is shown with a warning that it may be out of date. */
  staleAfterHours: 26,
} as const;

export const SCHEDULE_INTERVALS = [
  { id: 'hourly', label: 'Every hour', cron: '5 * * * *' },
  { id: 'every4h', label: 'Every 4 hours', cron: '5 */4 * * *' },
  { id: 'every12h', label: 'Every 12 hours', cron: '5 */12 * * *' },
  { id: 'daily', label: 'Daily', cron: '5 2 * * *' },
] as const;

/** Cribl Lake list rates in credits per GB stored per month; editable in Settings because contracts differ. */
export const CREDIT_RATE_PRESETS = [
  { id: 'managed', label: 'Cribl-managed storage', rate: 0.05 },
  { id: 'selfManaged', label: 'Self-managed storage location', rate: 0.02 },
] as const;
export const DEFAULT_CREDITS_PER_GB_MONTH = CREDIT_RATE_PRESETS[0].rate;

/** Recommended Cribl Lake Destination settings when a Dataset writes small files. */
export const SMALL_FILE_ADVICE = { maxFileOpenTimeSec: '600 to 900', maxFileIdleTimeSec: '120 to 300' } as const;
