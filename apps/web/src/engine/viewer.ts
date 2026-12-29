import { MAX_CONCURRENT_RANGES, MEDIA_WINDOW, PROBE_ID, PROTOCOL_VERSION, mediaUrl, type CtrlMessage } from '@cineden/protocol'
import { peerConfiguration } from './ice'
import { EMPTY_RELAY, type RelayState } from './relay'
import { createClockSync, localNow } from './clock'
import { judge, type Preflight } from './preflight'
import { unpackFrame } from './framing'
import { describe } from './loopback'
import { heapBytes } from './meter'
import { trace } from '@/lib/trace'
import { HOST_ID, openSignal, seatId } from './signal'

export type ViewerStatus = {
  state: string
  size: number
  mime: string
  /** §13.1/§28.44: the host's pre-flight is done, so the bytes may be fetched. */
  fileReady: boolean
  /** §28.45: the element stopped reading and is being given a new source. */
  recovering: boolean
  ranges: number
  bytesReceived: number
  driftMaxMs: number
  resyncs: number
  position: number
  driftNowMs: number
  pauseEvents: number
  /** §12.4 state: the rate the element is running at, and how often it was nudged. */
  rateNow: number
  softCorrections: number
  /** §12.2: host clock minus this clock, and the best round trip it came from. */
  clockOffsetMs: number
  clockRttMs: number
  /** Where the host's playhead is now, for the remote marker on the timeline. */
  hostPosition: number
  /** §12.5: seconds of media buffered ahead of the playhead, as last reported. */
  ahead: number
  /** The last 40 samples, oldest first: 20 s at the 500 ms heartbeat. */
  driftSamples: number[]
  heapStart: number | null
  heapNow: number | null
  lastError: string | null
  /** §10.3/§10.4: whether this session is relayed, and how much of its 6 GB is gone. */
  relay: RelayState
  /** §28.75: a range failed, so a media error is about the connection, not the format. */
  rangeFault: boolean
  /** §28.77: how many ranges the worker asked for, and the last few failures. */
  rangesRequested: number
  rangeErrors: string[]
  /** §28.79: the last few raw range headers and the byte span sent for each. */
  rangesSeen: string[]
  /** §28.90: the browser refused sound on the first play, so the movie started muted. */
  soundBlocked: boolean
  /** §28.103: each automatic gap correction, newest last: the kind, the drift it saw, and the lead it aimed with. */
  corrections: GapCorrection[]
  /** §13.2: this viewer's own pre-flight verdict for its download path. */
  preflight: Preflight | null
  /** §12.6: the host's last transport state; true after the host starts playing. */
  hostPlaying: boolean
}

/** §28.103: one gap correction, logged so the viewer status says what it saw and did. */
export type GapCorrection = {
  kind: 'gap' | 'catch-up' | 'stuck'
  /** Host minus viewer at the correction, in ms: positive means the viewer was behind. */
  driftMs: number
  /** How far ahead of the host's playhead the fresh source was aimed, in ms. */
  leadMs: number
}

type ActiveRange = {
  id: number
  port: MessagePort
  /** Bytes already handed to the Service Worker, so a retry resumes here. */
  next: number
  end: number
  /** How many times this range has been re-requested after a failure. */
  retries: number
}

/** A range is re-requested from where it stopped; past this it is really broken. */
const RANGE_RETRIES = 3

export type Viewer = {
  stop(): void
  startPlayback(at?: number): Promise<void>
  pausePlayback(): void
  /** §28.66: this tab's relayed camera bytes, for the host's relay budget (A3). */
  reportCameraBytes(bytes: number): void
}

/** Same URL in dev and in the build: dev serves it through the vite.config plugin. */
const SW_URL = '/sw.js'

/**
 * PLAN §12.4's bands, in seconds. Below the first band nothing moves; the two
 * soft bands are `playbackRate` nudges; past a second a seek is invisible next
 * to the gap it closes.
 */
const DRIFT_IGNORE = 0.1
const DRIFT_SOFT = 0.3
const DRIFT_HARD = 1
/**
 * §28.54: past this a guest is not drifting, it is behind — asleep, coming back
 * from a recovery, or following a jump its element has no bytes for. The host's
 * playhead is then the only place to be, buffered or not: a media element only
 * ever reads a short run ahead of itself, so waiting for its buffer to reach a
 * figure minutes away would leave it behind for ever.
 */
const CATCHUP_DRIFT = 5
/** §12.4: never exceed ±8% rate. */
const MAX_NUDGE = 0.08
/** §12.4: a nudge that has not closed the gap in 5 s gets a seek instead. */
const NUDGE_SETTLE_MS = 5000
/** §12.5: `buffer{buffering, ahead}` every 500 ms. */
const BUFFER_REPORT_MS = 500
/** A join that has not opened a channel in this long is tried again. */
const JOIN_RETRY_MS = 4000
/** A dropped host is retried quickly: a restarted host must not strand a viewer. */
const RECONNECT_MS = 1500
/**
 * §28.45: how long a stopped element waits before a new source is attached,
 * and how often. A frozen tab or a reconnecting connection stops the chunks
 * for longer than any wait the worker can hold, so the element is re-attached
 * rather than left dead; the count is what stops a file that cannot play.
 */
const RECOVERY_DELAY_MS = 1000
const MAX_RECOVERIES = 2
/**
 * §28.53: how long the element must play *continuously* in band before a failure
 * counts as a new one. It is a continuous run, not "30 s since any good
 * heartbeat": the old form was refreshed by the first seconds of every recovery
 * cycle, so a source that never came back was retried for ever.
 */
const HEALTHY_RESET_MS = 30_000
/**
 * §28.47: a recovered element asks for the file's head before it can be moved
 * to the host's position, and that one request used to be answered with a full
 * MEDIA_WINDOW — up to 8 MiB of movie nobody watches, fetched again on every
 * attempt and paid by the host's uplink too. A megabyte covers the container
 * header of a faststart MP4 many times over; if it does not, the element asks
 * again in another megabyte rather than the whole file being pulled forward.
 */
const RECOVERY_HEAD_WINDOW = 1024 * 1024
/**
 * §28.91: on an iPhone or iPad, a playing element that does not move for this
 * long has stopped reading without an error, so its source is put back at the
 * host's position.
 */
const STUCK_RESTART_MS = 5000
/** §28.91: automatic stuck restarts allowed before a healthy run resets them. */
const MAX_STUCK_RESTARTS = 3
/**
 * §28.96: on an iPhone or iPad the source is never nudged with a playback
 * rate, so a large gap is closed by a source restart. This is the least time
 * between two of those restarts: a restart lands the viewer a few tenths of a
 * second behind the host, and a fresh source restarted again before it has
 * settled is the §28.93 loop.
 */
const RESTART_COOLDOWN_MS = 10_000
/**
 * §28.103: on Apple touch a fresh source starts reading again a beat after it
 * is told where to go. That beat is what put a restart 0.7–1.0 s behind the
 * host (§28.96), so an Apple touch restart aims this far past the host's
 * playhead. The lead starts at §28.96's 0.8 s, is corrected by the drift seen
 * after each landing, and stays under RULES A2's one-second bound.
 */
const LANDING_DEFAULT_MS = 800
const LANDING_MAX_MS = 900
/** §28.103: least time between two automatic gap restarts on Apple touch. */
const GAP_RESTART_COOLDOWN_MS = 4000

