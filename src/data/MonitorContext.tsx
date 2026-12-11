import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { errorMessage } from '../api/http.ts';
import { MonitorContext, type MonitorActivity, type MonitorState } from './monitorState.ts';
import { loadMonitor, type LoadMode, type MonitorData } from './monitor.ts';
import { loadScheduledRuns } from './scheduled.ts';
import { initialLoad, readSnapshot, saveSnapshot } from './snapshot.ts';

async function persist(data: MonitorData, signal: AbortSignal): Promise<string | undefined> {
  try {
    return (await saveSnapshot(data, signal)) ? undefined : 'The Overview is too large to save, so the next visit loads it again.';
  } catch (error) {
    return errorMessage(error);
  }
}

/**
 * Opening the App shows the saved snapshot at once and replaces it only with newer scheduled results, so no Search job starts.
 * Searches run only on Refresh, or when there is neither a snapshot nor a scheduled run.
 */
export function MonitorProvider({ children }: { children: ReactNode }) {
  const [data, setData] = useState<MonitorData>();
  const [source, setSource] = useState<MonitorState['source']>();
  const [activity, setActivity] = useState<MonitorActivity | undefined>();
  const [error, setError] = useState<string>();
  const [saveProblem, setSaveProblem] = useState<string>();
  const controller = useRef<AbortController | undefined>(undefined);
  const started = useRef(false);

  const start = useCallback((reason: 'open' | 'refresh') => {
    controller.current?.abort();
    const current = new AbortController();
    controller.current = current;
    const { signal } = current;

    const load = async (mode: LoadMode) => {
      setActivity(mode.kind);
      const result = await loadMonitor(mode, signal);
      if (signal.aborted) return;
      setData(result);
      setSource('fresh');
      const problem = await persist(result, signal);
      if (!signal.aborted) setSaveProblem(problem);
    };

    const open = async () => {
      setActivity('checking');
      const runs = loadScheduledRuns(signal).catch(() => undefined);
      const snapshot = await readSnapshot(signal).catch(() => undefined);
      if (signal.aborted) return;
      if (snapshot) {
        setData(snapshot);
        setSource('snapshot');
      }
      const latest = await runs;
      if (signal.aborted) return;
      const next = initialLoad(snapshot, latest?.history.completed?.ranAt);
      switch (next) {
        case 'scheduled':
          if (latest) await load({ kind: 'scheduled', runs: latest });
          return;
        case 'live':
          await load({ kind: 'live' });
          return;
        case 'none':
          return;
        default: {
          const unreachable: never = next;
          throw new Error(`Unhandled load: ${String(unreachable)}`);
        }
      }
    };

    setError(undefined);
    (reason === 'refresh' ? load({ kind: 'live' }) : open())
      .catch((cause: unknown) => {
        if (!signal.aborted) setError(errorMessage(cause));
      })
      .finally(() => {
        if (!signal.aborted) setActivity(undefined);
      });
  }, []);

  const refresh = useCallback(() => {
    started.current = true;
    start('refresh');
  }, [start]);

  const ensureStarted = useCallback(() => {
    if (started.current) return;
    started.current = true;
    start('open');
  }, [start]);

  useEffect(
    () => () => {
      controller.current?.abort();
      started.current = false;
    },
    [],
  );

  const value = useMemo(
    () => ({ data, source, activity, error, saveProblem, refresh, ensureStarted }),
    [data, source, activity, error, saveProblem, refresh, ensureStarted],
  );
  return <MonitorContext.Provider value={value}>{children}</MonitorContext.Provider>;
}
