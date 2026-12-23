/**
 * The relay budget (PLAN §10.3, §10.4).
 *
 * A relayed session is a paid session: Metered's free tier is 20 GB/month, and a
 * pair that cannot see each other has no cheaper path. So the movie connection
 * to each viewer is watched here, the selected candidate pair says whether the
 * traffic is going through the relay, and the bytes that cross a relayed pair
 * are counted as the provider counts them — both directions. Voice is not
 * counted, and §10.4 says so plainly.
 *
 * The count is per page, which is the same number as per pair: this side's
 * `bytesSent + bytesReceived` on a relayed pair is what the provider meters for
 * that pair, because the other side's egress is this side's ingress. §28.66 adds
 * the camera: it is another connection per pair, and one pair (guest↔guest)
 * never crosses the tab that holds this budget, so the camera's own tab measures
 * it and reports the delta through `addReported`.
 *
 * §10.4's figures: warn once at 80% of 6 GB, stop at 100%.
 */
import { trace } from '@/lib/trace'
import { relayAccess, startRelayClock } from './ice'

export type RelayState = {
  /** `unknown` until a candidate pair is nominated, `direct` if neither end is a relay. */
  mode: 'unknown' | 'direct' | 'relayed'
  /** Relayed bytes in both directions, as the provider meters them. */
  bytes: number
  /** 6 GB, or the evidence override (§22.4). */
  limit: number
  /** The 80% notice has been shown. */
  warned: boolean
  /** The allowance is spent: §10.4 says playback stops. */
  spent: boolean
  /** Which allowance this is: a free session, or one a code lifted (§28.36). */
  allowance: 'unavailable' | 'free' | 'unlocked' | 'refused'
  /** When a free session ends, epoch ms; 0 when there is no time limit. */
  until: number
  /** Why playback stopped: the byte cap, or the twenty minutes. */
  why: 'bytes' | 'time' | null
}

export type RelayBudget = {
  /** Count one connection. Call it once per `RTCPeerConnection` the session opens. */
  watch(connection: RTCPeerConnection): void
  /** §28.66: relayed camera bytes another tab measured on its own connection. */
  addReported(bytes: number): void
  stop(): void
}

/** One report cannot claim more than this, so a wrong number cannot spend the cap alone. */
const REPORT_MAX = 2_500_000

/** The nominated pair carrying a connection's traffic, and whether it is relayed. */
export type RelayedPair = { id: string; sent: number; received: number; relayed: boolean }

/**
 * Read one connection's live pair. Shared with the camera (§28.66), so a camera
 * connection is measured exactly as the movie's is: the nominated succeeded pair
 * decides the path, and either end being a relay candidate counts as relayed.
 */
export async function sampleRelayed(connection: RTCPeerConnection): Promise<RelayedPair | null> {
  const report = await connection.getStats().catch(() => null)
  if (!report) return null
  let pair: PairStats | null = null
  report.forEach((entry) => {
    const stat = entry as unknown as { type?: string; state?: string; nominated?: boolean }
    if (stat.type === 'candidate-pair' && stat.state === 'succeeded' && stat.nominated) pair = entry as unknown as PairStats
  })
  if (!pair) return null
  const stats = pair as PairStats
  const typeOf = (id?: string) =>
    (id ? (report.get(id) as unknown as { candidateType?: string } | undefined)?.candidateType : undefined) ?? 'unknown'
  return {
    id: stats.id,
    sent: stats.bytesSent ?? 0,
    received: stats.bytesReceived ?? 0,
    relayed: typeOf(stats.localCandidateId) === 'relay' || typeOf(stats.remoteCandidateId) === 'relay',
  }
}

/** §10.4: 6 GB of relayed traffic per session, ingress and egress together. */
const DEFAULT_LIMIT = 6_000_000_000
const WARN_FRACTION = 0.8
const POLL_MS = 1000
/** Publish when the count moves by a twentieth of the allowance, not every tick. */
const PUBLISH_STEP = 0.05

export const EMPTY_RELAY: RelayState = {
  mode: 'unknown',
  bytes: 0,
  limit: 0,
  warned: false,
  spent: false,
  allowance: 'unavailable',
  until: 0,
  why: null,
}

/**
 * §22.4's harness lowers the cap so the stop can be measured inside one movie.
 * A 6 GB stop would need three hours of a 6 Mbit/s film; a 3 MB one is the same
 * code path, twenty seconds in. Nothing but evidence sets this.
 */
function configuredLimit(): number {
  const override = (window as unknown as { __cinedenRelayCap?: unknown }).__cinedenRelayCap
  return typeof override === 'number' && Number.isFinite(override) && override > 0 ? override : DEFAULT_LIMIT
}

type PairStats = {
  id: string
  localCandidateId?: string
  remoteCandidateId?: string
  bytesSent?: number
  bytesReceived?: number
}

