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
 * that pair, because the other side's egress is this side's ingress.
 *
 * §10.4's figures: warn once at 80% of 6 GB, stop at 100%.
 */
import { trace } from '@/lib/trace'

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
}

export type RelayBudget = {
  /** Count one connection. Call it once per `RTCPeerConnection` the session opens. */
  watch(connection: RTCPeerConnection): void
  stop(): void
}

/** §10.4: 6 GB of relayed traffic per session, ingress and egress together. */
const DEFAULT_LIMIT = 6_000_000_000
const WARN_FRACTION = 0.8
const POLL_MS = 1000
/** Publish when the count moves by a twentieth of the allowance, not every tick. */
const PUBLISH_STEP = 0.05

export const EMPTY_RELAY: RelayState = { mode: 'unknown', bytes: 0, limit: 0, warned: false, spent: false }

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
  const state: RelayState = { mode: 'unknown', bytes: 0, limit: configuredLimit(), warned: false, spent: false }
  /** Every connection the session opened, and whether its live pair is relayed. */
  const connections = new Map<RTCPeerConnection, boolean>()
  /** The last totals seen on each connection's pair, so deltas can be added. */
  const seen = new Map<RTCPeerConnection, { pair: string; sent: number; received: number }>()
  let published = ''

  const publish = () => {
    // Evidence reads this, exactly as it reads `__cinedenVoice` (§22.4).
    ;(window as unknown as { __cinedenRelay?: RelayState }).__cinedenRelay = { ...state }
    const key = `${state.mode}|${state.limit}|${Math.floor(state.bytes / Math.max(1, state.limit) / PUBLISH_STEP)}|${state.warned}|${state.spent}`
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
      trace('relay: allowance spent, stopping playback')
    }
  }

  function setMode() {
    let relayed = false
    for (const overRelay of connections.values()) relayed ||= overRelay
    state.mode = relayed ? 'relayed' : connections.size > 0 ? 'direct' : 'unknown'
  }

  async function sample(connection: RTCPeerConnection) {
    const report = await connection.getStats().catch(() => null)
    if (!report) return

    let pair: PairStats | null = null
    report.forEach((entry) => {
      const stat = entry as unknown as { type?: string; state?: string; nominated?: boolean }
      // The nominated succeeded pair is the one carrying traffic; a connection
      // can hold several candidates but only one of these.
      if (stat.type === 'candidate-pair' && stat.state === 'succeeded' && stat.nominated) pair = entry as unknown as PairStats
    })
    if (!pair) return
    const stats = pair as PairStats

    const typeOf = (id?: string) =>
      (id ? (report.get(id) as unknown as { candidateType?: string } | undefined)?.candidateType : undefined) ?? 'unknown'
    const overRelay = typeOf(stats.localCandidateId) === 'relay' || typeOf(stats.remoteCandidateId) === 'relay'

    const sent = stats.bytesSent ?? 0
    const received = stats.bytesReceived ?? 0
    const before = seen.get(connection)
    // A different pair starts its own totals at zero, so the difference against
    // the old pair's would be meaningless; it becomes the new baseline instead.
    if (before && before.pair === stats.id && overRelay) {
      add(Math.max(0, sent - before.sent) + Math.max(0, received - before.received))
    }
    seen.set(connection, { pair: stats.id, sent, received })
    connections.set(connection, overRelay)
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
    publish()
  }

  const timer = window.setInterval(() => void tick(), POLL_MS)

  return {
    watch(connection: RTCPeerConnection) {
      if (connections.has(connection)) return
      connections.set(connection, false)
      seen.delete(connection)
    },
    stop() {
      window.clearInterval(timer)
      connections.clear()
      seen.clear()
    },
  }
}
