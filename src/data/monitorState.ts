import { createContext, useContext, useEffect } from 'react';
import type { MonitorData } from './monitor.ts';

/** What is running: reading the snapshot and the latest scheduled runs, reading scheduled results, or running Searches. */
export type MonitorActivity = 'checking' | 'scheduled' | 'live';

export type MonitorState = {
  data: MonitorData | undefined;
  /** 'snapshot' while the saved view from an earlier session is shown. */
  source: 'snapshot' | 'fresh' | undefined;
  activity: MonitorActivity | undefined;
  error: string | undefined;
  /** Why opening the App could not look up the scheduled runs, so it kept the saved view. */
  scheduleProblem: string | undefined;
  /** Why the latest view could not be saved for the next visit. */
  saveProblem: string | undefined;
  /** Runs the Searches now instead of using the scheduled results. */
  runSearches: () => void;
};

type ProviderValue = MonitorState & { ensureStarted: () => void };

export const MonitorContext = createContext<ProviderValue | undefined>(undefined);

/** The first page that uses the data starts loading it; pages that never call this, such as Settings, start nothing. */
export function useMonitor(): MonitorState {
  const state = useContext(MonitorContext);
  if (!state) throw new Error('useMonitor must be used inside MonitorProvider.');
  const { ensureStarted } = state;
  useEffect(() => ensureStarted(), [ensureStarted]);
  return state;
}
