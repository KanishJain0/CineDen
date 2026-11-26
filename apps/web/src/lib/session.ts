import { useSyncExternalStore } from 'react'

/** What the host's companion app reports about the file it is serving. */
export type SessionFile = { name: string; size: number; mime: string }

type Session = { name: string; isHost: boolean; file: SessionFile | null }

// In memory only: RULES C1–C4 promise nothing is stored, so no localStorage.
let state: Session = { name: '', isHost: false, file: null }
const listeners = new Set<() => void>()

export const session = {
  get: () => state,
  set(patch: Partial<Session>) {
    state = { ...state, ...patch }
    listeners.forEach((l) => l())
  },
  reset() {
    state = { name: '', isHost: false, file: null }
    listeners.forEach((l) => l())
  },
}

export function useSession() {
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => state,
    () => state,
  )
}
