import type { CompanionHealth, CompanionStat } from '@cineden/protocol'
import { companionBase, type Pair } from './pair'

export type RangeCheck = {
  label: string
  start: number
  end: number
  requested: string
  status: number
  bytes: number
  contentRange: string
  expectedSha: string | null
  actualSha: string | null
  match: boolean | null
  error: string | null
}

export type SeekCheck = { fraction: number; target: number; landed: number; ms: number }

export type PlaybackCheck = {
  firstFrameMs: number | null
  canPlayMs: number | null
  duration: number | null
  width: number
  height: number
  seeks: SeekCheck[]
  error: string | null
}

export type Spike1Result = {
  health: CompanionHealth | null
  stat: CompanionStat | null
  ranges: RangeCheck[]
  unsatisfiable: { status: number; contentRange: string } | null
  playback: PlaybackCheck | null
  errors: string[]
}

export function describe(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message}`
  return String(error)
}

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { cache: 'no-store' })
  if (!res.ok) throw new Error(`${url} answered HTTP ${res.status}`)
  return (await res.json()) as T
}

export async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

async function fetchRange(base: string, start: number, end: number) {
  const res = await fetch(`${base}/file`, {
    headers: { Range: `bytes=${start}-${end}` },
    cache: 'no-store',
  })
  const bytes = new Uint8Array(await res.arrayBuffer())
  return { res, bytes }
}

/**
 * The companion computed these hashes from the same bytes straight off disk,
 * so a match proves the hop through loopback and CORS was byte-exact (RULES D8).
 */
export async function checkRanges(pair: Pair, size: number, log: (line: string) => void): Promise<RangeCheck[]> {
  const base = companionBase(pair)
  const checks: RangeCheck[] = []

  for (let index = 0; index < pair.ranges.length; index += 1) {
    const range = pair.ranges[index]!
    const expectedSha = pair.hashes[index] ?? null
    const label = index === 0 ? 'first slice' : index === pair.ranges.length - 1 ? 'last slice' : `slice ${index + 1}`
    const requested = `bytes=${range.start}-${range.end}`
    try {
      const { res, bytes } = await fetchRange(base, range.start, range.end)
      const actualSha = await sha256Hex(bytes)
      const contentRange = res.headers.get('content-range') ?? ''
      const wantedContentRange = `bytes ${range.start}-${range.end}/${size}`
      const lengthOk = bytes.byteLength === range.end - range.start + 1
      const parsedOk = res.status === 206 && contentRange === wantedContentRange
      checks.push({
        label,
        start: range.start,
        end: range.end,
        requested,
        status: res.status,
        bytes: bytes.byteLength,
        contentRange,
        expectedSha,
        actualSha,
        match: expectedSha ? expectedSha === actualSha : null,
        error: parsedOk && lengthOk ? null : `expected 206 with ${wantedContentRange} and ${range.end - range.start + 1} bytes`,
      })
      log(`${label} ${requested} → ${res.status}, ${bytes.byteLength} bytes, sha ${actualSha.slice(0, 12)}…`)
    } catch (error) {
      checks.push({
        label,
        start: range.start,
        end: range.end,
        requested,
        status: 0,
        bytes: 0,
        contentRange: '',
        expectedSha,
        actualSha: null,
        match: null,
        error: describe(error),
      })
      log(`${label} ${requested} → ${describe(error)}`)
    }
  }

  return checks
}

/** RULES D8: an unsatisfiable range must answer 416 with `bytes /*<size>`. */
export async function checkUnsatisfiable(pair: Pair, size: number) {
  const res = await fetch(`${companionBase(pair)}/file`, {
    headers: { Range: `bytes=${size + 10}-${size + 20}` },
    cache: 'no-store',
  })
  return { status: res.status, contentRange: res.headers.get('content-range') ?? '' }
}

function once(element: HTMLElement, type: string, timeoutMs = 60_000): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      element.removeEventListener(type, handler)
      reject(new Error(`timed out waiting for ${type}`))
    }, timeoutMs)
    const handler = () => {
      window.clearTimeout(timer)
      resolve()
    }
    element.addEventListener(type, handler, { once: true })
  })
}

/**
 * Plays the paired file straight from the companion app and measures the two
 * numbers PLAN §22.1 cares about: time to first frame and seek latency.
 */
