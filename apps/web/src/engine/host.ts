/**
 * M0 host (PLAN §10.1, §15.3): one `RTCPeerConnection` per viewer, each with its
 * own `ctrl` and `bulk` channels. The movie element is shared — every viewer is
 * fed the same ranges from the companion app — but nothing else is: a slow or
 * stopping viewer cannot consume another viewer's channel, and one reconnect
 * never tears down the other.
 */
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
import { HOST_ID, openSignal } from './signal'

export type HostStatus = {
  state: string
  rangesServed: number
  bytesSent: number
  viewers: number
  lastError: string | null
  /** The companion answered /stat and the element has a source: playback can start. */
  ready: boolean
}

export type Host = {
  stop(): void
  startPlayback(): Promise<void>
  pausePlayback(): void
}

type Peer = {
  id: string
  pc: RTCPeerConnection
  ctrl: RTCDataChannel
  bulk: RTCDataChannel
  /** Ranges this viewer cancelled; the host stops sending them at the next chunk. */
  cancelled: Set<number>
  /** Set when the viewer is gone, so an in-flight fetch stops reading the disk. */
  closed: boolean
}

/** PLAN §15.3: three people in the room, so two viewer connections. */
const VIEWER_CAPACITY = 2

export function createHost(
  pair: Pair,
  video: HTMLVideoElement,
  onStatus: (status: HostStatus) => void,
  room: string | null = null,
): Host {
  const base = companionBase(pair)
  const status: HostStatus = {
    state: 'waiting for a viewer tab',
    rangesServed: 0,
    bytesSent: 0,
    viewers: 0,
    lastError: null,
    ready: false,
  }
  const publish = () => onStatus({ ...status })

  const peers = new Map<string, Peer>()
  let stat: CompanionStat | null = null
  let stopping = false
  /** Set when the host itself asked to pause, so a hidden-tab pause stays distinguishable. */
  let intentionalPause = false
  /** True between the browser pausing a hidden host and the host undoing it. */
  let undoingBrowserPause = false
  let syncTimer: number | null = null

  const sendCtrl = (peer: Peer, message: CtrlMessage) => {
    if (peer.ctrl.readyState === 'open') peer.ctrl.send(JSON.stringify(message))
  }

  const broadcast = (message: CtrlMessage) => {
    for (const peer of peers.values()) sendCtrl(peer, message)
  }

  const signal = openSignal((message) => {
    void (async () => {
      try {
        if (message.t === 'join') {
          // A viewer that reloads arrives with a new id; one already connected
          // keeps its connection instead of being offered a second.
          if (peers.has(message.id) || peers.size >= VIEWER_CAPACITY) return
          await openPeer(message.id)
        } else if (message.t === 'answer') {
          const peer = peers.get(message.from)
          if (peer) await peer.pc.setRemoteDescription({ type: 'answer', sdp: message.sdp })
        } else if (message.t === 'ice') {
          const peer = peers.get(message.from)
          if (peer) await peer.pc.addIceCandidate(message.candidate)
        }
      } catch (error) {
        status.lastError = describe(error)
        publish()
      }
    })()
  }, room)

  async function sendBulk(peer: Peer, id: number, payload: Uint8Array) {
    if (peer.closed) throw new Error('viewer disconnected')
    if (peer.bulk.readyState !== 'open') throw new Error('bulk channel is not open')
    if (peer.bulk.bufferedAmount > BULK_HIGH_WATER) {
      await new Promise<void>((resolve, reject) => {
        const timer = window.setTimeout(() => reject(new Error('bulk channel did not drain in 15s')), 15_000)
        peer.bulk.addEventListener(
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
    peer.bulk.send(packFrame(id, payload))
    status.bytesSent += payload.byteLength
  }

  /**
   * PLAN §10.5: the host is the only side that talks to the companion app. Each
   * viewer's range is fetched and streamed on that viewer's own channel.
   */
  async function serveRange(peer: Peer, id: number, start: number, end: number) {
    try {
      const res = await fetch(`${base}/file`, { headers: { Range: `bytes=${start}-${end}` }, cache: 'no-store' })
      if (res.status !== 206 || !res.body) throw new Error(`companion answered HTTP ${res.status}`)
      const reader = res.body.getReader()
      for (;;) {
        if (peer.closed || peer.cancelled.delete(id)) {
          await reader.cancel().catch(() => undefined)
          return
        }
        const { done, value } = await reader.read()
        if (done) break
        for (let offset = 0; offset < value.byteLength; offset += CHUNK_SIZE) {
          if (peer.closed || peer.cancelled.delete(id)) {
            await reader.cancel().catch(() => undefined)
            return
          }
          await sendBulk(peer, id, value.subarray(offset, Math.min(offset + CHUNK_SIZE, value.byteLength)))
        }
      }
      status.rangesServed += 1
      publish()
      sendCtrl(peer, { t: 'rangeEnd', id, ok: true })
    } catch (error) {
      peer.cancelled.delete(id)
      status.lastError = describe(error)
      publish()
      sendCtrl(peer, { t: 'rangeErr', id, reason: describe(error) })
    }
  }

  /** PLAN §12.6: play and pause travel as events from the element, not as poll samples. */
  const emitTransport = (state: 'play' | 'pause') => {
    broadcast({ t: state, position: video.currentTime, sentAt: localNow() })
  }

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
    // and say nothing, or every background tab would pause every viewer.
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

  async function openPeer(id: string) {
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS })
    const ctrl = pc.createDataChannel('ctrl', { ordered: true })
    const bulk = pc.createDataChannel('bulk', { ordered: true })
    bulk.bufferedAmountLowThreshold = BULK_LOW_WATER
    bulk.binaryType = 'arraybuffer'

    const peer: Peer = { id, pc, ctrl, bulk, cancelled: new Set(), closed: false }
    peers.set(id, peer)

    ctrl.onopen = () => {
      status.viewers = peers.size
      status.state = peers.size === 1 ? '1 viewer connected' : `${peers.size} viewers connected`
      publish()
      sendCtrl(peer, { t: 'hello', protocol: PROTOCOL_VERSION, role: 'host' })
      if (stat) sendCtrl(peer, { t: 'stat', size: stat.size, mime: stat.mime })
      // A late viewer needs the transport state before the next heartbeat.
      sendCtrl(peer, { t: video.paused ? 'pause' : 'play', position: video.currentTime, sentAt: localNow() })
      startSync()
    }
    ctrl.onclose = () => dropPeer(id)
    ctrl.onmessage = (event: MessageEvent<string>) => {
      let message: CtrlMessage
      try {
        message = JSON.parse(event.data) as CtrlMessage
      } catch {
        return
      }
      if (message.t === 'rangeReq') void serveRange(peer, message.id, message.start, message.end)
      else if (message.t === 'rangeCancel') peer.cancelled.add(message.id)
      // §12.2 step 2: answer at once, so the round trip measures the path and
      // not the host's event loop.
      else if (message.t === 'clockReq') sendCtrl(peer, { t: 'clockRes', t1: message.t1, t2: localNow() })
    }

    pc.onicecandidate = (event) => {
      if (event.candidate) signal.send({ t: 'ice', from: HOST_ID, candidate: event.candidate.toJSON() })
    }
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') dropPeer(id)
    }

    const offer = await pc.createOffer()
    await pc.setLocalDescription(offer)
    signal.send({ t: 'offer', to: id, sdp: offer.sdp ?? '' })
  }

  function dropPeer(id: string) {
    const peer = peers.get(id)
    if (!peer) return
    // Out of the map first: closing the channels fires `onclose`, which calls
    // back in here, and it must find nothing left to close.
    peers.delete(id)
    peer.closed = true
    peer.cancelled.clear()
    try {
      peer.ctrl.close()
      peer.bulk.close()
      peer.pc.close()
    } catch {
      // Closing an already-closed channel throws; the peer is gone either way.
    }
    status.viewers = peers.size
    status.state = peers.size === 0 ? 'waiting for a viewer tab' : `${peers.size} viewer${peers.size === 1 ? '' : 's'} connected`
    if (peers.size === 0) stopSync()
    publish()
  }

  function startSync() {
    if (syncTimer !== null) return
    syncTimer = window.setInterval(() => {
      if (video.readyState < 2) return
      for (const peer of peers.values()) {
        sendCtrl(peer, {
          t: 'sync',
          position: video.currentTime,
          playing: !video.paused,
          rate: video.playbackRate,
          sentAt: localNow(),
        })
      }
    }, 500)
  }

  function stopSync() {
    if (syncTimer !== null) {
      window.clearInterval(syncTimer)
      syncTimer = null
    }
  }

  function teardown() {
    stopSync()
    for (const id of [...peers.keys()]) dropPeer(id)
  }

  void (async () => {
    try {
      const res = await fetch(`${base}/stat`, { cache: 'no-store' })
      if (!res.ok) throw new Error(`companion /stat answered HTTP ${res.status}`)
      stat = (await res.json()) as CompanionStat
      video.src = `${base}/file`
      // The host is the playback authority (RULES A3), but the room has not
      // started yet: the lobby owns that decision, so nothing plays here.
      status.ready = true
      status.state = 'file ready; waiting for a viewer tab'
      publish()
    } catch (error) {
      status.lastError = describe(error)
      status.state = 'companion app not reachable'
      publish()
    }
  })()

  return {
    async startPlayback() {
      // Muting is the player's business, not the engine's: the host hears the
      // movie, and the viewer starts muted only because autoplay requires it.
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
      teardown()
      signal.close()
      video.pause()
      video.removeAttribute('src')
      video.load()
      status.state = 'stopped'
      status.viewers = 0
      publish()
    },
  }
}
