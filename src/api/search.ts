import { SCHEDULED_JOBS_LIMIT, SEARCH_GROUP, SEARCH_PAGE_SIZE, SEARCH_POLL_INTERVAL_MS, SEARCH_TIMEOUT_MS } from '../config.ts';
import { requestJson, requestText } from './http.ts';
import type { ListEnvelope, SearchJob, SearchJobStatus, SearchResultsHeader } from './types.ts';

const jobsPath = `/m/${SEARCH_GROUP}/search/jobs`;

export type SearchRequest = {
  query: string;
  earliest: string | number;
  latest: string | number;
  timezone?: string;
  sampleRate?: number;
};

export type SearchOutcome<T> = {
  jobId: string;
  header: SearchResultsHeader | undefined;
  events: T[];
};

export type ParsedResults<T> = {
  header: SearchResultsHeader | undefined;
  events: T[];
};

/** Parses one NDJSON results page: a header line followed by one event per line. */
export function parseResultsPage<T>(text: string): ParsedResults<T> {
  let header: SearchResultsHeader | undefined;
  const events: T[] = [];
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const value: unknown = JSON.parse(trimmed);
    if (header === undefined && isResultsHeader(value)) {
      header = value;
      continue;
    }
    events.push(value as T);
  }
  return { header, events };
}

function isResultsHeader(value: unknown): value is SearchResultsHeader {
  return (
    typeof value === 'object' &&
    value !== null &&
    'isFinished' in value &&
    'totalEventCount' in value &&
    typeof (value as SearchResultsHeader).isFinished === 'boolean'
  );
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });

/**
 * SearchJob fields read from GET /search/jobs?type=scheduled. `correlationId` is the saved search ID; scheduled job IDs also
 * start with it (`<saved search id>.<epoch ms>.<random>`).
 */
export type ScheduledJob = {
  id?: unknown;
  correlationId?: unknown;
  status?: unknown;
  timeCreated?: unknown;
  timeCompleted?: unknown;
  completionInfo?: unknown;
};

/** One page of scheduled jobs, newest first. Cribl Search rejects `limit` without `offset`. */
export async function listScheduledJobs(offset: number, signal?: AbortSignal): Promise<ScheduledJob[]> {
  const response = await requestJson<{ items?: ScheduledJob[] }>(
    'GET',
    `${jobsPath}?type=scheduled&limit=${SCHEDULED_JOBS_LIMIT}&offset=${offset}&sortExp=timeCreated&sortDir=desc`,
    undefined,
    signal,
  );
  return response?.items ?? [];
}

export async function submitSearch(request: SearchRequest, signal?: AbortSignal): Promise<string> {
  const response = await requestJson<ListEnvelope<SearchJob>>('POST', jobsPath, { ...request, isPrivate: true }, signal);
  return response.items[0].id;
}

/** GET /search/jobs/{id} returns `{ items: [SearchJob] }`; a bare `{ status }` is accepted too. */
export function readJobStatus(response: { status?: SearchJobStatus; items?: { status?: SearchJobStatus }[] } | undefined): SearchJobStatus | undefined {
  return response?.items?.[0]?.status ?? response?.status;
}

export async function getSearchStatus(jobId: string, signal?: AbortSignal): Promise<SearchJobStatus | undefined> {
  const response = await requestJson<Parameters<typeof readJobStatus>[0]>('GET', `${jobsPath}/${encodeURIComponent(jobId)}`, undefined, signal);
  return readJobStatus(response);
}

async function waitForCompletion(jobId: string, signal?: AbortSignal): Promise<void> {
  const deadline = Date.now() + SEARCH_TIMEOUT_MS;
  for (;;) {
    const status = await getSearchStatus(jobId, signal);
    if (status === undefined) throw new Error(`Search job ${jobId} returned no status.`);
    switch (status) {
      case 'completed':
        return;
      case 'failed':
      case 'canceled':
        throw new Error(`Search job ${jobId} ended with status "${status}".`);
      case 'new':
      case 'queued':
      case 'running':
        break;
      default: {
        const unexpected: never = status;
        throw new Error(`Search job ${jobId} returned unknown status "${String(unexpected)}".`);
      }
    }
    if (Date.now() > deadline) {
      throw new Error(`Search job ${jobId} did not finish within ${SEARCH_TIMEOUT_MS / 60_000} minutes.`);
    }
    await sleep(SEARCH_POLL_INTERVAL_MS, signal);
  }
}

export async function runSearch<T>(request: SearchRequest, signal?: AbortSignal): Promise<SearchOutcome<T>> {
  const jobId = await submitSearch(request, signal);
  await waitForCompletion(jobId, signal);
  return readResults<T>(jobId, signal);
}

/** Reads every results page of a finished job, including the stored results of a scheduled run. */
export async function readResults<T>(jobId: string, signal?: AbortSignal): Promise<SearchOutcome<T>> {
  const events: T[] = [];
  let header: SearchResultsHeader | undefined;
  for (let offset = 0; ; offset += SEARCH_PAGE_SIZE) {
    const text = await requestText(
      'GET',
      `${jobsPath}/${encodeURIComponent(jobId)}/results?limit=${SEARCH_PAGE_SIZE}&offset=${offset}`,
      signal,
    );
    const page = parseResultsPage<T>(text);
    header = page.header ?? header;
    events.push(...page.events);
    const total = header?.totalEventCount ?? events.length;
    if (page.events.length === 0 || events.length >= total) break;
  }
  return { jobId, header, events };
}