export async function measurePlayback(src: string, fractions: number[]): Promise<PlaybackCheck> {
  const video = document.createElement('video')
  video.muted = true
  video.preload = 'auto'
  video.playsInline = true
  video.crossOrigin = 'anonymous'
  video.style.cssText = 'width:320px;background:#000'
  document.body.appendChild(video)

  const started = performance.now()
  let firstFrameMs: number | null = null
  video.addEventListener(
    'loadeddata',
    () => {
      if (firstFrameMs === null) firstFrameMs = performance.now() - started
    },
    { once: true },
  )

  const finish = (result: PlaybackCheck): PlaybackCheck => {
    video.pause()
    video.removeAttribute('src')
    video.load()
    video.remove()
    return result
  }

  const mediaError = new Promise<never>((_, reject) => {
    video.addEventListener(
      'error',
      () => {
        const detail = video.error ? `${video.error.code} ${video.error.message}` : 'unknown'
        reject(new Error(`media element error ${detail}`))
      },
      { once: true },
    )
  })

  video.src = src

  try {
    await Promise.race([once(video, 'canplay'), mediaError])
    const canPlayMs = performance.now() - started

    await Promise.race([video.play().then(() => undefined), mediaError])
    const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : null

    const seeks: SeekCheck[] = []
    if (duration) {
      for (const fraction of fractions) {
        const target = Math.min(duration - 0.5, Math.max(0, duration * fraction))
        const before = performance.now()
        video.currentTime = target
        await Promise.race([once(video, 'seeked'), mediaError])
        seeks.push({ fraction, target, landed: video.currentTime, ms: performance.now() - before })
      }
    }

    return finish({
      firstFrameMs,
      canPlayMs,
      duration,
      width: video.videoWidth,
      height: video.videoHeight,
      seeks,
      error: duration ? null : 'the media element reported no duration',
    })
  } catch (error) {
    return finish({
      firstFrameMs,
      canPlayMs: null,
      duration: Number.isFinite(video.duration) ? video.duration : null,
      width: video.videoWidth,
      height: video.videoHeight,
      seeks: [],
      error: describe(error),
    })
  }
}

export async function runSpike1(pair: Pair, log: (line: string) => void, fractions: number[]): Promise<Spike1Result> {
  const result: Spike1Result = { health: null, stat: null, ranges: [], unsatisfiable: null, playback: null, errors: [] }

  try {
    result.health = await getJson<CompanionHealth>(`http://127.0.0.1:${pair.port}/health`)
    log(`health: ok=${result.health.ok} version=${result.health.version} protocol=${result.health.protocol}`)
  } catch (error) {
    result.errors.push(`health: ${describe(error)}`)
    log(`health failed: ${describe(error)}`)
    return result
  }

  try {
    result.stat = await getJson<CompanionStat>(`${companionBase(pair)}/stat`)
    log(`stat: ${result.stat.name} — ${result.stat.size} bytes, ${result.stat.mime}`)
  } catch (error) {
    result.errors.push(`stat: ${describe(error)}`)
    log(`stat failed: ${describe(error)}`)
    return result
  }

  const size = result.stat.size
  result.ranges = await checkRanges(pair, size, log)

  try {
    result.unsatisfiable = await checkUnsatisfiable(pair, size)
    const ok = result.unsatisfiable.status === 416 && result.unsatisfiable.contentRange === `bytes */${size}`
    if (!ok) result.errors.push(`416 check: got ${result.unsatisfiable.status} / ${result.unsatisfiable.contentRange}`)
    log(`unsatisfiable range → ${result.unsatisfiable.status} ${result.unsatisfiable.contentRange}`)
  } catch (error) {
    result.errors.push(`416 check: ${describe(error)}`)
  }

  result.playback = await measurePlayback(`${companionBase(pair)}/file`, fractions)
  const playback = result.playback
  if (playback.error) {
    result.errors.push(`playback: ${playback.error}`)
  } else {
    log(
      `playback: first frame ${playback.firstFrameMs?.toFixed(0) ?? '—'} ms, canplay ${playback.canPlayMs?.toFixed(0) ?? '—'} ms, ` +
        `${playback.width}×${playback.height}, ${playback.seeks.map((s) => `${(s.fraction * 100).toFixed(0)}% ${s.ms.toFixed(0)}ms`).join(' · ')}`,
    )
  }

  return result
}