export function createRelayBudget(onChange: (state: RelayState) => void): RelayBudget {
  const state: RelayState = {
    mode: 'unknown',
    bytes: 0,
    limit: configuredLimit(),
    warned: false,
    spent: false,
    allowance: 'unavailable',
    until: 0,
    why: null,
  }
  /** Every connection the session opened, and whether its live pair is relayed. */
  const connections = new Map<RTCPeerConnection, boolean>()
  /** The last totals seen on each connection's pair, so deltas can be added. */
  const seen = new Map<RTCPeerConnection, { pair: string; sent: number; received: number }>()
  let published = ''
  /** When the free window was last asked to start, so a failing ask is not a loop. */
  let clockAsked = 0

  const publish = () => {
    // Evidence reads this, exactly as it reads `__cinedenVoice` (§22.4).
    ;(window as unknown as { __cinedenRelay?: RelayState }).__cinedenRelay = { ...state }
    const key = `${state.mode}|${state.limit}|${Math.floor(state.bytes / Math.max(1, state.limit) / PUBLISH_STEP)}|${state.warned}|${state.spent}|${state.allowance}|${state.until}|${state.why}`
    if (key === published) return
    published = key
    onChange({ ...state })
  }

  function add(bytes: number) {
    if (bytes <= 0 || state.spent) return
    // Read each time, so evidence can lower the cap mid-session (§22.4) instead
    // of guessing a total before the movie starts. Normal use reads 6 GB here.
    state.limit = configuredLimit()
    state.bytes += bytes
    if (!state.warned && state.bytes >= state.limit * WARN_FRACTION) {
      state.warned = true
      trace(`relay: ${Math.round((state.bytes / state.limit) * 100)}% of the session's relay allowance`)
    }
    if (state.bytes >= state.limit) {
      state.spent = true
      state.why = 'bytes'
      trace('relay: allowance spent, stopping playback')
    }
  }

  /**
   * §28.37: the twenty minutes belong to the movie, not to the tab. `/turn`
   * answers "allowed, not started" (`until: 0`) because a tab asks before it
   * knows whether ICE will need the relay at all; the clock starts here, on the
   * first tick that finds a nominated pair actually carrying the movie over it.
   * Retried every few seconds until the room service answers.
   */
  async function ensureClock() {
    const now = relayAccess()
    if (state.mode !== 'relayed' || now.kind !== 'free' || now.until > 0) return
    if (Date.now() - clockAsked < 5000) return
    clockAsked = Date.now()
    await startRelayClock()
  }

  /**
   * §28.36: the free session's twenty minutes, and the code that lifts it. The
   * end time comes from the room service, so both ends of the connection stop
   * at the same moment rather than each counting their own clock. An unlock
   * clears the stop as soon as `/turn` is asked again — no renegotiation, the
   * relay is already carrying the movie.
   */
  function checkTime() {
    const access = relayAccess()
    state.allowance = access.kind
    state.until = access.kind === 'free' ? access.until : 0
    if (state.mode !== 'relayed') return
    // §28.97: `until: 0` in a free answer means the room may relay and its
    // twenty minutes have not started yet (§28.37) — /turn says that before ICE
    // knows the path, and the clock starts with the first relayed byte. A tick
    // that landed between the relayed pair appearing and `/turn/start`
    // answering compared the clock with that 0 and stopped the movie one second
    // before the clock it had just asked for began.
    const live = access.kind === 'free' && access.until > 0 && Date.now() < access.until
    if (state.spent && state.why === 'time' && (access.kind !== 'free' || live)) {
      state.spent = false
      state.why = null
      trace('relay: limit lifted')
      return
    }
    if (access.kind === 'free' && access.until > 0 && Date.now() >= access.until && !state.spent) {
      state.spent = true
      state.why = 'time'
      trace('relay: free session ended, stopping playback')
    }
  }

  function setMode() {
    let relayed = false
    for (const overRelay of connections.values()) relayed ||= overRelay
    state.mode = relayed ? 'relayed' : connections.size > 0 ? 'direct' : 'unknown'
  }

  async function sample(connection: RTCPeerConnection) {
    const pair = await sampleRelayed(connection)
    if (!pair) return
    const before = seen.get(connection)
    // A different pair starts its own totals at zero, so the difference against
    // the old pair's would be meaningless; it becomes the new baseline instead.
    if (before && before.pair === pair.id && pair.relayed) {
      add(Math.max(0, pair.sent - before.sent) + Math.max(0, pair.received - before.received))
    }
    seen.set(connection, { pair: pair.id, sent: pair.sent, received: pair.received })
    connections.set(connection, pair.relayed)
  }

  async function tick() {
    for (const connection of [...connections.keys()]) {
      if (connection.connectionState === 'closed') {
        connections.delete(connection)
        seen.delete(connection)
        continue
      }
      await sample(connection)
    }
    setMode()
    await ensureClock()
    checkTime()
    publish()
  }

  const timer = window.setInterval(() => void tick(), POLL_MS)

  return {
    watch(connection: RTCPeerConnection) {
      if (connections.has(connection)) return
      connections.set(connection, false)
      seen.delete(connection)
    },
    /**
     * §28.66: a viewer's camera bytes, measured there and reported here. A
     * guest↔guest camera connection never crosses this tab, so without the
     * report that traffic would sit outside a cap that claims to count the
     * session. One report is clamped to a few seconds of the camera's own cap.
     */
    addReported(bytes: number) {
      if (!Number.isFinite(bytes) || bytes <= 0) return
      add(Math.min(bytes, REPORT_MAX))
    },
    stop() {
      window.clearInterval(timer)
      connections.clear()
      seen.clear()
    },
  }
}
