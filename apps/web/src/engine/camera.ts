/**
 * M3 camera (PLAN §14.3): an optional small video of each person, on its own
 * peer connection per pair, so turning it on never renegotiates the movie's
 * channel or the voice one.
 *
 * It is off by default and stays off until somebody presses the button. The
 * constraints are chosen by the caller from §14.3's two sizes — 1280×720 at
 * 15 fps when the measured connection has room, 640×360 when it does not — and
 * the send is capped, because a camera that competes with the film is worse
 * than no camera at all.
 *
 * Signalling is the room socket the file transport and voice already use,
 * tagged `cam`: each seat is offered to when it announces itself, offers are
 * answered, and candidates are filed under the seat that sent them. A tab that
 * has no camera still holds the transceiver, so turning it on later is one
 * `replaceTrack` and no second negotiation.
 */
import { describe } from './loopback'
import { peerConfiguration } from './ice'
import { sampleRelayed, type RelayedPair } from './relay'
import { HOST_ID, openSignal, seatId, type PeerId } from './signal'
import { trace } from '@/lib/trace'

export type CameraState = 'off' | 'starting' | 'live' | 'blocked'

export type CameraStatus = {
  /** `off` until the button is pressed, `live` while a track is being sent. */
  state: CameraState
  /** Remote tabs whose camera connection is up (not necessarily a picture yet). */
  connected: number
  error: string | null
}

/** §14.3's two sizes: 720p when the connection has room, 360p when it does not. */
export type CameraQuality = 'wide' | 'small'

export type Camera = {
  enable(on: boolean, quality?: CameraQuality): void
  /** §28.68: open the next track from this camera; a live camera reopens at once. */
  setDevice(deviceId: string): void
  /** The track this tab is sending, for the seat's own preview. */
  local(): MediaStream | null
  stop(): void
}

/** A remote camera to draw, and the seat it belongs to. */
export type RemoteCamera = { id: PeerId; stream: MediaStream }

/**
 * §28.74: what one camera connection is doing. A black tile is one of three
 * faults — no track handed over, a track with no bytes behind it, or bytes that
 * never became a picture — and the phone it happens on is the one place the
 * answer is. These facts go on `window.__cinedenCamPeers`, exactly as the status
 * goes on `__cinedenCamera` (§22.4), so the cause can be read off the device
 * instead of guessed at on a desktop.
 */
export type PeerFacts = {
  /** The seat this connection carries, as the room names it. */
  seat: string
  state: RTCPeerConnectionState
  ice: RTCIceConnectionState
  /** The nominated pair: `none` until one is picked. */
  path: 'none' | 'direct' | 'relay'
  /** A remote video track was handed to this tab by `ontrack`. */
  track: boolean
  /** Bytes and decoded frames received, which is what a picture is made of. */
  bytes: number
  frames: number
  size: string
}

/** §14.3: 1.5–2 Mbps. A 720p15 talking head is comfortable at 1.8. */
const MAX_BITRATE = 1_800_000
/** How often a viewer asks to be offered a camera, until it has one. */
const ASK_MS = 3000
/** A failed offer is not retried before this, and a pending one is left alone. */
const OFFER_RETRY_MS = 8000
/** Enough asks for a minute; after that the room is what it is. */
const ASKS = 20
/** §28.66: how often the camera's own relayed bytes are measured for the cap. */
const RELAY_POLL_MS = 1000
/** §28.74: how often one connection's received bytes and frames are read. */
const FACTS_POLL_MS = 2000
/** §28.74: bytes that arrived without a single frame are a stalled picture. */
const STALL_BYTES = 100_000

const CAMERA_BLOCKED = 'The camera is blocked. Allow it in the browser, then turn it on again.'

const SIZES: Record<CameraQuality, MediaTrackConstraints> = {
  wide: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 15, max: 15 } },
  small: { width: { ideal: 640 }, height: { ideal: 360 }, frameRate: { ideal: 15, max: 15 } },
}

