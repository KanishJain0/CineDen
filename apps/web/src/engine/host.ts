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
  PROBE_ID,
  PROTOCOL_VERSION,
  VIEWER_CAPACITY,
  type CompanionStat,
  type CtrlMessage,
} from '@cineden/protocol'
import { peerConfiguration } from './ice'
import { EMPTY_RELAY, createRelayBudget, type RelayState } from './relay'
import { judge, movieBitrate, type Preflight } from './preflight'
import { companionBase, type Pair } from './pair'
import { localNow } from './clock'
import { packFrame } from './framing'
import { describe } from './loopback'
import { HOST_ID, openSignal } from './signal'
import { trace } from '@/lib/trace'

export type HostStatus = {
  state: string
  rangesServed: number
  bytesSent: number
  /** Who the movie is paused for (§12.5), or null when nobody is waiting. */
  waitingFor: string | null
  lastError: string | null
  /** The companion answered /stat and the element has a source: playback can start. */
  ready: boolean
  /** §10.3/§10.4: whether the session is relayed, and how much of its 6 GB is gone. */
  relay: RelayState
}

export type Host = {
  /** §28.66: relayed camera bytes a viewer measured on its own connection. */
  addRelayBytes(bytes: number): void
  stop(): void
  /** `at` resumes a room that was already running, for a host that reloaded. */
  startPlayback(at?: number): Promise<void>
  pausePlayback(): void
  /** §13: measure what this connection gives before anything plays. */
  preflight(): Promise<Preflight>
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
  /** From the viewer's `hello`, for "waiting for Sam" (§12.5). */
  name: string
  /** Last buffer report: whether it was dry, how much it had ahead, and when. */
  buffering: boolean
  ahead: number
  bufferAt: number
  /** §28.94: when the current dry streak began, 0 while the viewer is not dry. */
  drySince: number
}

/** §28.94: the host resumes once every viewer has this much buffered again. */
const BUFFER_RESUME_AHEAD = 1
/**
 * §28.94: how long a viewer must stay dry before the host stops for it. A
 * single report below `HAVE_FUTURE_DATA` is a phone crossing a chunk boundary,
 * not a stall; pausing on it froze everyone for the whole resume wait, and on a
 * phone whose buffer never fills to 3 s the wait restarted the movie every few
 * seconds.
 */
const BUFFER_CONFIRM_MS = 600
/**
 * §12.5's wait cannot be long: pausing the host also pauses the viewer, and a
 * stopped element does not keep fetching. §28.94: 1.5 s is enough runway to
 * start again, and the old 3 s was itself the cadence of a stop-go loop.
 */
const BUFFER_PATIENCE_MS = 1500
/** A report older than this is not evidence: a suspended tab stops sending. */
const BUFFER_FRESH_MS = 2500
/**
 * How long a full bulk buffer may sit without draining before the range is
 * abandoned. A viewer that has gone away never drains at all, so this is the
 * ceiling on how long one dead range can hold that viewer up — long enough
 * that a phone which slept for a few seconds does not lose its range (§28.45).
 */
const BULK_DRAIN_MS = 20_000
/**
 * §13.1: three seconds of data through the real channels. The 3 s is the plan's
 * figure, not a tuning knob: long enough to fill the queue and see the path's
 * own rate, short enough that nobody waits for it.
 */
const PROBE_MS = 3000
/**
 * §28.75: the probe used to fill the bulk channel to BULK_HIGH_WATER (1 MiB).
 * Data channels share one SCTP association, so that queue also delayed the
 * `ctrl` messages behind it: on a phone the host's "bytes are ready" arrived
 * seconds late, and the first movie range then waited behind the leftover
 * probe data until the 20 s drain limit failed it. A shallow probe queue still
 * keeps the path saturated and measures the same rate, with a tail a phone can
 * drain before the movie starts.
 */
