/**
 * §13's pre-flight check: what this file needs from this connection, and what
 * the connection actually gives.
 *
 * The rule is that nothing starts blind. A viewer that cannot keep up is not a
 * slower movie, it is a movie that stops every few seconds, and the person who
 * can prevent it is the host, before anyone has sat down. So the host pushes
 * three seconds of data through the channels it already opened (§13.1), reads
 * the movie's own bitrate from its size and duration (§13.4), and the two
 * numbers decide the verdict.
 *
 * §13.6 changes the question when the session is relayed: there the connection's
 * speed is not the limit, the relay's remaining allowance is. A file that would
 * spend it inside half an hour is refused, because a session that stops at the
 * cap stops in the middle of the film.
 *
 * §13.3's camera reservation is counted when a camera is on (§14.3), and the
 * split names it; a split measured without one says nothing about a camera.
 * Voice is 32 kbps per stream (§14.1).
 */

/** §20.2 `relay-short` needs a number of minutes; §13.6 says thirty. */
export const RELAY_MINIMUM_SECONDS = 30 * 60
/** §13.3: voice ≈ 0.06 Mbps per stream. */
const VOICE_MBPS = 0.06
/** §13.3/§14.3: the camera's slot when it is on — a 1.8 Mbps send plus its share. */
export const CAMERA_MBPS = 2.0
/** §13.5's thresholds, as a multiple of what the movie needs. */
const SMOOTH = 1.5
export const TIGHT = 1.0

export type PreflightVerdict =
  /** ≥1.5× headroom: §13.5's "Plays smoothly." */
  | 'smooth'
  /** 1.0–1.5×: it will play, and busy moments will show. */
  | 'tight'
  /** <1.0×: it will keep buffering, and the host decides. */
  | 'slow'
  /** §13.6: the relay's allowance runs out inside 30 minutes, so this is refused. */
  | 'relay-short'
  /** Nothing measurable: no viewer, no duration, or the probe moved no bytes. */
  | 'unknown'

export type Preflight = {
  verdict: PreflightVerdict
  /** Aggregate goodput the probe measured across every viewer, in Mbps. */
  mbps: number
  /** The movie's own bitrate, from its size and duration, in Mbps. */
  bitrate: number
  /** What the movie needs from this connection: bitrate × viewers, in Mbps. */
  need: number
  viewers: number
  /** mbps − need − voice − camera, in Mbps: what is left over, negative when short. */
  headroom: number
  /** §13.3: whether a camera's 2 Mbps was reserved when this was measured. */
  camera: boolean
  /** §13.6: seconds of playback the relay's remaining allowance buys, or null. */
  relaySeconds: number | null
}

/** §13.4: `size × 8 / duration`. Zero when the duration is not known yet. */
export function movieBitrate(sizeBytes: number, durationSeconds: number): number {
  if (!(sizeBytes > 0) || !Number.isFinite(durationSeconds) || !(durationSeconds > 0)) return 0
  return (sizeBytes * 8) / durationSeconds / 1e6
}

/**
 * One decimal below 10, whole numbers above: the figures are read at a glance
 * and "18 Mbps" is not less true than "18.3 Mbps".
 */
export function fmtMbps(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0'
  if (value >= 10) return String(Math.round(value))
  // One decimal rounds a slow link's 0.05 Mbps to "0.0", which reads as no
  // measurement at all — the one thing the panel must never say about a link
  // that is merely slow (§28.28).
  if (value >= 1) return value.toFixed(1)
  const small = value.toFixed(2)
  return small === '0.00' ? '<0.01' : small
}

/**
 * §13.6's projection, in the same accounting the cap itself uses: every viewer's
 * connection carries the movie's bitrate, so the allowance drains at
 * `bitrate × viewers` per second. The relay's own meter counts both legs of each
 * crossing, so it may reach the allowance sooner than this — the estimate is
 * about when *this session* stops, which is the number §10.4 acts on.
 */
