import { createContext, useContext, useSyncExternalStore } from 'react';
import type { LiveState, Session, SessionState } from './session.ts';

export const SessionContext = createContext<Session | null>(null);

export const useSession = () => useContext(SessionContext)!;

export function useSessionState(): SessionState {
  const { state } = useSession();
  return useSyncExternalStore(state.subscribe, state.get);
}

/** One part of what changes with the readings: the caller redraws only when that part changes. */
export function useLive<T>(pick: (live: LiveState) => T): T {
  const { live } = useSession();
  return useSyncExternalStore(live.subscribe, () => pick(live.get()));
}
