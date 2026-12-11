import { createContext, useContext } from 'react';

export type Preferences = { creditsPerGbMonth: number };

type PreferencesState = {
  preferences: Preferences;
  save: (next: Preferences) => Promise<void>;
};

export const PreferencesContext = createContext<PreferencesState | undefined>(undefined);

export function usePreferences(): PreferencesState {
  const state = useContext(PreferencesContext);
  if (!state) throw new Error('usePreferences must be used inside PreferencesProvider.');
  return state;
}
