/**
 * The room service's wire vocabulary (PLAN §8, §9.2, §9.3).
 *
 * M0 kept rooms inside one browser with a `BroadcastChannel` (§28.16). M1 puts
 * them on a Durable Object, so these types are the single description of what
 * a page posts and what the room sends back. The page and the worker both read
 * this file, which is what stops the two drifting apart.
 *
 * A socket carries the room's own events *and* the peers' signalling: the room
 * relays anything it does not act on to the other members of the same room, so
 * an SDP offer and a "Sam paused at 4:12" notice travel the same way they did
 * over the browser channel. The room acts on `hello`, `bye`, `chat` and
 * `typing`; the rest passes through (§28.19).
 */

export type Role = 'host' | 'viewer'

/**
 * A member as the room sees it: name in memory only, never stored (§8.3).
 *
 * §28.72: `mic` and `cam` are what the other seats show — whether that person's
 * microphone is open and whether their camera is sending. They are part of the
 * presence the room already carries, not a stored profile.
 */
export type Member = { id: string; name: string; role: Role; seen: number; mic?: boolean; cam?: boolean }

export type RoomFile = { name: string; size: number; mime: string }

export type ChatMessage = { id: string; from: string; at: number; text: string; notice?: boolean }

export type EndReason = 'host-left' | 'movie-ended' | 'left' | 'update'

/** Everything a page says to the other pages in its room. */
export type RoomEvent =
  | { t: 'hello'; id: string; name: string; role: Role; file: RoomFile | null }
  /** Liveness; answered on the same socket, whether or not it holds a seat. */
  | RoomPing
  /** Asks whether a host is here, without taking a seat in the room. */
  | { t: 'probe'; id: string }
  | { t: 'here'; id: string; name: string; role: Role }
  | { t: 'bye'; id: string; name: string; role: Role }
  | { t: 'full'; id: string }
  /** `to` names one viewer: a seat that arrives mid-movie skips the couch. */
  | { t: 'start'; id: string; to?: string }
  /** A one-line system message, such as "Alex paused at 4:12." */
  | { t: 'notice'; id: string; text: string }
  /**
   * A viewer hands a reloaded host the position the room had reached, so the
   * movie continues instead of starting over on the couch.
   */
  | { t: 'handoff'; id: string; position: number }
  | { t: 'ended'; id: string; reason: Exclude<EndReason, 'left'>; host: string }
  | { t: 'chat'; id: string; from: string; at: number; text: string; sentAt: number }
  | { t: 'typing'; id: string; from: string; until: number }
  /**
   * §28.49: one emoji, sent to everyone in the room and drawn over the movie.
   * The room relays it like a notice and keeps nothing: there is no history, so
   * a tab that was not open when it happened never sees it. `id` is the
   * sender's own key, which is what lets the sender draw its copy at once.
   */
  | { t: 'reaction'; id: string; emoji: string }
  /**
   * §28.72: this seat's microphone and camera, so every other seat can show
   * whether the person is muted or sharing a picture. Sent when either changes
   * and with the heartbeat, so a late joiner learns it within a few seconds.
   * The room relays it like the rest; nothing is stored.
   */
  | { t: 'presence'; id: string; mic: boolean; cam: boolean }

/** The room's first frame to a socket that has been given a seat (§9.3). */
export type Welcome = {
  t: 'welcome'
  you: string
  code: string
  members: Member[]
  protocol: number
}

/**
 * Liveness, asked by a page and answered by the room itself.
 *
 * The room is otherwise silent until somebody speaks, so a page cannot tell a
 * quiet room from a socket that no longer carries anything — a network that
 * vanished leaves no FIN to report. `ping` costs one frame and `pong` comes back
 * on the same socket; nothing about the room's state is involved, so an unseated
 * socket (a prober, a refused fourth person) can ask it too.
 */
export type RoomPing = { t: 'ping'; at: number }
export type RoomPong = { t: 'pong'; at: number }

/** What arrives on a socket: the room's own events, or its answer to a join. */
export type RoomMessage = RoomEvent | Welcome | RoomPong

export const ROOM_PATH = '/ws'

/** Long enough for a code in the invite link, short enough to type out. */
export const ROOM_CODE_PATTERN = /^[A-Z0-9]{4,8}$/

/** A display name is a label, not a paragraph; RULES C1 keeps it in memory. */
export const ROOM_NAME_MAX = 24

/** C4: chat is capped in size as well as in memory. */
export const ROOM_CHAT_MAX = 500

/**
 * How long a member may go unheard before its seat is cleared (§8.4).
 *
 * 90s, not the 40s this section first said: a hidden tab has its timers
 * throttled to about once a minute in Chromium, and a host tab behind a viewer
 * tab is hidden, so a 40s window emptied a seat that was still being sat on.
 * §28.15 measured all three seats surviving seven minutes idle; this keeps that
 * true against a real service too (§28.19).
 */
export const ROOM_STALE_MS = 90_000

/** The alarm is a janitor, not a heartbeat: one sweep a minute is enough (§8.4). */
export const ROOM_ALARM_MS = 60_000

/** §8.5's per-connection limits. Exceeding one drops the message silently. */
export const CHAT_LIMIT = { count: 10, windowMs: 10_000 } as const
export const TYPING_LIMIT = { count: 1, windowMs: 2000 } as const
/**
 * 90, not 60 (§28.65). A full room is **three connections per pair** — movie,
 * voice (§14.1) and the optional camera (§14.3) — and two pairs per tab, so one
 * tab negotiates **six** connections: two offers and four answers for the tab
 * that was already in the room, or four answers and two offers for one joining
 * later. One connection gathers **9 candidates** (2 host, 1 srflx, 6 relay) with
 * the ICE list the room service hands out, and each candidate is its own frame.
 * The burst is therefore 6 × (1 offer + 9) = 60, plus the viewer repair asks
 * (voice and camera each ask every 3 s for a minute: at most 7 in a window), and
 * one retried offer adds 10 more — 77. A dropped candidate is a pair that never
 * forms, so the limit is sized for the burst rather than the average: 90 leaves
 * a retry in hand and room for a third kind of connection if one is ever added.
 * The camera's own negotiating did not fit under 60: that is why this moved.
 */
export const SIGNAL_LIMIT = { count: 90, windowMs: 10_000 } as const

/** A frame larger than this is not one of ours; SDP is a few KB at most. */
export const ROOM_FRAME_MAX = 64 * 1024

/**
 * The socket URL for one room. `origin` is the room service's own origin: the
 * site's origin in a built deployment, `http://127.0.0.1:8787` under `vite dev`.
 */
export function roomSocketUrl(code: string, origin: string): string {
  const url = new URL(origin)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  url.pathname = ROOM_PATH
  url.search = `?code=${encodeURIComponent(code.toUpperCase())}`
  url.hash = ''
  return url.toString()
}