type Peer = {
  id: PeerId
  pc: RTCPeerConnection
  sender: RTCRtpSender | null
  /** When this seat was last offered to, for the retry window. */
  offeredAt: number
  /** Candidates that arrived before the remote description did (§28.20). */
  pending: RTCIceCandidateInit[]
}

export function createCamera(
  { room, role }: { room: string | null; role: 'host' | 'viewer' },
  onStatus: (status: CameraStatus) => void,
  onRemote: (id: PeerId, stream: MediaStream | null) => void,
  /** §28.66: relayed bytes this camera put on the wire, counted by the session. */
  onRelayBytes: (bytes: number) => void = () => undefined,
): Camera {
  const status: CameraStatus = { state: 'off', connected: 0, error: null }
  const peers = new Map<PeerId, Peer>()
  /** Seats whose video track this tab was handed by `ontrack` (§28.74). */
  const handed = new Set<PeerId>()
  /** Seats a picture has been decoded from, so the trace says it once. */
  const pictured = new Set<PeerId>()
  /** Seats that sent bytes and no picture, so the trace says that once. */
  const stalled = new Set<PeerId>()
  /** The one video track this tab holds, shared by every peer's sender. */
  let track: MediaStreamTrack | null = null
  /** §28.68: the camera this tab was told to use; null is whatever the system picks. */
  let device: string | null = null
  /** The same track as a stream, for this tab's own preview in the seat tile. */
  let localStream: MediaStream | null = null
  /** The size the caller asked for, so a re-enable can reopen at the same one. */
  let quality: CameraQuality = 'small'
  /**
   * §28.71: which open is the current one. Two quick camera picks each await a
   * `getUserMedia`; the newer one wins and the older stream is closed unadopted,
   * so a slow answer cannot leave the room on the camera that was just replaced.
   */
  let generation = 0
  let stopped = false
  const me = seatId()
  const identity = role === 'host' ? HOST_ID : me

  const publish = () => {
    // Evidence reads this, exactly as it reads `__cinedenVoice` (§22.4).
    ;(window as unknown as { __cinedenCamera?: CameraStatus }).__cinedenCamera = { ...status }
    onStatus({ ...status })
  }

  const countConnected = () => {
    let count = 0
    for (const peer of peers.values()) if (peer.pc.connectionState === 'connected') count += 1
    status.connected = count
  }

  function closePeer(id: PeerId) {
    const peer = peers.get(id)
    if (!peer) return
    peers.delete(id)
    relayedSeen.delete(id)
    handed.delete(id)
    stalled.delete(id)
    peer.pc.onicecandidate = null
    peer.pc.ontrack = null
    peer.pc.onconnectionstatechange = null
    try {
      peer.pc.close()
    } catch {
      // A closed connection throws on the way back in; it is gone either way.
    }
    onRemote(id, null)
    countConnected()
    publish()
  }

  /** §14.3: a cap on the send, so the camera cannot eat the movie's headroom. */
  async function tune(sender: RTCRtpSender | null) {
    if (!sender) return
    try {
      const parameters = sender.getParameters()
      const encoding = parameters.encodings[0] ?? {}
      encoding.maxBitrate = MAX_BITRATE
      parameters.encodings = [encoding, ...parameters.encodings.slice(1)]
      await sender.setParameters(parameters)
    } catch {
      // An encoder that refuses the cap still sends video; this is not fatal.
    }
  }

  async function addIce(peer: Peer, candidate: RTCIceCandidateInit) {
    if (!peer.pc.remoteDescription) {
      peer.pending.push(candidate)
      return
    }
    await peer.pc.addIceCandidate(candidate).catch(() => undefined)
  }

  async function flushIce(peer: Peer) {
    for (const candidate of peer.pending.splice(0)) {
      await peer.pc.addIceCandidate(candidate).catch(() => undefined)
    }
  }

  function wire(peer: Peer) {
    peer.pc.onicecandidate = (event) => {
      if (!event.candidate) return
      signal.send({ t: 'ice', from: identity, candidate: event.candidate.toJSON(), tag: 'cam' })
    }
    peer.pc.ontrack = (event) => {
      if (stopped || event.track.kind !== 'video') return
      // The stream carries the track; a reconstructed one is the fallback when a
      // browser hands the track over without its stream.
      const stream = event.streams[0] ?? new MediaStream([event.track])
      handed.add(peer.id)
      onRemote(peer.id, stream)
      trace('camera: remote track')
      // §28.74: a phone gives up its remote track when the page is put away and
      // hands it over again with the same id when it comes back.
      event.track.addEventListener('unmute', () => trace(`camera: track from ${peer.id.slice(0, 8)} unmuted`))
    }
    peer.pc.onconnectionstatechange = () => {
      trace(`camera: ${peer.id.slice(0, 8)} ${peer.pc.connectionState}`)
      if (peer.pc.connectionState === 'failed' || peer.pc.connectionState === 'closed') {
        closePeer(peer.id)
        if (role === 'viewer') signal.send({ t: 'join', id: me, tag: 'cam' })
        return
      }
      countConnected()
      publish()
    }
  }

  /** Offer to a seat that announced itself; only a tab already in the room does. */
  async function offerTo(id: PeerId) {
    const existing = peers.get(id)
    if (existing) {
      const state = existing.pc.connectionState
      const pending = state !== 'failed' && state !== 'closed' && Date.now() - existing.offeredAt < OFFER_RETRY_MS
      if (state === 'connected' || pending) return
    }
    closePeer(id)
    const pc = new RTCPeerConnection(await peerConfiguration({ relay: false }))
    const transceiver = pc.addTransceiver('video', { direction: 'sendrecv' })
    const peer: Peer = { id, pc, sender: transceiver.sender, offeredAt: Date.now(), pending: [] }
    peers.set(id, peer)
    wire(peer)
    if (track) await peer.sender?.replaceTrack(track).catch(() => undefined)
    await tune(peer.sender)
    const offer = await pc.createOffer()
    await pc.setLocalDescription(offer)
    signal.send({ t: 'offer', to: id, from: identity, sdp: offer.sdp ?? '', tag: 'cam' })
    trace(`camera: offer to ${id.slice(0, 8)}`)
  }

  async function acceptOffer(from: PeerId, sdp: string) {
    closePeer(from)
    const pc = new RTCPeerConnection(await peerConfiguration({ relay: false }))
    const peer: Peer = { id: from, pc, sender: null, offeredAt: Date.now(), pending: [] }
    peers.set(from, peer)
    wire(peer)
    await pc.setRemoteDescription({ type: 'offer', sdp })
    await flushIce(peer)
    const transceiver = pc.getTransceivers()[0]
    if (transceiver) {
      // The answerer starts recvonly; answering it `sendrecv` is legal without
      // another offer and is what lets this side show a camera too.
      transceiver.direction = 'sendrecv'
      peer.sender = transceiver.sender
      if (track) await peer.sender.replaceTrack(track).catch(() => undefined)
      await tune(peer.sender)
    }
    const answer = await pc.createAnswer()
    await pc.setLocalDescription(answer)
    // §28.74: the answer names the seat the offer was addressed to, not this
    // tab's own id. A host answering as a random seat id is an answer nobody is
    // waiting for, and the offer it answers stays at `have-local-offer`.
    signal.send({ t: 'answer', from: identity, sdp: answer.sdp ?? '', tag: 'cam' })
    trace(`camera: answered ${from.slice(0, 8)}`)
  }

  const signal = openSignal((message) => {
    void (async () => {
      const tag = 'tag' in message ? message.tag : undefined
      try {
        if (message.t === 'join') {
          // §28.72: a voice join is not a seat announcing itself here.
          if ('tag' in message && message.tag === 'voice') return
          if (message.id === identity) return
          // §28.80: two guests both offering to each other glare: each answer
          // closes the connection the other offer was waiting on, and neither
          // picture arrives. Only the lower seat id offers between guests; the
          // host still offers to every guest.
          // §28.81: the higher seat asks the lower seat to offer when it has no
          // connection with it. A viewer's ask loop stops after a minute, so a
          // guest who joins later would otherwise wait for an offer that the
          // lower seat never sends.
          if (role === 'viewer' && message.id !== HOST_ID && identity > message.id) {
            if (!peers.has(message.id)) signal.send({ t: 'join', id: me, tag: 'cam' })
            return
          }
          await offerTo(message.id)
        } else if (message.t === 'answer' && tag === 'cam') {
          const peer = peers.get(message.from)
          if (peer && peer.pc.signalingState === 'have-local-offer') {
            await peer.pc.setRemoteDescription({ type: 'answer', sdp: message.sdp })
            await flushIce(peer)
          }
        } else if (message.t === 'ice' && tag === 'cam') {
          const peer = peers.get(message.from)
          if (peer) await addIce(peer, message.candidate)
        } else if (message.t === 'offer' && tag === 'cam' && message.to === identity) {
          await acceptOffer(message.from, message.sdp)
        }
      } catch (error) {
        trace(`camera: signal failed: ${describe(error)}`)
      }
    })()
  }, room)

  /**
   * §28.66: camera bytes are relay bytes, and the relay allowance belongs to the
   * account, so they count against §10.4's cap. This tab measures its own camera
   * connections — a guest↔guest camera never crosses the host, which is the only
   * tab holding a budget (A3) — and hands the deltas over: straight into the
   * budget on a host, or over `ctrl` to it on a guest. Only relayed pairs count,
   * exactly as the movie's counter decides it.
   */
  const relayedSeen = new Map<PeerId, RelayedPair>()
  async function sampleRelay() {
    if (stopped) return
    for (const [id, peer] of peers) {
      if (peer.pc.connectionState === 'closed') {
        relayedSeen.delete(id)
        continue
      }
      const pair = await sampleRelayed(peer.pc)
      if (!pair) continue
      const before = relayedSeen.get(id)
      if (before && before.id === pair.id && pair.relayed) {
        // §28.67: only what this side **sends** is counted here. Both ends hold
        // the same pair, and each one sends the other direction, so counting
        // `sent` alone on both ends meters every byte exactly once — adding
        // `received` too metered each direction on both ends.
        const delta = Math.max(0, pair.sent - before.sent)
        if (delta > 0) onRelayBytes(delta)
      }
      relayedSeen.set(id, pair)
    }
  }
  const relayTimer = window.setInterval(() => void sampleRelay(), RELAY_POLL_MS)

  /** One connection's live facts, read from its own report (§28.74). */
  async function peerFacts(peer: Peer): Promise<PeerFacts> {
    const facts: PeerFacts = {
      seat: peer.id,
      state: peer.pc.connectionState,
      ice: peer.pc.iceConnectionState,
      path: 'none',
      track: handed.has(peer.id),
      bytes: 0,
      frames: 0,
      size: '',
    }
    const pair = await sampleRelayed(peer.pc)
    if (pair) facts.path = pair.relayed ? 'relay' : 'direct'
    const report = await peer.pc.getStats()
    report.forEach((entry) => {
      const stat = entry as unknown as {
        type: string
        kind?: string
        bytesReceived?: number
        framesDecoded?: number
        frameWidth?: number
        frameHeight?: number
      }
      if (stat.type !== 'inbound-rtp' || stat.kind !== 'video') return
      facts.bytes = stat.bytesReceived ?? 0
      facts.frames = stat.framesDecoded ?? 0
      facts.size = stat.frameWidth && stat.frameHeight ? `${stat.frameWidth}x${stat.frameHeight}` : ''
    })
    return facts
  }

  /**
   * §28.74: bytes that arrived and never became a picture are the fault the
   * owner's phones showed. It is written down once per seat, with the path and
   * the size, so a phone can be asked what it saw rather than what it showed.
   */
  async function sampleFacts() {
    if (stopped) return
    const list: PeerFacts[] = []
    for (const peer of peers.values()) {
      const facts = await peerFacts(peer).catch(() => null)
      if (!facts) continue
      list.push(facts)
      if (facts.frames > 0) {
        if (!pictured.has(peer.id)) {
          pictured.add(peer.id)
          trace(`camera: picture from ${peer.id.slice(0, 8)} ${facts.size} over ${facts.path}`)
        }
        continue
      }
      if (facts.bytes > STALL_BYTES && !stalled.has(peer.id)) {
        stalled.add(peer.id)
        trace(
          `camera: ${Math.round(facts.bytes / 1024)} KB from ${peer.id.slice(0, 8)} and no picture, ${facts.state} ${facts.path} ${facts.size}`,
        )
      }
    }
    ;(window as unknown as { __cinedenCamPeers?: PeerFacts[] }).__cinedenCamPeers = list
  }
  const factsTimer = window.setInterval(() => void sampleFacts(), FACTS_POLL_MS)

  /**
   * §28.71: `swap` is a camera changed while it is already open. The screen stays
   * `live` for it — the button and the tile must not blink through `starting` for
   * a change meant to be invisible — and a swap that fails leaves the camera that
   * was already sending alone instead of blanking the room's picture.
   */
  async function start(next: CameraQuality, swap = false) {
    quality = next
    const mine = ++generation
    if (!swap) {
      status.state = 'starting'
      status.error = null
      publish()
    }
    try {
      trace('camera: asking for a camera')
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { ...SIZES[quality], ...(device ? { deviceId: { exact: device } } : {}) },
      })
      // A pick that has since been replaced must not adopt its stream.
      if (mine !== generation) {
        for (const stale of stream.getTracks()) stale.stop()
        return
      }
      const opened = stream.getVideoTracks()[0]
      if (!opened) throw new Error('the camera gave no video track')
      track?.stop()
      track = opened
      localStream = new MediaStream([opened])
      for (const peer of peers.values()) await peer.sender?.replaceTrack(opened).catch(() => undefined)
      status.state = 'live'
      trace(`camera: open at ${quality}${swap ? ' on the chosen device' : ''}`)
    } catch (error) {
      if (mine !== generation) return
      trace(`camera: refused: ${describe(error)}`)
      if (swap && track) {
        // The old track never stopped, so the room still has a picture.
        status.state = 'live'
      } else {
        status.state = 'blocked'
        status.error = CAMERA_BLOCKED
      }
    }
    publish()
  }

  function stopTracks() {
    // §28.71: a turn-off discards an open still in flight as well.
    generation += 1
    for (const peer of peers.values()) void peer.sender?.replaceTrack(null).catch(() => undefined)
    track?.stop()
    track = null
    localStream = null
  }

  let asks = 0
  const ask = () => {
    if (stopped || role !== 'viewer') return
    if (asks >= ASKS) {
      window.clearInterval(askTimer)
      return
    }
    asks += 1
    signal.send({ t: 'join', id: me, tag: 'cam' })
  }
  const askTimer = window.setInterval(ask, ASK_MS)
  ask()

  publish()

  return {
    enable(on: boolean, next?: CameraQuality) {
      if (stopped) return
      if (!on) {
        stopTracks()
        status.state = 'off'
        status.error = null
        publish()
        return
      }
      if (status.state === 'live' || status.state === 'starting') return
      void start(next ?? quality)
    },
    /**
     * §28.68: a different camera. An open one reopens at once so the tile and
     * the room see the new picture without the camera being turned off first;
     * a closed one only remembers the choice for the next turn-on.
     */
    setDevice(deviceId: string) {
      const next = deviceId || null
      if (next === device) return
      device = next
      // A live camera reopens on the new device now; one already opening is
      // restarted so it does not finish on the device just replaced.
      if (status.state === 'live') void start(quality, true)
      else if (status.state === 'starting') void start(quality)
    },
    local() {
      return localStream
    },
    stop() {
      stopped = true
      window.clearInterval(askTimer)
      window.clearInterval(relayTimer)
      window.clearInterval(factsTimer)
      relayedSeen.clear()
      handed.clear()
      stalled.clear()
      for (const id of [...peers.keys()]) closePeer(id)
      stopTracks()
      signal.close()
      status.state = 'off'
      status.connected = 0
      status.error = null
      publish()
    },
  }
}