export function relaySecondsLeft(limit: number, bytes: number, bitrate: number, viewers: number): number | null {
  // Bitrate is Mbit/s and the allowance is bytes: the conversion has to be in
  // this line or a 20 MB allowance reads as twenty years (§28.25).
  const spendPerSecond = (bitrate * 1e6 * viewers) / 8
  if (!(spendPerSecond > 0) || !(limit > 0)) return null
  return Math.max(0, limit - bytes) / spendPerSecond
}

export function judge(input: {
  mbps: number
  bitrate: number
  viewers: number
  relay: { mode: 'unknown' | 'direct' | 'relayed'; bytes: number; limit: number }
  /** §13.3: a camera is on, so its 2 Mbps comes out of the headroom. */
  camera?: boolean
}): Preflight {
  const { mbps, bitrate, viewers, relay } = input
  const camera = input.camera === true
  const need = bitrate * viewers
  const voice = VOICE_MBPS * viewers
  const headroom = mbps - need - voice - (camera ? CAMERA_MBPS : 0)
  const relaySeconds =
    relay.mode === 'relayed' ? relaySecondsLeft(relay.limit, relay.bytes, bitrate, viewers) : null

  // §13.6 is asked first and answered without the probe: the allowance is a
  // fact about the relay, not a rate. A relayed session whose probe moved
  // nothing — which is what a slow relay does to a three-second probe — must
  // still be refused when the file would spend the allowance inside half an
  // hour, instead of falling through to `unknown` and starting (§28.25).
  let verdict: PreflightVerdict
  if (relaySeconds !== null && relaySeconds < RELAY_MINIMUM_SECONDS) verdict = 'relay-short'
  // No bitrate, or no channel to measure, is nothing measured. A rate of zero
  // with a viewer on the other end is not: the probe ran and three seconds
  // crossed nothing, which is the worst connection there is and §13.5's
  // `slow`, not a reason to start the movie (§28.28).
  else if (!(bitrate > 0) || viewers === 0) verdict = 'unknown'
  else if (mbps >= need * SMOOTH) verdict = 'smooth'
  else if (mbps >= need * TIGHT) verdict = 'tight'
  else verdict = 'slow'

  return { verdict, mbps, bitrate, need, viewers, headroom, camera, relaySeconds }
}

/** §13.5's and §20.2's sentences, verbatim. */
export function preflightMessage(p: Preflight): string {
  switch (p.verdict) {
    case 'smooth':
      return 'Plays smoothly.'
    case 'tight':
      return 'Will play, may stutter at busy moments.'
    case 'slow':
      return `This needs about ${fmtMbps(p.need)} Mbps. The connection is giving ${fmtMbps(p.mbps)}. Playback will keep stopping.`
    case 'relay-short': {
      // A test cap can buy less than two minutes, and "about 1 minutes" is how
      // the refusal reads when it does (§28.24).
      const minutes = Math.max(1, Math.floor((p.relaySeconds ?? 0) / 60))
      return `The relay has about ${minutes} minute${minutes === 1 ? '' : 's'} of this file left. Playback stops at that limit, so it won't start.`
    }
    default:
      return ''
  }
}

/**
 * §13.7's split in plain numbers, one line: what the movie wants, what voice
 * reserves, what the connection gave, and what is left over.
 */
export function preflightLine(p: Preflight): string {
  const parts = [`movie ${fmtMbps(p.bitrate)} Mbps${p.viewers > 1 ? ` × ${p.viewers}` : ''}`]
  if (p.viewers > 0) parts.push(`voice ${fmtMbps(VOICE_MBPS * p.viewers)}`)
  if (p.camera) parts.push(`camera ${fmtMbps(CAMERA_MBPS)}`)
  parts.push(`connection ${fmtMbps(p.mbps)} Mbps`)
  if (p.verdict !== 'unknown') parts.push(`${fmtMbps(Math.max(0, p.headroom))} Mbps headroom`)
  return parts.join(' · ')
}