/** §28.91: every browser on an iPhone or iPad runs WebKit. */
function isAppleTouch(): boolean {
  return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
}

/**
 * Browsers ask for more than they need (`bytes=0-` means "all of it"). Every
 * answer is clamped to MEDIA_WINDOW so one response can never buffer the file.
 */
function parseRangeHeader(
  header: string | null,
  size: number,
  window = MEDIA_WINDOW,
): { start: number; end: number } {
  const windowed = (start: number, requestedEnd: number) => ({
    start,
    end: Math.min(requestedEnd, size - 1, start + window - 1),
  })

  if (!header) return windowed(0, size - 1)

  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!match) throw new Error(`unsupported Range header: ${header}`)
  const rawStart = match[1] ?? ''
  const rawEnd = match[2] ?? ''
  if (rawStart === '' && rawEnd === '') throw new Error('empty Range header')
  if (rawStart === '') return windowed(Math.max(0, size - Number(rawEnd)), size - 1)

  const start = Number(rawStart)
  if (start >= size) throw new Error(`Range out of bounds: ${header}`)
  const requestedEnd = rawEnd === '' ? size - 1 : Math.min(Number(rawEnd), size - 1)
  if (start > requestedEnd) throw new Error(`Range out of bounds: ${header}`)
  return windowed(start, requestedEnd)
}

