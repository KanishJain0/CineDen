import { useLayoutEffect, useMemo, useSyncExternalStore } from 'react'

/** What the host's companion app reports about the file it is serving. */
export type SessionFile = { name: string; size: number; mime: string }

type Session = { name: string; isHost: boolean; file: SessionFile | null }

/** The seat a tab is sitting in, as remembered for one room. */
export type Seat = { name: string; isHost: boolean }

// In memory: the name lives here for the life of the page. Nothing goes to
// localStorage or a cookie (RULES C1).
let state: Session = { name: '', isHost: false, file: null }
const listeners = new Set<() => void>()

/**
 * §28.60, RULES C2: a reload used to ask for the name again — at the moment a
 * person is already trying to get back into the movie — because the session was
 * only ever in memory. The answer now also goes to this tab's `sessionStorage`,
 * the same place the relay token already lives (§28.36): it dies with the tab,
 * it is not shared with a new tab, and it is not `localStorage`, so nothing
 * outlives the session that asked. Per room, so a code opened in this tab is the
 * only one that gets the answer back.
 */
const SEAT_PREFIX = 'cineden.seat.'

export function rememberSeat(room: string, seat: Seat): void {
  try {
    window.sessionStorage.setItem(SEAT_PREFIX + room, JSON.stringify(seat))
  } catch {
    // Storage can be refused (a locked-down browser). The room still works: it
    // just asks again after a reload.
  }
}

export function recallSeat(room: string): Seat | null {
  try {
    const raw = window.sessionStorage.getItem(SEAT_PREFIX + room)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<Seat> | null
    if (!parsed || typeof parsed.name !== 'string') return null
    const name = parsed.name.trim().slice(0, 24)
    if (!name) return null
    return { name, isHost: parsed.isHost === true }
  } catch {
    return null
  }
}

/** Leaving is not reloading: a seat the person walked away from is forgotten. */
export function forgetSeat(room: string): void {
  try {
    window.sessionStorage.removeItem(SEAT_PREFIX + room)
  } catch {
    // Nothing was stored, so there is nothing to forget.
  }
}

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

/**
 * §28.64: every page that can be entered cold restores the same way — the room
 * and, since the invite link is a page people reload too, the join path. The
 * seat is read during render (a plain `sessionStorage` read) and put into the
 * session in a layout effect, before the first paint, so the dialog never
 * flashes in front of someone who has already answered. While the answer is
 * being restored, the page renders `restoring` for one frame and nothing else.
 */
export function useRestoredSeat(room: string): { restoring: boolean } {
  const { name } = useSession()
  const seat = useMemo(() => (name ? null : recallSeat(room)), [room, name])
  useLayoutEffect(() => {
    if (!name && seat) session.set(seat)
  }, [name, seat])
  return { restoring: !name && seat !== null }
}
