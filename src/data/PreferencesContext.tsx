import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { kvGet, kvPut } from '../api/kv.ts';
import { DEFAULT_CREDITS_PER_GB_MONTH } from '../config.ts';
import { isValidRate } from '../domain/cost.ts';
import { PreferencesContext, type Preferences } from './preferencesState.ts';

type StoredPreferences = { version: 1 } & Preferences;

const PREFERENCES_KEY = 'settings';
const DEFAULTS: Preferences = { creditsPerGbMonth: DEFAULT_CREDITS_PER_GB_MONTH };

function fromStored(value: unknown): Preferences {
  const stored = value as Partial<StoredPreferences> | undefined;
  const rate = stored?.version === 1 ? Number(stored.creditsPerGbMonth) : Number.NaN;
  return { creditsPerGbMonth: isValidRate(rate) ? rate : DEFAULTS.creditsPerGbMonth };
}


export function PreferencesProvider({ children }: { children: ReactNode }) {
  const [preferences, setPreferences] = useState<Preferences>(DEFAULTS);

  useEffect(() => {
    const controller = new AbortController();
    kvGet<unknown>(PREFERENCES_KEY, controller.signal)
      .then((value) => {
        if (!controller.signal.aborted) setPreferences(fromStored(value));
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, []);

  const save = useCallback(async (next: Preferences) => {
    await kvPut(PREFERENCES_KEY, { version: 1, ...next } satisfies StoredPreferences);
    setPreferences(next);
  }, []);

  const value = useMemo(() => ({ preferences, save }), [preferences, save]);
  return <PreferencesContext.Provider value={value}>{children}</PreferencesContext.Provider>;
}
