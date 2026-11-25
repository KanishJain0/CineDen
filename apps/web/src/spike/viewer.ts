import { ICE_SERVERS, MAX_CONCURRENT_RANGES, MEDIA_WINDOW, PROTOCOL_VERSION, mediaUrl, type CtrlMessage } from '@cineden/protocol'
import { unpackFrame } from './framing'
import { describe } from './loopback'
import { heapBytes } from './meter'
import { openSignal } from './signal'

export type ViewerStatus = {
  state: string
  size: number
  mime: string
  ranges: number
  bytesReceived: number
  driftMaxMs: number
  resyncs: number
  position: number
  driftNowMs: number
  pauseEvents: number
  heapStart: number | null
  heapNow: number | null
  lastError: string | null
}

type ActiveRange = {
  id: number
  port: MessagePort
}

export type Viewer = { stop(): void; startPlayback(): Promise<void>; pausePlayback(): void }

/** Same URL in dev and in the build: dev serves it through the vite.config plugin. */
const SW_URL = '/sw.js'

/**
 * Browsers ask for more than they need (`bytes=0-` means "all of it"). Every
 * answer is clamped to MEDIA_WINDOW so one response can never buffer the file.
 */
function parseRangeHeader(header: string | null, size: number): { start: number; end: number } {
  const windowed = (start: number, requestedEnd: number) => ({
    start,
    end: Math.min(requestedEnd, size - 1, start + MEDIA_WINDOW - 1),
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

export function createViewer(video: HTMLVideoElement, onStatus: (status: ViewerStatus) => void): Viewer {
  const status: ViewerStatus = {
    state: 'starting',
    size: 0,
    mime: '',
    ranges: 0,
    bytesReceived: 0,
    driftMaxMs: 0,
    resyncs: 0,
    position: 0,
    driftNowMs: 0,
    pauseEvents: 0,
    // Captured when playback starts: a reused renderer can report a gigabyte of
    // leftover heap at mount, which says nothing about this session.
    heapStart: null,
    heapNow: heapBytes(),
    lastError: null,
  }
  const publish = () => {
    status.heapNow = heapBytes()
    onStatus({ ...status })
  }

  let pc: RTCPeerConnection | null = null
  let ctrl: RTCDataChannel | null = null
  let nextRangeId = 1
  let started = false
  /** The host's last reported transport state; `null` until it says anything. */
  let hostPlaying: boolean | null = null
  const active = new Map<number, ActiveRange>()
  const signal = openSignal('viewer', (message) => {
    void (async () => {
      try {
        if (message.t === 'offer' && pc) {
          await pc.setRemoteDescription({ type: 'offer', sdp: message.sdp })
          const answer = await pc.createAnswer()
          await pc.setLocalDescription(answer)
          signal.send({ t: 'answer', sdp: answer.sdp ?? '' })
        } else if (message.t === 'ice' && pc) {
          await pc.addIceCandidate(message.candidate)
        }
      } catch (error) {
        status.lastError = describe(error)
        publish()
      }
    })()
  })

  const sendCtrl = (message: CtrlMessage) => {
    if (ctrl && ctrl.readyState === 'open') ctrl.send(JSON.stringify(message))
  }

  function closeRange(range: ActiveRange, error?: string) {
    if (error) range.port.postMessage({ t: 'error', message: error })
    else range.port.postMessage({ t: 'end' })
    active.delete(range.id)
  }

  /** A fetch from the Service Worker becomes a rangeReq on the data channel. */
  function openSwRange(header: string | null, port: MessagePort) {
    if (active.size >= MAX_CONCURRENT_RANGES) {
      port.postMessage({ t: 'start-error', message: 'too many concurrent ranges' })
      return
    }
    const id = nextRangeId++
    active.set(id, { id, port })

    port.onmessage = (event: MessageEvent<{ t: string }>) => {
      if (event.data.t !== 'cancel') return
      active.delete(id)
      sendCtrl({ t: 'rangeCancel', id })
    }

    try {
      if (!status.size) throw new Error('no file size from the host yet')
      const { start, end } = parseRangeHeader(header, status.size)
      port.postMessage({ t: 'start', start, end, size: status.size, mime: status.mime })
      sendCtrl({ t: 'rangeReq', id, start, end })
    } catch (error) {
      status.lastError = describe(error)
      port.postMessage({ t: 'start-error', message: describe(error) })
      active.delete(id)
      publish()
    }
  }

  /** Heartbeat only (§12.3): it measures, and reconciles transport the events missed. */
  function applySync(message: Extract<CtrlMessage, { t: 'sync' }>) {
    hostPlaying = message.playing
    if (video.readyState < 2) return
    const elapsed = message.playing ? (Date.now() - message.sentAt) / 1000 : 0
    const expected = message.position + elapsed
    const drift = expected - video.currentTime
    status.position = video.currentTime
    status.driftNowMs = drift * 1000
    status.driftMaxMs = Math.max(status.driftMaxMs, Math.abs(drift) * 1000)

    if (!message.playing) {
      // A paused host means "hold where you are". Seeking a paused viewer at a
      // fixed position re-seeks forever: the playhead is dragged back every
      // beat and the picture loops instead of stopping.
      if (!video.paused) video.pause()
      publish()
      return
    }

    if (!started) return
    if (video.paused) void video.play().catch(() => undefined)
    else if (Math.abs(drift) > 1) {
      // Not the §12 sync engine: the smallest measure that keeps a spike honest.
      video.currentTime = expected
      status.resyncs += 1
    }
    publish()
  }

  // The host is the playback authority (RULES A3): nothing may keep this element
  // running while the host is paused, however it started. Local, so it does not
  // wait on a heartbeat that a backgrounded host tab is not sending.
  video.addEventListener('play', () => {
    if (hostPlaying === false) video.pause()
  })

  /** The heap baseline only means something from the first playback on. */
  function beginSession() {
    started = true
    status.heapStart = heapBytes()
  }

  /** PLAN §12.6: a host play starts and positions the viewer. */
  function applyPlay(position: number, sentAt: number) {
    hostPlaying = true
    const expected = position + (Date.now() - sentAt) / 1000
    if (!started) {
      beginSession()
      video.currentTime = expected
    } else if (Math.abs(expected - video.currentTime) > 1) {
      video.currentTime = expected
      status.resyncs += 1
    }
    void video.play().catch(() => undefined)
    publish()
  }

  /** PLAN §12.6: a host pause stops the viewer. No debounce: it is an event. */
  function applyPause() {
    hostPlaying = false
    status.pauseEvents += 1
    if (!video.paused) video.pause()
    status.position = video.currentTime
    publish()
  }

  async function connect() {
    const registration = await navigator.serviceWorker.register(SW_URL, { type: 'module', scope: '/' })
    await navigator.serviceWorker.ready
    if (!navigator.serviceWorker.controller) {
      await new Promise<void>((resolve) => {
        const timer = window.setTimeout(resolve, 3000)
        navigator.serviceWorker.addEventListener(
          'controllerchange',
          () => {
            window.clearTimeout(timer)
            resolve()
          },
          { once: true },
        )
      })
    }
    status.state = navigator.serviceWorker.controller
      ? `service worker ready (${registration.scope})`
      : 'service worker registered but not controlling; reload this tab'
    publish()

    navigator.serviceWorker.addEventListener('message', (event: MessageEvent<{ type?: string }>) => {
      if (event.data?.type !== 'sw:open') return
      const port = event.ports[0]
      if (!port) return
      openSwRange((event.data as { range?: string | null }).range ?? null, port)
    })

    pc = new RTCPeerConnection({ iceServers: ICE_SERVERS })
    // The host creates both channels; a viewer that created its own 'ctrl' would
    // talk on a different channel id and never hear the host.
    const bindCtrl = (channel: RTCDataChannel) => {
      ctrl = channel
      channel.onopen = () => {
      status.state = 'connected to host'
      sendCtrl({ t: 'hello', protocol: PROTOCOL_VERSION, role: 'viewer' })
      publish()
    }
    channel.onclose = () => {
      status.state = 'host disconnected'
      publish()
    }
    channel.onmessage = (event: MessageEvent<string>) => {
      let message: CtrlMessage
      try {
        message = JSON.parse(event.data) as CtrlMessage
      } catch {
        return
      }
      if (message.t === 'stat') {
        status.size = message.size
        status.mime = message.mime
        if (!video.src) video.src = mediaUrl(`spike-${Date.now()}`)
        publish()
      } else if (message.t === 'sync') {
        applySync(message)
      } else if (message.t === 'play') {
        applyPlay(message.position, message.sentAt)
      } else if (message.t === 'pause') {
        applyPause()
      } else if (message.t === 'rangeEnd') {
        const range = active.get(message.id)
        if (!range) return
        closeRange(range)
        status.ranges += 1
        publish()
      } else if (message.t === 'rangeErr') {
        const range = active.get(message.id)
        if (range) closeRange(range, message.reason)
        status.lastError = message.reason
        publish()
      }
    }
    }
    pc.onicecandidate = (event) => {
      if (event.candidate) signal.send({ t: 'ice', from: 'viewer', candidate: event.candidate.toJSON() })
    }
    pc.ondatachannel = (event) => {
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
        const range = active.get(id)
        if (!range) return
        status.bytesReceived += payload.byteLength
        // The 4-byte frame header is stripped here, so one copy is unavoidable;
        // it is then handed to the Service Worker by transfer, without another.
        const chunk = payload.slice().buffer
        range.port.postMessage({ t: 'chunk', data: chunk }, [chunk])
      }
    }

    video.muted = true
    signal.send({ t: 'join', role: 'viewer' })
  }

  void connect().catch((error) => {
    status.state = 'failed'
    status.lastError = describe(error)
    publish()
  })

  return {
    async startPlayback() {
      // Manual fallback if the browser refuses the host's play event. Marking the
      // viewer started lets the heartbeat pull it to the host's position.
      video.muted = true
      if (!started) beginSession()
      await video.play()
      publish()
    },
    pausePlayback() {
      video.pause()
      publish()
    },
    stop() {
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
