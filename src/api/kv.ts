import { ApiError, requestText, sendText } from './http.ts';

/** App-scoped KV store; the platform scopes these paths to the App, so they need no policy. */
const kvPath = (key: string) => `/kvstore/${key.split('/').map(encodeURIComponent).join('/')}`;

/** Returns undefined when the key does not exist or holds something that is not JSON. */
export async function kvGet<T>(key: string, signal?: AbortSignal): Promise<T | undefined> {
  let text: string;
  try {
    text = await requestText('GET', kvPath(key), signal);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return undefined;
    throw error;
  }
  if (!text) return undefined;
  try {
    return JSON.parse(text) as T;
  } catch {
    return undefined;
  }
}

export async function kvPut(key: string, value: unknown, signal?: AbortSignal): Promise<void> {
  await sendText('PUT', kvPath(key), JSON.stringify(value), signal);
}
