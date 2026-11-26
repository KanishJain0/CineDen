import type { CtrlMessage } from '@cineden/protocol'

/**
 * PLAN §12.2 — the viewer's estimate of how far the host's clock is from its own.
 *
 * `Date.now()` is too coarse to average: a loopback round trip is a millisecond
 * or two, so a 1 ms quantum would swamp the offset that the 200 ms target of
 * RULE A2 rests on. `performance.timeOrigin + performance.now()` shares the
 * `Date.now()` epoch at sub-millisecond resolution, so `t1` and `t3` use it.
 */
export function localNow(): number {
  return performance.timeOrigin + performance.now()
}

/** §12.2 step 4: five samples 500 ms apart. */
export const CLOCK_BURST = 5
export const CLOCK_BURST_GAP_MS = 500

/** §12.2 step 5: refresh every 20 s. */
export const CLOCK_REFRESH_MS = 20_000

type Sample = { offsetMs: number; rttMs: number }

/**
 * A sample is only interesting if its path is not much worse than the best one
 * seen. The 1 ms of slack is for the sub-millisecond noise a two-hop loopback
 * round trip always has: without it, a 0.4 ms best would lock out every later
 * sample and the offset would never refresh.
 */
const RTT_SLACK_MS = 1

export type ClockSync = {
  /** Every `clockRes` goes here; the reply is matched to its request by `t1`. */
  accept(message: { t1: number; t2: number }): void
  /** Host clock minus this clock, in ms. 0 until the first sample lands. */
  offsetMs(): number
  rttMs(): number
  samples(): number
  /** False until a round trip has completed: drift is not measurable before it. */
  synced(): boolean
  start(): void
  stop(): void
}

export function createClockSync(send: (message: CtrlMessage) => void): ClockSync {
  let best: Sample | null = null
  let taken = 0
  let burst: number[] = []
  let refresh: number | null = null

  const request = () => send({ t: 'clockReq', t1: localNow() })

  const stop = () => {
    for (const timer of burst) window.clearTimeout(timer)
    burst = []
    if (refresh !== null) {
      window.clearInterval(refresh)
      refresh = null
    }
  }

  return {
    accept(message) {
      const t3 = localNow()
      const rttMs = t3 - message.t1
      // A reply whose round trip is negative or absurd does not belong to a
      // request this viewer made; using it would poison the offset.
      if (!Number.isFinite(rttMs) || rttMs < 0 || rttMs > 5000) return
      if (best && rttMs > 2 * best.rttMs + RTT_SLACK_MS) return
      taken += 1
      const offsetMs = message.t2 - message.t1 - rttMs / 2
      // §12.2 step 4: keep the sample with the lowest RTT.
      if (!best || rttMs < best.rttMs) best = { offsetMs, rttMs }
    },
    offsetMs: () => best?.offsetMs ?? 0,
    rttMs: () => best?.rttMs ?? 0,
    samples: () => taken,
    synced: () => best !== null,
    start() {
      stop()
      burst = Array.from({ length: CLOCK_BURST }, (_, index) => window.setTimeout(request, index * CLOCK_BURST_GAP_MS))
      refresh = window.setInterval(request, CLOCK_REFRESH_MS)
    },
    stop,
  }
}