const PROBE_HIGH_WATER = 256 * 1024
const PROBE_LOW_WATER = 64 * 1024
/** How long the host lets the probe's last bytes leave before releasing the file. */
const PROBE_DRAIN_MS = 20_000
/** §13.4: the bitrate is measured from the file, so its duration has to arrive. */
const METADATA_MS = 5000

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
    waitingFor: null,
    lastError: null,
    ready: false,
    relay: EMPTY_RELAY,
  }
  const publish = () => onStatus({ ...status })

  const peers = new Map<string, Peer>()
  let stat: CompanionStat | null = null
  /**
   * §13.1's probe shares the `bulk` channel with the movie, and a viewer that
   * has been told to fetch fills that channel at once — 8 MiB windows queued
   * ahead of the probe, so the probe measures that backlog's drain, not the
   * connection (§28.24). The size and the type are not the bytes: `stat` goes
   * out as soon as the companion answers, so a viewer joining during the
   * pre-flight knows the movie it is waiting for, while `go` holds the bytes
   * behind the measurement. `startPlayback` releases them too, for a host that
   * resumed a room without a pre-flight.
   */
  let bytesReleased = false
  let stopping = false
  /** Set when the host itself asked to pause, so a hidden-tab pause stays distinguishable. */
  let intentionalPause = false
  /** True between the browser pausing a hidden host and the host undoing it. */
  let undoingBrowserPause = false
  /** Set while the pause in effect exists only because a viewer ran dry (§12.5). */
  let waitingForBuffering = false
  /** When that wait began, for the §12.5 patience fallback. */
  let bufferPausedAt = 0
  let syncTimer: number | null = null

  /**
   * §10.4: the host is where the session's spend is known (A3), so it is the one
   * place that counts. Viewers are told what it decides — relayed or direct, and
   * why a stop happened — and never keep a second count of their own.
   */
  let relaySent = ''
  const cost = createRelayBudget((relay) => {
    status.relay = relay
    publish()
    if (relay.spent && !video.paused) {
      intentionalPause = true
      video.pause()
    }
    // §28.37: the reason travels with the stop, so a viewer never has to guess
    // whether the byte cap or the free window's end paused the movie.
    // `until` is part of the key: the window starts a few seconds after the
    // session is already relayed, so without it the guest would be told the
    // path but never its end time (§28.49). A fixed end time does not change
    // again, so this cannot become a per-tick broadcast.
    const key = `${relay.mode}|${relay.spent}|${relay.why}|${relay.until}`
    if (key !== relaySent) {
      relaySent = key
      broadcast({
        t: 'relay',
        mode: relay.mode,
        spent: relay.spent,
        bytes: relay.bytes,
        limit: relay.limit,
        why: relay.why,
        until: relay.until,
      })
    }
  })

  const sendCtrl = (peer: Peer, message: CtrlMessage) => {
    if (peer.ctrl.readyState === 'open') peer.ctrl.send(JSON.stringify(message))
  }

  const broadcast = (message: CtrlMessage) => {
    for (const peer of peers.values()) sendCtrl(peer, message)
  }

  const signal = openSignal((message) => {
    void (async () => {
      // §28.72: the movie's handshake carries no tag, so any tagged message —
      // voice (§14.1) or camera (§14.3) — belongs to another connection and
      // must not be applied to this one. Sending a camera answer here used to
      // put a video answer on the movie's connection, which is what stopped
      // the cameras from showing each other.
      if ('tag' in message && message.tag) return
      try {
        if (message.t === 'join') {
          // A viewer that reloads arrives with a new id; one already connected
          // keeps its connection instead of being offered a second.
          const existing = peers.get(message.id)
          // A join for a peer this host already holds is only a retry if that
          // peer is actually up. A dead one left in the map would swallow the
          // retry and strand the viewer, so it is replaced instead.
          const stale = existing && (existing.ctrl.readyState !== 'open' || existing.pc.connectionState === 'failed' || existing.pc.connectionState === 'closed')
          trace(`host: join ${existing && !stale ? 'ignored (peer exists)' : stale ? 'replacing a dead peer' : 'accepted'} peers=${peers.size}`)
          if (existing && !stale) return
          if (stale) dropPeer(message.id)
          if (peers.size >= VIEWER_CAPACITY) return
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

  /** Waits for the element to know its duration, or gives up quietly. */
  function readMetadata(): Promise<void> {
    if (video.readyState >= 1 && Number.isFinite(video.duration)) return Promise.resolve()
    return new Promise((resolve) => {
      const done = () => {
        window.clearTimeout(timer)
        video.removeEventListener('loadedmetadata', done)
        resolve()
      }
      const timer = window.setTimeout(done, METADATA_MS)
      video.addEventListener('loadedmetadata', done)
    })
  }

  /** Resolves once every open bulk channel is at or below `limit`, or a channel closes. */
  function belowWater(targets: Peer[], limit: number, timeoutMs?: number): Promise<void> {
    const wait = (peer: Peer) =>
      new Promise<void>((resolve) => {
        const channel = peer.bulk
        if (channel.readyState !== 'open' || channel.bufferedAmount <= limit) return resolve()
        let timer = 0
        const done = () => {
          if (timer !== 0) window.clearTimeout(timer)
          channel.removeEventListener('bufferedamountlow', done)
          channel.removeEventListener('close', done)
          resolve()
        }
        channel.addEventListener('bufferedamountlow', done)
        channel.addEventListener('close', done)
        if (timeoutMs !== undefined) timer = window.setTimeout(done, timeoutMs)
      })
    return Promise.all(targets.map(wait)).then(() => undefined)
  }

  /**
   * §13.1: push data through the `bulk` channels and measure goodput. Every
   * viewer is measured at once because that is how the movie is sent: the
   * number this returns is the aggregate the host can actually spend, not one
   * channel's share of a shared uplink.
   *
   * Bytes are counted when they are queued and everything still queued is
   * subtracted, which is exact rather than a correction: the buffer's contents
   * were counted too, so the difference is what crossed the connection, at any
   * queue depth. A shallow queue therefore does not make a slow link
   * measurable, and a deep one does not hide it — §28.28 tried both before
   * noticing the subtraction already cancels. Random payload, as §13.1 says, so
   * no compression along the way can flatter the figure.
   */
  async function measure(bitrate: number): Promise<{ mbps: number; channels: number }> {
    const targets = [...peers.values()].filter((peer) => peer.bulk.readyState === 'open')
    if (targets.length === 0) return { mbps: 0, channels: 0 }
    const chunk = new Uint8Array(CHUNK_SIZE)
    crypto.getRandomValues(chunk)
    // The probe uses its own low-water event, so the movie's threshold is put
    // back before a single byte of the file is released. §13.2: the start and
    // end frames bracket the random bytes so each viewer can time and count
    // the same traffic for its own download verdict.
    for (const peer of targets) {
      peer.bulk.bufferedAmountLowThreshold = PROBE_LOW_WATER
      sendCtrl(peer, { t: 'probe', phase: 'start' })
    }
    const started = performance.now()
    let bytes = 0
    for (;;) {
      const elapsed = performance.now() - started
      if (elapsed >= PROBE_MS) break
      let queued = 0
      for (const peer of targets) {
        while (peer.bulk.readyState === 'open' && peer.bulk.bufferedAmount <= PROBE_HIGH_WATER) {
          peer.bulk.send(packFrame(PROBE_ID, chunk))
          bytes += chunk.byteLength
          queued += 1
          if (performance.now() - started >= PROBE_MS) break
        }
      }
      // Nothing could be queued: the path is the limit. Waiting for the shallow
      // probe queue to drain is what turns it into a measured rate. Bounded,
      // so a low-water event that never fires cannot hang the pre-flight.
      if (queued === 0) await belowWater(targets, PROBE_LOW_WATER, 100)
    }
    for (const peer of targets) {
      peer.bulk.bufferedAmountLowThreshold = BULK_LOW_WATER
      // Sent right after the last probe byte is queued, so the viewer's timings
      // cover the same three seconds and not the waits below.
      sendCtrl(peer, { t: 'probe', phase: 'end', bitrate })
    }
    const seconds = (performance.now() - started) / 1000
    // Bytes still sitting in a channel's queue have not crossed the connection:
    // counting them would credit the probe with whatever the buffer happens to
    // hold when the clock stops.
    let queued = 0
    for (const peer of targets) queued += peer.bulk.bufferedAmount
    const flowed = Math.max(0, bytes - queued)
    trace(`host: probe ${flowed} bytes in ${Math.round(seconds * 1000)} ms (${queued} still queued)`)
    return { mbps: seconds > 0 ? (flowed * 8) / seconds / 1e6 : 0, channels: targets.length }
  }

  /**
   * The screen reports `ready` as soon as the file's metadata answers, which on
   * a fresh room is before the first viewer has finished connecting. Probing
   * then measures nothing at all, so this waits for every peer the room already
   * knows about to have its channel, rather than assuming they are up.
   */
  function waitForChannels(timeoutMs = 10000): Promise<void> {
    // Non-empty matters: `every` on no peers is true, and the room learns about
    // its first viewer a moment after this screen opens.
    const allOpen = () => {
      const live = [...peers.values()]
      return live.length > 0 && live.every((peer) => peer.bulk.readyState === 'open')
    }
    if (allOpen()) return Promise.resolve()
    return new Promise((resolve) => {
      const started = performance.now()
      const timer = window.setInterval(() => {
        if (allOpen() || performance.now() - started > timeoutMs) {
          window.clearInterval(timer)
          resolve()
        }
      }, 100)
    })
  }

  /**
   * §13.1/§28.44: the movie's bytes may be fetched now. The metadata already
   * went out; this only lifts the wait for the bytes, which is why a refusal
   * never sends it.
   */
  function releaseBytes() {
    if (bytesReleased || !stat) return
    bytesReleased = true
    for (const peer of peers.values()) {
      sendCtrl(peer, { t: 'stat', size: stat.size, mime: stat.mime, go: true })
    }
  }

  async function sendBulk(peer: Peer, id: number, payload: Uint8Array) {
    if (peer.closed) throw new Error('viewer disconnected')
    if (peer.bulk.readyState !== 'open') throw new Error('bulk channel is not open')
    if (peer.bulk.bufferedAmount > BULK_HIGH_WATER) {
      await new Promise<void>((resolve, reject) => {
        const channel = peer.bulk
        const finish = (error?: Error) => {
          window.clearTimeout(timer)
          channel.removeEventListener('bufferedamountlow', onLow)
          channel.removeEventListener('close', onGone)
          if (error) reject(error)
          else resolve()
        }
        const onLow = () => finish()
        // A closing channel will never drain: say so now instead of waiting out
        // the timer, so a viewer is not held for it.
        const onGone = () => finish(new Error('viewer disconnected'))
        const timer = window.setTimeout(() => finish(new Error('bulk channel did not drain in 5s')), BULK_DRAIN_MS)
        channel.addEventListener('bufferedamountlow', onLow, { once: true })
        channel.addEventListener('close', onGone, { once: true })
        // The buffer can drop below the threshold between the check above and
        // this listener: the event has already fired by then and would never
        // come again, so the range was abandoned while the channel was fine.
        if (channel.bufferedAmount <= BULK_LOW_WATER) finish()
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
      let sent = 0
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
          sent += Math.min(CHUNK_SIZE, value.byteLength - offset)
        }
      }
      // §28.93: `rangeEnd` promises the worker its full Content-Length. A short
      // read from the companion would close the worker's stream early and make
      // the element re-ask the range, so it is a failed range and retried from
      // where the bytes stopped.
      if (sent !== end - start + 1) throw new Error('the range ended before its last byte')
      status.rangesServed += 1
      publish()
      sendCtrl(peer, { t: 'rangeEnd', id, ok: true })
    } catch (error) {
      // A viewer that cancelled this range is why it stopped draining, and why
      // its channel may have closed: nobody wants the bytes any more, so this
      // is not a failure and there is nobody waiting for the answer. Sending
      // `rangeErr` would only make the viewer ask again for what it abandoned.
      if (peer.cancelled.delete(id)) {
        trace(`host: range ${id} cancelled`)
        return
      }
      trace(`host: range ${id} failed: ${describe(error)}`)
      status.lastError = describe(error)
      publish()
      sendCtrl(peer, { t: 'rangeErr', id, reason: describe(error) })
    }
  }

  /** PLAN §12.6: play and pause travel as events from the element, not as poll samples. */
  const emitTransport = (state: 'play' | 'pause') => {
    broadcast({ t: state, position: video.currentTime, sentAt: localNow() })
  }

  /**
   * PLAN §12.5: one dry viewer is enough. The host is the only authority, and
   * waiting is the one thing it does for a guest, because a viewer that skips
   * content has lost the movie rather than fallen behind on it.
   */
  function refreshWaitingFor() {
    const now = localNow()
    let waiting: Peer | null = null
    for (const peer of peers.values()) {
      // §28.94: only a dry viewer that has stayed dry long enough stops the movie.
      if (
        peer.bufferAt > 0 &&
        now - peer.bufferAt < BUFFER_FRESH_MS &&
        peer.buffering &&
        peer.drySince > 0 &&
        now - peer.drySince >= BUFFER_CONFIRM_MS
      ) {
        waiting = peer
        break
      }
    }
    if (waiting) {
      const name = waiting.name || 'a viewer'
      if (!video.paused && !stopping) {
        waitingForBuffering = true
        bufferPausedAt = now
        // A hidden host tab would otherwise undo this as if the browser had
        // paused it, and every viewer would resume while one was still dry.
        intentionalPause = true
        video.pause()
      }
      status.waitingFor = name
      status.state = `waiting for ${name}`
      publish()
      return
    }

    if (!waitingForBuffering) {
      status.waitingFor = null
      publish()
      return
    }
    // Resume when every viewer that is still reporting is playable again and
    // has a runway. A silent peer is not waited on: its tab stopped sending,
    // not its data.
    const soon = now - bufferPausedAt > BUFFER_PATIENCE_MS
    const ready = [...peers.values()].every((peer) => {
      if (peer.bufferAt === 0 || now - peer.bufferAt >= BUFFER_FRESH_MS) return true
      if (peer.buffering) return false
      return peer.ahead >= BUFFER_RESUME_AHEAD || soon
    })
    if (!ready) {
      status.waitingFor = status.waitingFor ?? 'a viewer'
      publish()
      return
    }
    waitingForBuffering = false
    status.waitingFor = null
    status.state = `${peers.size} viewer${peers.size === 1 ? '' : 's'} connected`
    publish()
    void video.play().catch(() => undefined)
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
  // §12.6: a host seek is a decision. Viewers apply it at once instead of
  // drifting into a correction over the next second.
  video.addEventListener('seeked', () => {
    if (stopping || !video.src) return
    broadcast({ t: 'seek', position: video.currentTime, sentAt: localNow() })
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
    const pc = new RTCPeerConnection(await peerConfiguration())
    cost.watch(pc)
    const ctrl = pc.createDataChannel('ctrl', { ordered: true })
    const bulk = pc.createDataChannel('bulk', { ordered: true })
    bulk.bufferedAmountLowThreshold = BULK_LOW_WATER
    bulk.binaryType = 'arraybuffer'

    const peer: Peer = {
      id,
      pc,
      ctrl,
      bulk,
      cancelled: new Set(),
      closed: false,
      name: '',
      buffering: false,
      ahead: 0,
      bufferAt: 0,
      drySince: 0,
    }
    peers.set(id, peer)

    ctrl.onopen = () => {
      trace('host: ctrl open')
      status.state = peers.size === 1 ? '1 viewer connected' : `${peers.size} viewers connected`
      publish()
      sendCtrl(peer, { t: 'hello', protocol: PROTOCOL_VERSION, role: 'host' })
      // The metadata is already out to the peers that were here; this viewer
      // needs it too. The bytes come with it only once the pre-flight is done.
      if (stat) {
        sendCtrl(peer, { t: 'stat', size: stat.size, mime: stat.mime, ...(bytesReleased ? { go: true } : {}) })
      }
      // A late viewer needs the transport state before the next heartbeat.
      sendCtrl(peer, { t: video.paused ? 'pause' : 'play', position: video.currentTime, sentAt: localNow() })
      if (status.relay.mode !== 'unknown') {
        sendCtrl(peer, {
          t: 'relay',
          mode: status.relay.mode,
          spent: status.relay.spent,
          bytes: status.relay.bytes,
          limit: status.relay.limit,
          why: status.relay.why,
          until: status.relay.until,
        })
      }
      startSync()
    }
    ctrl.onclose = () => dropPeer(id)
    ctrl.onmessage = (event: MessageEvent<string>) => {
      // §21.4: the pair may already have ended (protocol-mismatch); frames
      // still in flight from that close are ignored.
      if (peer.closed) return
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
      else if (message.t === 'hello') {
        // §21.4: a viewer built for another protocol version cannot talk to
        // this host. End that pair and say so instead of half-working.
        if (message.protocol !== PROTOCOL_VERSION) {
          trace(`host: protocol-mismatch viewer=${message.protocol} host=${PROTOCOL_VERSION}`)
          // §21.4: end only this pair. A room with another working viewer
          // keeps its state; the rejected viewer's own page shows the mismatch.
          const others = [...peers.values()].filter((other) => other.id !== id && !other.closed).length
          dropPeer(id)
          if (others === 0) {
            status.state = 'protocol-mismatch'
            publish()
          }
          return
        }
        peer.name = (message.name ?? '').slice(0, 24)
        refreshWaitingFor()
      } else if (message.t === 'buffer') {
        const now = localNow()
        peer.buffering = message.buffering
        peer.ahead = message.ahead
        peer.bufferAt = now
        // §28.94: a dry streak is measured from its first report, and any
        // playable report ends it, so one dip does not pause the movie.
        if (message.buffering) {
          if (peer.drySince === 0) peer.drySince = now
        } else {
          peer.drySince = 0
        }
        refreshWaitingFor()
      } else if (message.t === 'camBytes') {
        // §28.66: a guest's camera is another connection per pair, and its
        // guest↔guest half never reaches this tab, so the guest measures it and
        // says so here. The budget clamps what one report may claim.
        cost.addReported(message.bytes)
      }
    }

    pc.onicecandidate = (event) => {
      if (event.candidate) signal.send({ t: 'ice', from: HOST_ID, candidate: event.candidate.toJSON() })
    }
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') dropPeer(id)
    }

    const offer = await pc.createOffer()
    await pc.setLocalDescription(offer)
    trace('host: offer sent')
    signal.send({ t: 'offer', to: id, from: HOST_ID, sdp: offer.sdp ?? '' })
  }

  function dropPeer(id: string) {
    const peer = peers.get(id)
    if (!peer) return
    trace(`host: drop peer (${peer.pc.connectionState}, ctrl ${peer.ctrl.readyState})`)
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
    status.state = peers.size === 0 ? 'waiting for a viewer tab' : `${peers.size} viewer${peers.size === 1 ? '' : 's'} connected`
    if (peers.size === 0) stopSync()
    publish()
    // A viewer that leaves while dry must not keep the movie paused.
    if (peers.size > 0) refreshWaitingFor()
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
      // §13.1/§28.44: the size and the type go out at once, so a viewer that
      // joins during the pre-flight knows what it is waiting for. Only the
      // bytes wait for the measurement.
      for (const peer of peers.values()) sendCtrl(peer, { t: 'stat', size: stat.size, mime: stat.mime })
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
    addRelayBytes(bytes: number) {
      cost.addReported(bytes)
    },
    async preflight() {
      // §13.4's bitrate needs the element's duration, and that comes from the
      // first range the browser asks for — so this is done before the probe, not
      // during it, or the metadata fetch would be charged to the measurement.
      await readMetadata()
      await waitForChannels()
      // §13.4: the bitrate goes with the probe's end frame so each viewer can
      // judge its own download without having the movie's duration yet.
      const bitrate = movieBitrate(stat?.size ?? 0, video.duration)
      const { mbps, channels } = await measure(bitrate)
      // §28.75: the movie's first range is queued behind whatever the probe
      // left in the shared SCTP association. Let that tail leave before the
      // control message and the movie go out, so the viewer does not spend the
      // range's drain limit on probe bytes.
      await belowWater([...peers.values()], BULK_LOW_WATER, PROBE_DRAIN_MS)
      // The nominated pair decides §13.6, and it may be nominated a moment after
      // the channels open. A few hundred milliseconds is enough to know which
      // question is being asked; unknown is treated as direct, and the cap still
      // stops the session later if it turns out to be relayed.
      for (let attempt = 0; attempt < 20 && status.relay.mode === 'unknown'; attempt += 1) {
        await new Promise<void>((resolve) => window.setTimeout(resolve, 100))
      }
      // `channels` and not `peers.size`: a viewer still connecting was not
      // measured, so its share must not be counted as one the connection covers.
      const result = judge({ mbps, bitrate, viewers: channels, relay: status.relay })
      trace(`preflight: ${result.verdict} ${mbps.toFixed(2)} Mbps for ${bitrate.toFixed(2)} Mbps × ${result.viewers}`)
      ;(window as unknown as { __cinedenPreflight?: Preflight }).__cinedenPreflight = result
      // Measured, so the viewers may have the movie — unless §13.6 refused it.
      // Releasing the bytes on a refusal would have every viewer prefetch 8 MiB
      // of a movie that is never going to start, through the relay that is the
      // reason for the refusal.
      if (result.verdict !== 'relay-short') releaseBytes()
      return result
    },
    async startPlayback(at = 0) {
      releaseBytes()
      // Muting is the player's business, not the engine's: the host hears the
      // movie, and the viewer starts muted only because autoplay requires it.
      waitingForBuffering = false
      status.waitingFor = null
      publish()
      if (at > 0 && Math.abs(video.currentTime - at) > 0.5) video.currentTime = at
      await video.play()
    },
    pausePlayback() {
      // The host chose to stop; the buffer wait no longer owns the pause.
      waitingForBuffering = false
      status.waitingFor = null
      publish()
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
      cost.stop()
      teardown()
      signal.close()
      video.pause()
      video.removeAttribute('src')
      video.load()
      status.state = 'stopped'
      publish()
    },
  }
}