export function createViewer(
  video: HTMLVideoElement,
  onStatus: (status: ViewerStatus) => void,
  room: string | null = null,
  name = '',
): Viewer {
  const status: ViewerStatus = {
    state: 'starting',
    size: 0,
    mime: '',
    fileReady: false,
    recovering: false,
    ranges: 0,
    bytesReceived: 0,
    driftMaxMs: 0,
    resyncs: 0,
    position: 0,
    driftNowMs: 0,
    pauseEvents: 0,
    rateNow: 1,
    softCorrections: 0,
    clockOffsetMs: 0,
    clockRttMs: 0,
    hostPosition: 0,
    ahead: 0,
    driftSamples: [],
    // Captured when playback starts: a reused renderer can report a gigabyte of
    // leftover heap at mount, which says nothing about this session.
    heapStart: null,
    heapNow: heapBytes(),
    lastError: null,
    relay: EMPTY_RELAY,
    rangeFault: false,
    rangesRequested: 0,
    rangeErrors: [],
    rangesSeen: [],
    soundBlocked: false,
    corrections: [],
    preflight: null,
    hostPlaying: false,
  }
  /** §28.77: the same movie state the details panel shows, also readable from the phone's console. */
  function exposeMovie() {
    const element = video as HTMLVideoElement & { webkitDecodedFrameCount?: number; webkitDroppedFrameCount?: number }
    ;(window as unknown as { __cinedenMovie?: unknown }).__cinedenMovie = {
      readyState: element.readyState,
      networkState: element.networkState,
      paused: element.paused,
      currentTime: Number(element.currentTime.toFixed(2)),
      videoWidth: element.videoWidth,
      videoHeight: element.videoHeight,
      decodedFrames: element.webkitDecodedFrameCount ?? null,
      droppedFrames: element.webkitDroppedFrameCount ?? null,
      error: element.error ? { code: element.error.code, message: element.error.message } : null,
      mime: status.mime,
      size: status.size,
      rangesRequested: status.rangesRequested,
      rangesDone: status.ranges,
      rangeFault: status.rangeFault,
      rangeErrors: [...status.rangeErrors],
      rangesSeen: [...status.rangesSeen],
      lastError: status.lastError,
      corrections: status.corrections.map((correction) => ({ ...correction })),
    }
  }
  const publish = () => {
    status.heapNow = heapBytes()
    exposeMovie()
    onStatus({ ...status })
  }
  const noteRangeError = (text: string) => {
    status.rangeErrors = [...status.rangeErrors.slice(-4), text]
  }
  /**
   * §13.2: judge this viewer's own download path from the bytes the host's
   * probe delivered and the movie's bitrate. For a viewer the movie comes down
   * once, so one stream is the need (`viewers: 1`). §13.6 is checked first
   * inside `judge`, so a relayed session whose allowance would run out is
   * refused here too.
   */
  function judgeProbe() {
    if (!probeResult) return
    const result = judge({
      mbps: probeResult.mbps,
      bitrate: probeResult.bitrate,
      viewers: 1,
      relay: { mode: status.relay.mode, bytes: status.relay.bytes, limit: status.relay.limit },
    })
    status.preflight = result
    ;(window as unknown as { __cinedenViewerPreflight?: Preflight }).__cinedenViewerPreflight = result
    trace(`viewer: preflight ${result.verdict} ${result.mbps.toFixed(2)} Mbps for ${result.bitrate.toFixed(2)} Mbps`)
    publish()
  }

  let pc: RTCPeerConnection | null = null
  let ctrl: RTCDataChannel | null = null
  let nextRangeId = 1
  let started = false
  let stopped = false
  /** §21.4: the host spoke another protocol version; this pair is over and must not reconnect. */
  let mismatched = false
  /**
   * §13.2: the host's probe as this viewer saw it. Random probe frames arrive
   * on `bulk` under PROBE_ID; the ctrl start/end frames bracket the three
   * seconds. `probeResult` keeps this viewer's measured rate and the movie's
   * bitrate so the verdict can be judged again when the host's relay state
   * arrives (it can become known after the probe ends).
   */
  let probeWindow: { startedAt: number; bytes: number } | null = null
  let probeResult: { mbps: number; bitrate: number } | null = null
  let retryTimer: number | null = null
  let bufferTimer: number | null = null
  /** The host's last reported transport state; `null` until it says anything. */
  let hostPlaying: boolean | null = null
  /**
   * A transport event that arrived before the movie could be fetched. The host
   * sends both the `play` event and the file's size and type as soon as the
   * control channel opens (§28.44), but holds the bytes until its pre-flight
   * is finished (§13.1), so a viewer joining inside that gap would be told to
   * play a movie it has not been given: a black frame at 0:00 that nothing
   * later undoes, because every heartbeat assumes playback already began.
   * Held here and applied when the element finally has a source.
   */
  let held: Extract<CtrlMessage, { t: 'play' | 'seek' }> | null = null
  const active = new Map<number, ActiveRange>()
  /** §28.45: the element stopped reading and is between a failure and a source. */
  let recovering = false
  let recoveries = 0
  let recoveryTimer: number | null = null
  /**
   * Where the new source starts, from the host: it is the authority (§12.3).
   * While it is set the source is still being put back, and every range it
   * opens is answered small (§28.47).
   */
  let recoverTo: number | null = null
  /** §28.53: when the current continuous healthy run began; 0 while it is broken. */
  let healthySince = 0
  /** How long the last finished healthy run lasted, which is what an error reads. */
  let healthyRunMs = 0
  /** §28.91: on an iPhone, how far the element has moved and when it stopped moving. */
  let lastProgressAt = 0
  let stuckSince = 0
  let stuckRestarts = 0
  /** §28.95: when the source was last put back, for the restart cooldown. */
  let lastRestartAt = 0
  /** §28.103: when the host position was last measured here, so a restart can aim at where the host is now. */
  let hostPositionAt = 0
  /** §28.103: how far ahead of the host an Apple touch restart aims, and whether one is waiting to be measured. */
  let landingLeadMs = LANDING_DEFAULT_MS
  let landingCheck = false
  const appleTouch = isAppleTouch()
  /** §28.46: every listener this viewer registers, removed together on stop(). */
  const listeners = new AbortController()
  /**
   * §28.72: the movie starts with its sound, not muted. A browser that refuses
   * sound on its own still owes the guest a picture, so the first refusal starts
   * it muted — and the next touch anywhere turns the sound back on, instead of
   * leaving the room silent until somebody finds the volume control.
   */
  let soundBlocked = false
  function playSound() {
    // §28.92: a restart leaves the element with no source for a beat; calling
    // play() then rejects with a load error, which is not a refused sound.
    if (!video.src || stopped) return
    const attempt = video.play()
    if (!attempt) return
    void attempt.catch((error: { name?: string } | null) => {
      if (video.muted) return
      // §28.92: only a browser refusal of sound is a blocked start. A play()
      // that a restart or pause interrupted (AbortError) or one on an element
      // with no data is not, and treating it as blocked muted the movie and
      // brought up Tap to hear the movie after every reconnect.
      if (error?.name !== 'NotAllowedError') return
      soundBlocked = true
      status.soundBlocked = true
      video.muted = true
      void video.play().catch(() => undefined)
      publish()
    })
  }
  const unlockSound = () => {
    if (!soundBlocked) return
    soundBlocked = false
    status.soundBlocked = false
    video.muted = false
    void video.play().catch(() => undefined)
    publish()
  }
  document.addEventListener('pointerdown', unlockSound, true)
  // §28.90: choosing sound in the volume control (or any other way of
  // unmuting) settles the blocked start as well.
  video.addEventListener(
    'volumechange',
    () => {
      if (!soundBlocked || video.muted) return
      soundBlocked = false
      status.soundBlocked = false
      publish()
    },
    { signal: listeners.signal },
  )
  /** This tab's seat in the room; the host addresses its offer to exactly this. */
  const peerId = seatId()
  const signal = openSignal(
    (message) => {
      void (async () => {
        // §28.72: the movie's handshake carries no tag, so a tagged message —
        // voice (§14.1) or camera (§14.3) — is another connection's. A camera
        // offer addressed to this seat used to be answered here, on the movie's
        // own connection, which broke the picture both ways.
        if ('tag' in message && message.tag) return
        try {
          // Two viewers share one channel, so an offer for the other one is not
          // ours to answer. A second offer on a connection that already holds
          // one is a retry, not new state.
          if (message.t === 'offer' && pc && message.to === peerId && pc.signalingState === 'stable') {
            await pc.setRemoteDescription({ type: 'offer', sdp: message.sdp })
            const answer = await pc.createAnswer()
            await pc.setLocalDescription(answer)
            signal.send({ t: 'answer', from: peerId, sdp: answer.sdp ?? '' })
          } else if (message.t === 'ice' && pc && message.from === HOST_ID && pc.remoteDescription) {
            await pc.addIceCandidate(message.candidate)
          }
        } catch (error) {
          status.lastError = describe(error)
          publish()
        }
      })()
    },
    room,
  )

  const sendCtrl = (message: CtrlMessage) => {
    if (ctrl && ctrl.readyState === 'open') ctrl.send(JSON.stringify(message))
  }

  const clock = createClockSync(sendCtrl)
  /** A rate nudge in flight: when it started and the gap it had to close. */
  let nudge: { startedAt: number; drift: number } | null = null

  /**
   * PLANS §10.5: the movie is only readable through the Service Worker. A
   * request that reaches the site instead is an empty 404 (verified on the
   * deployed preview), which Chromium reports as an unsupported format — the
   * wrong diagnosis, so the element gets no source until this page is
   * controlled, and the wait is visible in the status line (§28.43).
   */
  function attachSource() {
    if (video.src || stopped) return
    if (!navigator.serviceWorker.controller) {
      status.state = 'the service worker is not controlling this page yet'
      return
    }
    video.src = mediaUrl(`spike-${Date.now()}`)
    status.state = 'reading the movie'
    const pending = held
    held = null
    if (pending?.t === 'play') applyPlay(pending.position, pending.sentAt)
    else if (pending?.t === 'seek') applySeek(pending.position, pending.sentAt)
  }

  function closeRange(range: ActiveRange, error?: string) {
    // §28.92: a range closed here is still being streamed by the host unless
    // it is told to stop. Without the cancel, every restart left up to 8 MiB
    // of abandoned bytes ahead of the new range on the one bulk channel, so
    // after many skips the fresh source starved and the restarts kept failing.
    if (error) {
      active.delete(range.id)
      sendCtrl({ t: 'rangeCancel', id: range.id })
      range.port.postMessage({ t: 'error', message: error })
      return
    }
    range.port.postMessage({ t: 'end' })
    active.delete(range.id)
  }

  /**
   * §28.93: a range is done for the worker only when every promised byte is in
   * it. `rangeEnd` travels on the control channel and the last chunks on the
   * bulk channel, so on a slow link the end can arrive first; closing the
   * worker's stream there handed the element a short 206, and Safari asked for
   * the same range again and again (duplicate range lines, stalled element).
   */
  function completeRange(range: ActiveRange) {
    if (active.get(range.id) !== range) return
    active.delete(range.id)
    range.port.postMessage({ t: 'end' })
    status.ranges += 1
    publish()
  }

  /** A fetch from the Service Worker becomes a rangeReq on the data channel. */
  function openSwRange(header: string | null, port: MessagePort) {
    // §28.46: a stopped viewer has no movie to give. The worker's question is
    // answered instead of left to time out for fifteen seconds.
    if (stopped) {
      port.postMessage({ t: 'start-error', message: 'the movie is closed' })
      return
    }
    if (active.size >= MAX_CONCURRENT_RANGES) {
      noteRangeError('too many concurrent ranges')
      status.lastError = 'too many concurrent ranges'
      port.postMessage({ t: 'start-error', message: 'too many concurrent ranges' })
      publish()
      return
    }
    const id = nextRangeId++
    status.rangesRequested += 1
    const range = { id, port, next: 0, end: 0, retries: 0 }
    active.set(id, range)

    port.onmessage = (event: MessageEvent<{ t: string }>) => {
      if (event.data.t !== 'cancel') return
      if (active.get(range.id) !== range) return
      active.delete(range.id)
      sendCtrl({ t: 'rangeCancel', id: range.id })
    }

    try {
      if (!status.size) throw new Error('no file size from the host yet')
      // §28.47: a source that is being put back is still reading its header, so
      // the ranges it opens here are the cheap ones; the seek that follows is a
      // normal window from the host's playhead.
      const window = recoverTo !== null ? RECOVERY_HEAD_WINDOW : MEDIA_WINDOW
      const { start, end } = parseRangeHeader(header, status.size, window)
      status.rangesSeen = [
        ...status.rangesSeen.slice(-4),
        `${header ?? '(none)'} → ${start}-${end}`,
      ]
      range.next = start
      range.end = end
      port.postMessage({ t: 'start', start, end, size: status.size, mime: status.mime })
      sendCtrl({ t: 'rangeReq', id, start, end })
    } catch (error) {
      trace(`viewer: range open failed ${describe(error)}`)
      noteRangeError(`open: ${describe(error)}`)
      status.lastError = describe(error)
      port.postMessage({ t: 'start-error', message: describe(error) })
      active.delete(id)
      publish()
    }
  }

  /**
   * Ask for whatever of this range has not arrived yet. A range can stop early
   * for its own reasons — a bulk buffer that never drained, or the peer
   * connection reconnecting — and the Service Worker's stream is still open, so
   * the bytes are picked up where they stopped instead of the movie dying.
   */
  function requestRemaining(range: ActiveRange) {
    if (range.next > range.end) {
      completeRange(range)
      return
    }
    sendCtrl({ t: 'rangeReq', id: range.id, start: range.next, end: range.end })
  }

  /**
   * §28.45: a media element never reads again once it has errored, and the
   * errors seen here are not verdicts on the file. The worker's stream ends
   * when a backgrounded page takes no chunks for a minute, a connection that
   * reconnects stops them for longer than any wait, and a throttled page can
   * miss the worker's opening question. So the source is dropped, the ranges
   * are closed, and a fresh source is attached at the host's position
   * (§12.3) — instead of the "rejoin" the page used to ask for, which could
   * not work from a page that had already listened to the worker once
   * (§28.46).
   */
  function recover() {
    if (stopped || recovering) return
    const reason = describe(video.error ?? new Error('the element stopped reading'))
    trace(`viewer: media error ${reason}`)
    status.lastError = reason
    // §28.53: a failure this soon after the last one is the same failure still
    // going on. Only a long continuous healthy run in between makes it a new
    // one — a run still open at the error counts up to this moment, and one the
    // element left when it ran dry keeps the length it was measured at.
    const healthyFor = healthySince !== 0 ? localNow() - healthySince : healthyRunMs
    if (healthyFor > HEALTHY_RESET_MS) recoveries = 0
    healthySince = 0
    healthyRunMs = 0
    if (!navigator.serviceWorker.controller || recoveries >= MAX_RECOVERIES) {
      // §28.75: drop the dead source; `reportBuffer` then sees no source and
      // tells the host this viewer is no longer waiting for bytes.
      video.pause()
      video.removeAttribute('src')
      video.load()
      status.state = 'the movie could not be read'
      reportBuffer()
      publish()
      return
    }
    recoveries += 1
    stuckRestarts = 0
    // The host's playhead, not this element's: a frozen tab's own clock
    // stopped long before the error was delivered, and the host is the
    // authority anyway (§12.3).
    restartSource(status.hostPosition, "the movie's channel stopped; reconnecting it")
  }

  /**
   * §28.45/§28.91: drop the source, close its ranges, and attach a fresh one
   * after a beat. `recoverTo` is where the new source goes once it has its
   * metadata; `loadedmetadata` moves it there and resumes it.
   */
  function restartSource(target: number, why: string) {
    recovering = true
    status.recovering = true
    status.state = why
    recoverTo = Math.max(0, target)
    landingCheck = false
    stuckSince = 0
    lastProgressAt = 0
    lastRestartAt = localNow()
    for (const range of [...active.values()]) closeRange(range, why)
    publish()
    video.pause()
    video.removeAttribute('src')
    video.load()
    // A beat, because a failed resource cannot be attached again in the same
    // task, and because it spaces repeated attempts out.
    recoveryTimer = window.setTimeout(() => {
      recoveryTimer = null
      recovering = false
      status.recovering = false
      attachSource()
      publish()
    }, RECOVERY_DELAY_MS)
  }

  /**
   * §28.91: on an iPhone or iPad a seek while the movie plays makes its sound
   * stutter and can stop it reading, so the source is put back at the new spot
   * instead of moving the playing element. A seek while paused stays normal.
   */
  function seekRestart(target: number, why: string) {
    if (stopped) return
    if (recovering) {
      recoverTo = Math.max(0, target)
      return
    }
    restartSource(target, why)
  }

  /** The host's playhead now, from the last sync and the time since it (host plays at rate 1). */
  function hostNow(): number {
    if (hostPlaying === false || !clock.synced()) return status.hostPosition
    return status.hostPosition + Math.max(0, (localNow() - hostPositionAt) / 1000)
  }

  /** §28.103: the lead an Apple touch restart aims with. */
  function gapLeadMs(): number {
    return Math.max(0, Math.min(LANDING_MAX_MS, landingLeadMs))
  }

  /** §28.103: count a correction and log the drift it saw in the viewer status. */
  function noteCorrection(kind: GapCorrection['kind'], drift: number) {
    const entry: GapCorrection = {
      kind,
      driftMs: Math.round(drift * 1000),
      leadMs: Math.round(gapLeadMs()),
    }
    status.corrections = [...status.corrections.slice(-7), entry]
    status.resyncs += 1
    trace(`viewer: ${kind} correction at drift ${entry.driftMs}ms, lead ${entry.leadMs}ms`)
  }

  /** §12.4: nudges stay inaudible (pitch preserved) and inside ±8%. */
  function setRate(rate: number) {
    status.rateNow = rate
    if (video.playbackRate === rate) return
    video.preservesPitch = true
    video.playbackRate = rate
  }

  /**
   * §12.4's bands as a rate: linear inside each band, so a 120 ms lag is nudged
   * at 1.02, a 900 ms lag at ~1.08, and the rate is exactly 1.0 once the drift
   * is small enough to ignore.
   */
  function targetRate(drift: number, moving: boolean): number {
    const magnitude = Math.abs(drift)
    // §28.94: once a nudge is running, it stops below a lower line than it
    // starts at, so a gap sitting on the 100 ms edge does not toggle the rate
    // on and off every heartbeat.
    if (magnitude < (moving ? DRIFT_IGNORE * 0.6 : DRIFT_IGNORE)) return 1
    const nudge =
      magnitude < DRIFT_SOFT
        ? 0.02 + ((0.03 - 0.02) * (magnitude - DRIFT_IGNORE)) / (DRIFT_SOFT - DRIFT_IGNORE)
        : 0.05 + ((0.08 - 0.05) * (Math.min(magnitude, DRIFT_HARD) - DRIFT_SOFT)) / (DRIFT_HARD - DRIFT_SOFT)
    const raw = drift > 0 ? 1 + Math.min(nudge, MAX_NUDGE) : 1 - Math.min(nudge, MAX_NUDGE)
    // §28.94: a rate write rebuilds the pitch-corrected audio renderer on a
    // phone, and the linear target changed value every time the sampled gap
    // moved a few milliseconds. Whole percent steps are still inside §12.4's
    // bands and cut the writes to a handful over a correction.
    return Math.round(raw * 100) / 100
  }

  /** A seek is the last band: rate and counters start over afterwards (§12.4). */
  function hardSeek(expected: number) {
    if (appleTouch && !video.paused && video.src) {
      // §28.91: see seekRestart.
      seekRestart(expected, 'moving to the new spot')
      setRate(1)
      nudge = null
      status.resyncs += 1
      return
    }
    video.currentTime = expected
    setRate(1)
    nudge = null
    status.resyncs += 1
  }

  /**
   * §28.53: one heartbeat's verdict on the element. Healthy means it is running
   * the host's playhead in band and actually reading: a dead source's couple of
   * seconds of buffered replay is not a healthy stretch. A run that stops being
   * healthy is measured and forgotten, so the stall in front of an error is not
   * counted as health either.
   */
  function noteHealth(healthy: boolean) {
    if (healthy) {
      if (healthySince === 0) healthySince = localNow()
      return
    }
    if (healthySince !== 0) {
      healthyRunMs = localNow() - healthySince
      healthySince = 0
    }
  }

  /**
   * Where the host's playhead is now for a position stamped in the host's clock.
   *
   * §28.81: a new connection sends `play` before the first clock round trip has
   * finished, so `offsetMs()` is still 0 then. Subtracting the host's `sentAt`
   * from an unsynced clock moved a reloaded guest by the difference between the
   * two devices' clocks — seconds, on a phone — and once such a guest was ahead
   * of the host its forward-only buffer could never reach the host's playhead
   * again. Without a synced clock the position is taken as sent; the offset
   * lands a round trip later and the §12.4 bands close the small remainder.
   */
  function hostExpected(position: number, sentAt: number, playing: boolean, rate = 1): number {
    if (!playing || !clock.synced()) return Math.max(0, position)
    const elapsed = Math.max(0, (localNow() + clock.offsetMs() - sentAt) / 1000)
    return Math.max(0, position + elapsed * rate)
  }

  /**
   * §12.3: measure against the host's clock, then correct inside the §12.4 band.
   *
   * `sentAt` is in the host's clock, so the elapsed time needs the §12.2 offset.
   * Without it the estimate is off by the clock difference — the 0.6 s §28.3
   * measured — which is larger than the whole 200 ms target.
   */
  function applySync(message: Extract<CtrlMessage, { t: 'sync' }>) {
    hostPlaying = message.playing
    status.hostPlaying = hostPlaying
    const offsetMs = clock.offsetMs()
    const expected = hostExpected(message.position, message.sentAt, message.playing, message.rate)

    status.clockOffsetMs = offsetMs
    status.clockRttMs = clock.rttMs()
    // Kept even while the element is dry: a recovery starts the new source at
    // this figure, and an errored element reports no position of its own
    // (§28.45, §28.47).
    status.hostPosition = Math.max(0, expected)
    hostPositionAt = localNow()

    // §28.91/§28.93: on an iPhone or iPad a playing element can stop moving
    // with no error — the timeline fill stays while the host goes on, and its
    // own `seeking` flag can stay set for ever. A fresh source at the host's
    // position brings it back. Limited, so a bad connection is not restarted
    // for ever.
    if (appleTouch && started && message.playing && !video.paused && !video.ended && video.readyState >= 2) {
      const now = localNow()
      const at = video.currentTime
      if (at < lastProgressAt || at > lastProgressAt + 0.05) {
        lastProgressAt = at
        stuckSince = 0
      } else if (stuckSince === 0) {
        stuckSince = now
      } else if (now - stuckSince >= STUCK_RESTART_MS && !recovering) {
        const healthyFor = healthySince !== 0 ? now - healthySince : healthyRunMs
        if (healthyFor > HEALTHY_RESET_MS) stuckRestarts = 0
        if (stuckRestarts < MAX_STUCK_RESTARTS) {
          stuckRestarts += 1
          noteCorrection('stuck', hostNow() - at)
          seekRestart(Math.max(status.hostPosition, at), 'restarting the stuck movie')
        }
      }
    } else {
      stuckSince = 0
      lastProgressAt = video.currentTime
    }

    if (video.readyState < 2) {
      noteHealth(false)
      return
    }

    const drift = expected - video.currentTime
    // §28.53: paused, seeking, or waiting on a buffer is not a healthy stretch,
    // however well the numbers happen to line up. §28.96: an Apple touch viewer
    // is never nudged, so a drift under the hard band is its normal state and
    // still counts as health — without it the stuck-restart and recovery
    // budgets would never reset on an iPhone.
    const healthBand = appleTouch ? DRIFT_HARD : DRIFT_SOFT
    noteHealth(message.playing && !video.paused && !video.seeking && Math.abs(drift) <= healthBand)
    status.position = video.currentTime
    status.driftNowMs = drift * 1000
    status.driftMaxMs = Math.max(status.driftMaxMs, Math.abs(drift) * 1000)
    status.driftSamples = [...status.driftSamples.slice(-39), Math.round(drift * 1000)]

    if (!message.playing) {
      // A paused host means "hold where you are". Seeking a paused viewer at a
      // fixed position re-seeks forever: the playhead is dragged back every
      // beat and the picture loops instead of stopping. The gap is settled by a
      // seek on resume instead (§12.4).
      setRate(1)
      nudge = null
      // §28.103: see applyPause.
      landingCheck = false
      if (!video.paused) video.pause()
      publish()
      return
    }

    if (!started) return
    if (video.paused) playSound()

    // §28.54: a moving playhead is not yet something to correct towards. While
    // the element is seeking it already has a destination, and while it is short
    // of data (`HAVE_FUTURE_DATA` is what playback needs) a correction only
    // discards the range it is waiting for. A host jump of several minutes is
    // exactly that case on a real uplink: each heartbeat that dragged the
    // playhead forward cancelled the fresh range, so the bytes never arrived and
    // the element eventually reported a network error — the panel that told a
    // guest to leave and rejoin. Correcting a starved element is never right:
    // waiting for it is.
    if (video.seeking || video.readyState < 3) {
      publish()
      return
    }

    // Until a round trip completes this number is the clock difference, not
    // drift: report it, and leave the element alone until it means something.
    if (!clock.synced()) {
      publish()
      return
    }

    // §28.103: a source that has just been put back is playing again. The drift
    // left is the lead's error: aim past it by that much next time. One step
    // lands the lead on the delay actually seen, with no stored lag figure.
    if (landingCheck && !video.paused && stuckSince === 0) {
      landingCheck = false
      landingLeadMs = Math.max(0, Math.min(LANDING_MAX_MS, Math.round(landingLeadMs + drift * 1000)))
      trace(`viewer: landing drift ${Math.round(drift * 1000)}ms, next lead ${landingLeadMs}ms`)
    }

    // §28.95/§28.96: the voice-off test on the owner's iPhone (voice fully off,
    // 43–51 s buffered, resyncs 0) still stuttered from the first second, and
    // the sync engine was holding playbackRate at 1.06–1.07 for the whole
    // session. On iOS a non-1.0 rate is a pitch-preserved time-stretch of the
    // sound, and the stutter went with it. So an Apple touch viewer keeps rate
    // 1.0, whatever its element is doing: a paused element must not fall into
    // the rate bands below either.
    //
    // §28.103: a gap over RULES A2's one second is closed by a source restart
    // with no seek on the playing element, because a seek while playing on an
    // iPhone stutters the sound and can stop it reading (§28.91). The restart
    // aims past the host by the measured landing lag, so it lands on the host
    // instead of 0.7–1.0 s behind it (§28.96). A restart still waits for the
    // gap cooldown and for a moving element: a frozen element belongs to the
    // stuck watchdog and a real catch-up to RESTART_COOLDOWN_MS. This applies
    // only to Apple touch, which is outside the v1 support matrix (RULES D11);
    // every supported seat still uses the §12.4 rate bands.
    if (appleTouch) {
      setRate(1)
      nudge = null
      const now = localNow()
      if (Math.abs(drift) > DRIFT_HARD && stuckSince === 0) {
        if (Math.abs(drift) > CATCHUP_DRIFT) {
          // §28.96: a real catch-up (asleep phone, host minutes ahead).
          if (now - lastRestartAt >= RESTART_COOLDOWN_MS) {
            noteCorrection('catch-up', drift)
            seekRestart(expected, 'catching up with the host')
          }
        } else if (now - lastRestartAt >= GAP_RESTART_COOLDOWN_MS) {
          // §28.103: RULES A2's one second. A restart, not a seek.
          noteCorrection('gap', drift)
          seekRestart(expected, 'closing the gap with the host')
        }
      }
      publish()
      return
    }

    // §12.4: a nudge that has not closed the gap in 5 s is not working, and a
    // seek finishes what the rate change cannot.
    const escalating =
      nudge !== null &&
      localNow() - nudge.startedAt > NUDGE_SETTLE_MS &&
      Math.abs(drift) > Math.abs(nudge.drift) - 0.05
    if (Math.abs(drift) > DRIFT_HARD || escalating) {
      // §28.54: a small correction has to land on data the element has, or it
      // starts the same round again; a guest that is properly behind has to be
      // taken to the host's playhead instead of waiting for a buffer that will
      // not reach it.
      if (!maySeekTo(expected)) {
        publish()
        return
      }
      hardSeek(expected)
      publish()
      return
    }

    const rate = targetRate(drift, nudge !== null)
    if (rate === 1) {
      setRate(1)
      nudge = null
    } else {
      if (!nudge) {
        nudge = { startedAt: localNow(), drift }
        status.softCorrections += 1
      }
      setRate(rate)
    }
    publish()
  }

  // The host is the playback authority (RULES A3): nothing may keep this element
  // running while the host is paused, however it started. Local, so it does not
  // wait on a heartbeat that a backgrounded host tab is not sending.
  video.addEventListener(
    'play',
    () => {
      if (hostPlaying === false) video.pause()
    },
    { signal: listeners.signal },
  )

  // And nothing may keep it stopped while the host plays. Chromium pauses media
  // in a hidden tab with no `pause()` call from this side; the host undoes its
  // own pause the same way. Left to the heartbeat, every browser pause would
  // leave the viewer up to 500 ms behind before it even noticed.
  video.addEventListener(
    'pause',
    () => {
      // §28.91: the pause a restart makes is not the guest or the browser
      // stopping the movie, so it must not start the old source again.
      if (recovering) return
      // §28.103: a paused element is not landing from a restart any more.
      landingCheck = false
      if (hostPlaying === true && !video.ended && video.src) {
        playSound()
      }
    },
    { signal: listeners.signal },
  )

  /** The heap baseline only means something from the first playback on. */
  function beginSession() {
    started = true
    status.heapStart = heapBytes()
  }

  /** PLAN §12.6: a host play starts and positions the viewer. */
  function applyPlay(position: number, sentAt: number) {
    hostPlaying = true
    status.hostPlaying = true
    const expected = hostExpected(position, sentAt, true)
    const resuming = video.paused || !started
    if (!started) {
      beginSession()
      video.currentTime = expected
    } else if (resuming && Math.abs(expected - video.currentTime) > DRIFT_IGNORE) {
      // §12.4: a gap that accumulated while paused is settled by a seek on
      // resume, never by a rate change. A `play` while already playing is not a
      // resume, and the rate band owns that gap: seeking there would turn every
      // duplicate event into a visible jump. §28.54: only when the element has
      // the bytes for it, or when the gap is a catch-up rather than a nudge — a
      // resume during a fresh range would otherwise throw that range away and
      // leave the viewer waiting again.
      if (maySeekTo(expected)) hardSeek(expected)
    }
    if (resuming) {
      setRate(1)
      nudge = null
    }
    playSound()
    publish()
  }

  /** PLAN §12.6: a host pause stops the viewer. No debounce: it is an event. */
  function applyPause() {
    hostPlaying = false
    status.hostPlaying = false
    status.pauseEvents += 1
    setRate(1)
    nudge = null
    // §28.103: a paused element is not landing from a restart any more; a stall
    // must not be read as landing lag.
    landingCheck = false
    if (!video.paused) video.pause()
    status.position = video.currentTime
    publish()
  }

  /**
   * PLAN §12.6: a seek is a decision, so it lands at once as a hard resync. It
   * does not change the transport state: a seek while the host is paused leaves
   * the viewer paused at the new spot.
   */
  function applySeek(position: number, sentAt: number) {
    const playing = hostPlaying === true
    const expected = hostExpected(position, sentAt, playing)
    if (!started) {
      status.position = position
      publish()
      return
    }
    const target = Math.max(0, expected)
    // §28.103: a host seek is a decision, not a landing; its drift is not the
    // landing lag.
    landingCheck = false
    // §28.54: a second seek to the place the element is already going is not a
    // decision, it is churn — it cancels the range the first one opened. A host
    // that jumps is followed once; only a target a whole band away counts as a
    // new one while the first is still landing.
    // §28.103: the host position is the extrapolated playhead and its time is
    // stamped here, so hostNow() does not add time from an old sync to a raw
    // target.
    if (video.seeking && Math.abs(target - video.currentTime) < DRIFT_HARD) {
      status.hostPosition = target
      hostPositionAt = localNow()
      publish()
      return
    }
    if (appleTouch && !video.paused && video.src) {
      // §28.91: a seek while playing on an iPhone stutters its sound; put the
      // source back at the new spot instead.
      seekRestart(target, 'moving to the new spot')
      setRate(1)
      nudge = null
      status.resyncs += 1
      status.position = video.currentTime
      status.hostPosition = target
      hostPositionAt = localNow()
      publish()
      return
    }
    video.currentTime = target
    setRate(1)
    nudge = null
    status.resyncs += 1
    status.position = video.currentTime
    status.hostPosition = target
    hostPositionAt = localNow()
    if (playing && video.paused) void video.play().catch(() => undefined)
    publish()
  }

  /**
   * §28.54: whether a correction may move the playhead to this point. A small
   * gap must be covered by data the element already holds, so the correction
   * cannot cancel the range that would have closed it. A guest that is really
   * behind is the opposite case and is allowed the jump even without the bytes:
   * one seek to the host's playhead is how it comes back, and the caller has
   * already established that the element is not seeking and is not starving, so
   * nothing is being thrown away to make it.
   */
  function maySeekTo(target: number): boolean {
    const gap = target - video.currentTime
    if (Math.abs(gap) > CATCHUP_DRIFT) {
      trace(`viewer: catch-up seek to ${target.toFixed(1)} (${Math.abs(gap).toFixed(1)}s behind)`)
      return true
    }
    // §28.81: a guest ahead of the host has nothing to wait for. A media element
    // buffers forward from its own playhead, so the host's position behind it
    // never enters its buffered run and `hasDataAt` would refuse the seek for
    // ever — the guest stays out of sync by the whole gap. Past the hard band
    // the caller has checked that the element is neither seeking nor starving,
    // so seeking back to the host is safe.
    if (gap < -DRIFT_HARD) {
      trace(`viewer: sync seek back to ${target.toFixed(1)} (${Math.abs(gap).toFixed(1)}s ahead)`)
      return true
    }
    return hasDataAt(target)
  }

  /**
   * §28.54: whether the element already holds data at this point. A correction
   * may only move the playhead to a place the element can read: seeking to a
   * spot it has no bytes for throws away the range it is fetching and opens
   * another, and doing that once per heartbeat is how a host's big jump turned
   * into a viewer that was told to rejoin.
   */
  function hasDataAt(target: number): boolean {
    const ranges = video.buffered
    for (let i = 0; i < ranges.length; i += 1) {
      if (target >= ranges.start(i) - 0.5 && target <= ranges.end(i) - 0.2) return true
    }
    return false
  }

  /** How much media sits between the playhead and the end of its buffered run. */
  function bufferedAhead(): number {
    const ranges = video.buffered
    const t = video.currentTime
    for (let i = 0; i < ranges.length; i += 1) {
      if (t >= ranges.start(i) - 0.5 && t <= ranges.end(i)) return Math.max(0, ranges.end(i) - t)
    }
    return 0
  }

  /**
   * PLAN §12.5: `buffering` is a dry element, not drift. It is reported whether
   * the element is running or not: the host's own pause stops this element, and
   * a stopped element that never says it is dry again would keep everyone paused.
   */
  function reportBuffer() {
    exposeMovie()
    if (!ctrl || ctrl.readyState !== 'open') return
    const ahead = bufferedAhead()
    status.ahead = ahead
    const dry = !video.ended && Boolean(video.src) && video.readyState < 3
    sendCtrl({ t: 'buffer', buffering: dry, ahead: Number(ahead.toFixed(2)) })
  }

  /** One peer connection per attempt; a restarted host gets a fresh one. */
  async function openConnection() {
    if (stopped) return
    trace('viewer: pc attempt')
    if (retryTimer !== null) {
      window.clearTimeout(retryTimer)
      retryTimer = null
    }

    const previous = pc
    pc = null
    ctrl = null
    if (previous) {
      previous.onconnectionstatechange = null
      previous.ondatachannel = null
      previous.close()
    }

    const connection = new RTCPeerConnection(await peerConfiguration())
    pc = connection
    status.state = 'waiting for the host'
    publish()

    const bindCtrl = (channel: RTCDataChannel) => {
      ctrl = channel
      channel.onopen = () => {
        trace('viewer: ctrl open')
        if (retryTimer !== null) {
          window.clearTimeout(retryTimer)
          retryTimer = null
        }
        status.state = 'connected to host'
        sendCtrl({ t: 'hello', protocol: PROTOCOL_VERSION, role: 'viewer', name })
        // Ranges in flight when the last connection went belong to this one now:
        // a new data channel carries no bytes of its own.
        for (const range of active.values()) requestRemaining(range)
        // Nothing can be measured against the host's clock until this completes.
        clock.start()
        reportBuffer()
        publish()
      }
      channel.onclose = () => {
        trace('viewer: ctrl close')
        clock.stop()
        // §21.4: a protocol-mismatch close keeps its own state and is not retried.
        if (!mismatched) {
          status.state = 'host disconnected'
          publish()
          scheduleReconnect()
        }
      }
      channel.onmessage = (event: MessageEvent<string>) => {
        // §21.4: after protocol-mismatch the pair is over; a frame already in
        // flight (the host sends `stat` right behind `hello`) must not put the
        // status back to a working state.
        if (mismatched) return
        let message: CtrlMessage
        try {
          message = JSON.parse(event.data) as CtrlMessage
        } catch {
          return
        }
        if (message.t === 'hello') {
          // §21.4: the host was built for another protocol version. End this
          // pair and say so; reconnecting would only fail the same way.
          if (message.protocol !== PROTOCOL_VERSION) {
            trace(`viewer: protocol-mismatch host=${message.protocol} viewer=${PROTOCOL_VERSION}`)
            mismatched = true
            if (retryTimer !== null) {
              window.clearTimeout(retryTimer)
              retryTimer = null
            }
            status.state = 'protocol-mismatch'
            status.lastError = 'protocol-mismatch'
            publish()
            clock.stop()
            ctrl?.close()
            pc?.close()
            return
          }
        } else if (message.t === 'probe') {
          // §13.2: the host's pre-flight brackets its random probe bytes with
          // these two frames on ctrl. The channels are separate streams, so a
          // probe frame may already have opened the window; keep that time.
          if (message.phase === 'start') {
            if (!probeWindow || performance.now() - probeWindow.startedAt > 1000) {
              probeWindow = { startedAt: performance.now(), bytes: 0 }
            }
          } else if (probeWindow) {
            const elapsedMs = Math.max(1, performance.now() - probeWindow.startedAt)
            const bytes = probeWindow.bytes
            probeWindow = null
            probeResult = {
              mbps: (bytes * 8) / (elapsedMs / 1000) / 1e6,
              bitrate: Number.isFinite(message.bitrate) ? (message.bitrate ?? 0) : 0,
            }
            trace(`viewer: probe ${bytes} bytes in ${Math.round(elapsedMs)} ms`)
            judgeProbe()
          }
        } else if (message.t === 'stat') {
          status.size = message.size
          status.mime = message.mime
          status.fileReady = message.go === true
          // §13.1/§28.44: the metadata alone is not a source. The host sends
          // it during its pre-flight so this screen can say what it is waiting
          // for, and the bytes are only fetched once `go` says the
          // measurement is done.
          if (status.fileReady) attachSource()
          else status.state = "waiting for the host's connection check"
          publish()
        } else if (message.t === 'sync') {
          applySync(message)
        } else if (message.t === 'clockRes') {
          clock.accept(message)
        } else if (message.t === 'play') {
          if (!video.src) {
            held = message
            publish()
            return
          }
          applyPlay(message.position, message.sentAt)
        } else if (message.t === 'pause') {
          applyPause()
        } else if (message.t === 'relay') {
          // §10.3/§10.4: the host's count, not a second one kept here. The
          // stop is the host's decision too, and so is its reason (§28.37): a
          // viewer cannot infer "time" from its own clock, because the twenty
          // minutes start on the host's relayed connection, not here.
          status.relay = {
            ...status.relay,
            mode: message.mode,
            bytes: message.bytes,
            limit: message.limit,
            // §28.49: the host's end time, so the guest's badge counts down to
            // the same moment rather than only saying "Relayed". A host that is
            // older than this field sends nothing, which reads as "no window".
            until: Number.isFinite(message.until) ? message.until : 0,
            // Not sticky: a code lifts the stop, and the host says so.
            spent: message.spent,
            why: message.spent ? (message.why ?? 'bytes') : null,
          }
          if (message.spent) video.pause()
          // §13.2: a probe that ended before the host's relay state was known
          // is judged again here, so §13.6's refusal can still apply.
          if (probeResult) judgeProbe()
          else publish()
        } else if (message.t === 'seek') {
          if (!video.src) {
            held = message
            return
          }
          applySeek(message.position, message.sentAt)
        } else if (message.t === 'rangeEnd') {
          const range = active.get(message.id)
          if (!range) return
          // §28.93: the end can arrive before the last chunks; the range
          // completes in the bulk handler when the final byte is delivered.
          if (range.next > range.end) completeRange(range)
        } else if (message.t === 'rangeErr') {
          const range = active.get(message.id)
          status.rangeFault = true
          status.lastError = message.reason
          noteRangeError(`#${message.id}: ${message.reason}`)
          if (range && range.retries < RANGE_RETRIES) {
            range.retries += 1
            // §28.93: the retry gets a fresh request id. Chunks from the failed
            // request already queued on the bulk channel still arrive under
            // the old id and are dropped, instead of being counted into the
            // retried range (which put duplicate bytes in the worker's stream).
            active.delete(range.id)
            range.id = nextRangeId++
            active.set(range.id, range)
            trace(`viewer: range ${range.id} retry ${range.retries} from ${range.next}`)
            requestRemaining(range)
            publish()
            return
          }
          trace(`viewer: rangeErr ${message.reason}`)
          if (range) closeRange(range, message.reason)
          publish()
        }
      }
    }

    connection.onicecandidate = (event) => {
      if (event.candidate && pc === connection) {
        signal.send({ t: 'ice', from: peerId, candidate: event.candidate.toJSON() })
      }
    }
    connection.ondatachannel = (event) => {
      if (pc !== connection) return
      const channel = event.channel
      if (channel.label === 'ctrl') {
        bindCtrl(channel)
        return
      }
      if (channel.label !== 'bulk') return
      const bulk = channel
      bulk.binaryType = 'arraybuffer'
      bulk.onmessage = (message: MessageEvent<ArrayBuffer>) => {
        const { id, payload } = unpackFrame(message.data)
        // §13.2: the host's probe is frame id 0. Count what arrives here for
        // this viewer's own download rate instead of dropping it as unknown.
        if (id === PROBE_ID) {
          if (!probeWindow) probeWindow = { startedAt: performance.now(), bytes: 0 }
          probeWindow.bytes += payload.byteLength
          return
        }
        const range = active.get(id)
        if (!range) return
        range.next += payload.byteLength
        status.bytesReceived += payload.byteLength
        // The 4-byte frame header is stripped here, so one copy is unavoidable;
        // it is then handed to the Service Worker by transfer, without another.
        const chunk = payload.slice().buffer
        range.port.postMessage({ t: 'chunk', data: chunk }, [chunk])
        // §28.93: the last byte is in the worker, so the range can close.
        if (range.next > range.end) completeRange(range)
      }
    }
    connection.onconnectionstatechange = () => {
      trace(`viewer: pc ${connection.connectionState}`)
      if (pc !== connection) return
      if (connection.connectionState === 'failed' || connection.connectionState === 'closed') scheduleReconnect()
    }

    // The host answers a join with an offer. If neither arrives, the host was
    // already serving another viewer for this seat, so ask again.
    signal.send({ t: 'join', id: peerId })
    retryTimer = window.setTimeout(() => {
      retryTimer = null
      if (pc === connection && (!ctrl || ctrl.readyState !== 'open')) void openConnection()
    }, JOIN_RETRY_MS)
  }

  function scheduleReconnect() {
    if (stopped || mismatched || retryTimer !== null) return
    retryTimer = window.setTimeout(() => {
      retryTimer = null
      void openConnection()
    }, RECONNECT_MS)
  }

  async function connect() {
    const registration = await navigator.serviceWorker.register(SW_URL, { type: 'module', scope: '/' })
    await navigator.serviceWorker.ready
    if (!navigator.serviceWorker.controller) {
      // Generous, because the first visit installs and claims while the page is
      // still starting, and a source attached before the claim goes to the site.
      await new Promise<void>((resolve) => {
        // Removed on either outcome, so a viewer that never needed a claim
        // does not leave a listener behind for a later viewer (§28.46).
        let timer = 0
        const finish = () => {
          window.clearTimeout(timer)
          navigator.serviceWorker.removeEventListener('controllerchange', finish)
          resolve()
        }
        timer = window.setTimeout(finish, 10_000)
        navigator.serviceWorker.addEventListener('controllerchange', finish)
      })
    }
    status.state = navigator.serviceWorker.controller
      ? `service worker ready (${registration.scope})`
      : 'service worker registered but not controlling; reload this tab'
    publish()

    // A claim that lands after the wait still has to be used: the movie may
    // already have arrived from the host while there was no source to put it in.
    navigator.serviceWorker.addEventListener(
      'controllerchange',
      () => {
        if (!navigator.serviceWorker.controller) return
        status.state = `service worker ready (${registration.scope})`
        if (status.fileReady) attachSource()
        publish()
      },
      { signal: listeners.signal },
    )

    navigator.serviceWorker.addEventListener(
      'message',
      (event: MessageEvent<{ type?: string; range?: string | null }>) => {
        if (event.data?.type !== 'sw:open') return
        const port = event.ports[0]
        if (!port) return
        openSwRange(event.data.range ?? null, port)
      },
      { signal: listeners.signal },
    )

    // §28.45: an error here is not a verdict on the file. The element is put
    // back together at the host's position instead of asking for a rejoin.
    video.addEventListener(
      'error',
      () => {
        if (!video.src) return
        recover()
      },
      { signal: listeners.signal },
    )
    // A re-attached element starts at zero; the host's position is the only
    // one that matters, so it goes there as soon as it has its metadata — then
    // the ranges it opens are full windows again (§28.47).
    video.addEventListener(
      'loadedmetadata',
      () => {
        if (recoverTo === null) return
        const position = recoverTo
        recoverTo = null
        // §28.53: the new source has its metadata, so the failure that cost the
        // old one is history — including for a viewer whose host is paused and
        // will never send the `play` that used to clear it.
        status.lastError = null
        // §28.91: while the host plays, go to where the host is now, not where
        // it was when the restart began, so the restart does not need a second
        // seek to catch up. §28.103: on Apple touch only, aim past it by the
        // landing lead, because the fresh source starts reading a beat later;
        // a target without the lead lands behind the host.
        let at = hostPlaying === false ? position : Math.max(position, status.hostPosition)
        if (appleTouch && hostPlaying !== false) {
          at = Math.max(position, hostNow()) + gapLeadMs() / 1000
          landingCheck = true
        }
        if (Number.isFinite(video.duration)) at = Math.min(at, Math.max(0, video.duration - 0.05))
        video.currentTime = Math.max(0, at)
        if (hostPlaying !== false) playSound()
      },
      { signal: listeners.signal },
    )

    // A stall and a resume are exactly the moments the host needs to know about,
    // so they are reported at once as well as on the heartbeat.
    video.addEventListener('waiting', reportBuffer, { signal: listeners.signal })
    video.addEventListener('playing', reportBuffer, { signal: listeners.signal })
    video.addEventListener('pause', reportBuffer, { signal: listeners.signal })
    bufferTimer = window.setInterval(reportBuffer, BUFFER_REPORT_MS)

    await openConnection()
  }

  void connect().catch((error) => {
    status.state = 'failed'
    status.lastError = describe(error)
    publish()
  })

  return {
    reportCameraBytes(bytes: number) {
      sendCtrl({ t: 'camBytes', bytes })
    },
    async startPlayback(_at = 0) {
      // Manual fallback if the browser refuses the host's play event. Marking the
      // viewer started lets the heartbeat pull it to the host's position. The
      // position is the host's to choose, so `_at` is ignored here.
      if (!started) beginSession()
      playSound()
      publish()
    },
    pausePlayback() {
      video.pause()
      publish()
    },
    stop() {
      stopped = true
      if (retryTimer !== null) window.clearTimeout(retryTimer)
      if (bufferTimer !== null) window.clearInterval(bufferTimer)
      if (recoveryTimer !== null) window.clearTimeout(recoveryTimer)
      retryTimer = null
      bufferTimer = null
      recoveryTimer = null
      // §28.46: left behind, a stopped viewer answers the worker's opening
      // question for the next viewer in the same page and sends its range
      // nowhere, so the new element is handed metadata and then no bytes:
      // the failure that looked like "the same error again" after leaving
      // and rejoining without a reload. One controller owns every listener
      // this viewer added, so they all go at once.
      listeners.abort()
      document.removeEventListener('pointerdown', unlockSound, true)
      // §28.45/§28.46: the worker's streams for this element are closed too,
      // rather than left to time out, so a rejoin starts with no old range.
      for (const range of [...active.values()]) closeRange(range)
      held = null
      recovering = false
      recoverTo = null
      landingCheck = false
      clock.stop()
      signal.close()
      ctrl?.close()
      pc?.close()
      video.pause()
      video.removeAttribute('src')
      video.load()
      status.state = 'stopped'
      publish()
    },
  }
}
