type HttpMethod = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

export class ApiError extends Error {
  readonly status: number;
  readonly method: HttpMethod;
  readonly path: string;
  readonly body: string;

  constructor(method: HttpMethod, path: string, status: number, body: string) {
    super(describeFailure(method, path, status, body));
    this.name = 'ApiError';
    this.method = method;
    this.path = path;
    this.status = status;
    this.body = body;
  }

  get isForbidden(): boolean {
    return this.status === 403;
  }
}

function describeFailure(method: HttpMethod, path: string, status: number, body: string): string {
  const detail = extractMessage(body);
  if (status === 403) {
    return `Permission denied (403) for ${method} ${path}. Neither the App's policies.yml nor your role allows this call.${detail ? ` ${detail}` : ''}`;
  }
  if (status === 401) {
    return `Not signed in (401) for ${method} ${path}. Reload the page and sign in again.`;
  }
  if (status === 0) {
    return `Network error for ${method} ${path}.${detail ? ` ${detail}` : ''}`;
  }
  return `${method} ${path} failed with HTTP ${status}.${detail ? ` ${detail}` : ''}`;
}

function extractMessage(body: string): string {
  const trimmed = body.trim();
  if (!trimmed) return '';
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (parsed && typeof parsed === 'object') {
      const record = parsed as Record<string, unknown>;
      for (const key of ['message', 'error', 'reason']) {
        if (typeof record[key] === 'string') return record[key];
      }
    }
  } catch {
    // Not JSON: fall through to the raw text.
  }
  return trimmed.length > 300 ? `${trimmed.slice(0, 300)}…` : trimmed;
}

export function apiBase(): string {
  const base = (globalThis as { CRIBL_API_URL?: string }).CRIBL_API_URL;
  return base ?? '/api/v1';
}

type RequestBody = { json: unknown } | { text: string };

async function send(method: HttpMethod, path: string, body?: RequestBody, signal?: AbortSignal): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(`${apiBase()}${path}`, {
      method,
      headers: body === undefined ? undefined : { 'Content-Type': 'json' in body ? 'application/json' : 'text/plain' },
      body: body === undefined ? undefined : 'json' in body ? JSON.stringify(body.json) : body.text,
      signal,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ApiError(method, path, 0, error instanceof Error ? error.message : String(error));
  }
  if (!response.ok) {
    throw new ApiError(method, path, response.status, await response.text().catch(() => ''));
  }
  return response;
}

export async function requestJson<T>(method: HttpMethod, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await send(method, path, body === undefined ? undefined : { json: body }, signal);
  const text = await response.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

export async function requestText(method: HttpMethod, path: string, signal?: AbortSignal): Promise<string> {
  const response = await send(method, path, undefined, signal);
  return response.text();
}

/** Sends a plain-text body, as the App KV store requires to keep JSON as written. */
export async function sendText(method: HttpMethod, path: string, text: string, signal?: AbortSignal): Promise<void> {
  await send(method, path, { text }, signal);
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function isForbidden(error: unknown): boolean {
  return error instanceof ApiError && error.isForbidden;
}
