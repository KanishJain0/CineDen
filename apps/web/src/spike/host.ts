import {
  BULK_HIGH_WATER,
  BULK_LOW_WATER,
  CHUNK_SIZE,
  ICE_SERVERS,
  PROTOCOL_VERSION,
  type CompanionStat,
  type CtrlMessage,
} from '@cineden/protocol'
import { companionBase, type Pair } from './pair'
import { localNow } from './clock'
import { packFrame } from './framing'
import { describe } from './loopback'
import { openSignal } from './signal'

export type HostStatus = {
  state: string
  rangesServed: number
  bytesSent: number
  lastError: string | null
}

export type Host = {
  stop(): void
  startPlayback(): Promise<void>
  pausePlayback(): void
}

export function createHost(pair: Pair, video: HTMLVideoElement, onStatus: (status: HostStatus) => void): Host {
  const base = companionBase(pair)
  const status: HostStatus = { state: 'waiting for a viewer tab', rangesServed: 0, bytesSent: 0, lastError: null }
  const publish = () => onStatus({ ...status })

  let stat: CompanionStat | null = null
  let stopping = false
  /** Set when the host itself asked to pause, so a hidden-tab pause stays distinguishable. */
  let intentionalPause = false
  let pc: RTCPeerConnection | null = null
  let ctrl: RTCDataChannel | null = null
  let bulk: RTCDataChannel | null = null
  let syncTimer: number | null = null
  const cancelled = new Set<number>()

  const sendCtrl = (message: CtrlMessage) => {
    if (ctrl && ctrl.readyState === 'open') ctrl.send(JSON.stringify(message))
  }

  const signal = openSignal('host', (message) => {
    void (async () => {
      try {
        // A second tab announcing itself must not tear down a live connection:
        // one host serves one viewer in M0 (a reconnect arrives after onclose).
        if (message.t === 'join') {
          if (!ctrl || ctrl.readyState !== 'open') await openPeer()
        }
        else if (message.t === 'answer' && pc) await pc.setRemoteDescription({ type: 'answer', sdp: message.sdp })
        else if (message.t === 'ice' && pc) await pc.addIceCandidate(message.candidate)
      } catch (error) {
        status.lastError = describe(error)
        publish()
      }
    })()
  })

  async function sendBulk(id: number, payload: Uint8Array) {
    if (!bulk || bulk.readyState !== 'open') throw new Error('bulk channel is not open')
    if (bulk.bufferedAmount > BULK_HIGH_WATER) {
      await new Promise<void>((resolve, reject) => {
        const timer = window.setTimeout(() => reject(new Error('bulk channel did not drain in 15s')), 15_000)
        bulk!.addEventListener(
          'bufferedamountlow',
          () => {
            window.clearTimeout(timer)
            resolve()
          },
          { once: true },
        )
      })
    }
    // packFrame copies into its own buffer, so the payload is not copied here.
    bulk.send(packFrame(id, payload))
    status.bytesSent += payload.byteLength
  }

  /** The host is the only side that talks to the companion app (PLAN §10.5). */
  async function serveRange(id: number, start: number, end: number) {
    try {
      const res = await fetch(`${base}/file`, { headers: { Range: `bytes=${start}-${end}` }, cache: 'no-store' })
      if (res.status !== 206 || !res.body) throw new Error(`companion answered HTTP ${res.status}`)
      const reader = res.body.getReader()
      for (;;) {
        if (cancelled.delete(id)) {
          await reader.cancel().catch(() => undefined)
          return
        }
        const { done, value } = await reader.read()
        if (done) break
        for (let offset = 0; offset < value.byteLength; offset += CHUNK_SIZE) {
          if (cancelled.has(id)) {
            await reader.cancel().catch(() => undefined)
            return
          }
          await sendBulk(id, value.subarray(offset, Math.min(offset + CHUNK_SIZE, value.byteLength)))
        }
      }
      status.rangesServed += 1
      publish()
      sendCtrl({ t: 'rangeEnd', id, ok: true })
    } catch (error) {
      status.lastError = describe(error)
      publish()
      sendCtrl({ t: 'rangeErr', id, reason: describe(error) })
    }
  }

  /** PLAN §12.6: play and pause travel as events from the element, not as poll samples. */
  const emitTransport = (state: 'play' | 'pause') => {
    sendCtrl({ t: state, position: video.currentTime, sentAt: localNow() })
  }

  /** True between the browser pausing a hidden host and the host undoing it. */
  let undoingBrowserPause = false

  video.addEventListener('play', () => {
    // A hidden tab is resumed by the browser when the host undoes a pause it
    // never took. That is not a transport decision, and broadcasting it would
    // make every viewer apply a `play` that carries no new position.
    if (undoingBrowserPause) {
      undoingBrowserPause = false
      return
    }
    emitTransport('play')
  })
  video.addEventListener('pause', () => {
    if (stopping || video.ended || !video.src) return
    // A pause while the tab is hidden is the browser's, not the host's: undo it
    // and say nothing, or every background tab would pause the viewer.
    if (intentionalPause || !document.hidden) {
      intentionalPause = false
      emitTransport('pause')
      return
    }
    undoingBrowserPause = true
    void video.play().catch(() => {
      undoingBrowserPause = false
      emitTransport('pause')
    })
  })

  async function openPeer() {
    teardownPeer()
    pc = new RTCPeerConnection({ iceServers: ICE_SERVERS })
    ctrl = pc.createDataChannel('ctrl', { ordered: true })
    bulk = pc.createDataChannel('bulk', { ordered: true })
    bulk.bufferedAmountLowThreshold = BULK_LOW_WATER
    bulk.binaryType = 'arraybuffer'

    ctrl.onopen = () => {
      status.state = 'viewer connected'
      publish()
      sendCtrl({ t: 'hello', protocol: PROTOCOL_VERSION, role: 'host' })
      if (stat) sendCtrl({ t: 'stat', size: stat.size, mime: stat.mime })
      // A late viewer needs the transport state before the next heartbeat.
      emitTransport(video.paused ? 'pause' : 'play')
      startSync()
    }
    ctrl.onclose = () => {
      status.state = 'viewer disconnected'
      stopSync()
      publish()
    }
    ctrl.onmessage = (event: MessageEvent<string>) => {
      let message: CtrlMessage
      try {
        message = JSON.parse(event.data) as CtrlMessage
      } catch {
        return
      }
      if (message.t === 'rangeReq') void serveRange(message.id, message.start, message.end)
      else if (message.t === 'rangeCancel') cancelled.add(message.id)
      // §12.2 step 2: answer at once, so the round trip measures the path and
      // not the host's event loop.
      else if (message.t === 'clockReq') sendCtrl({ t: 'clockRes', t1: message.t1, t2: localNow() })
    }

    pc.onicecandidate = (event) => {
      if (event.candidate) signal.send({ t: 'ice', from: 'host', candidate: event.candidate.toJSON() })
    }

    const offer = await pc.createOffer()
    await pc.setLocalDescription(offer)
    signal.send({ t: 'offer', sdp: offer.sdp ?? '' })
  }

  function startSync() {
    stopSync()
    syncTimer = window.setInterval(() => {
      if (!ctrl || ctrl.readyState !== 'open') return
      if (video.readyState < 2) return
      sendCtrl({
        t: 'sync',
        position: video.currentTime,
        playing: !video.paused,
        rate: video.playbackRate,
        sentAt: localNow(),
      })
    }, 500)
  }

  function stopSync() {
    if (syncTimer !== null) {
      window.clearInterval(syncTimer)
      syncTimer = null
    }
  }

  function teardownPeer() {
    stopSync()
    ctrl?.close()
    bulk?.close()
    pc?.close()
    ctrl = null
    bulk = null
    pc = null
    cancelled.clear()
  }

  void (async () => {
    try {
      const res = await fetch(`${base}/stat`, { cache: 'no-store' })
      if (!res.ok) throw new Error(`companion /stat answered HTTP ${res.status}`)
      stat = (await res.json()) as CompanionStat
      video.src = `${base}/file`
      video.muted = true
      // The host is the playback authority (RULES A3): it plays, and viewers follow.
      void video.play().catch(() => undefined)
      status.state = 'paired; waiting for a viewer tab'
      publish()
    } catch (error) {
      status.lastError = describe(error)
      status.state = 'companion app not reachable'
      publish()
    }
  })()

  return {
    async startPlayback() {
      video.muted = true
      await video.play()
    },
    pausePlayback() {
      // Already stopped: `video.pause()` would fire nothing, leaving the flag
      // set for the next browser pause to be mistaken for a host pause.
      if (video.paused) {
        emitTransport('pause')
        return
      }
      intentionalPause = true
      video.pause()
    },
    stop() {
      stopping = true
      teardownPeer()
      signal.close()
      video.pause()
      video.removeAttribute('src')
      video.load()
      status.state = 'stopped'
      publish()
    },
  }
}
