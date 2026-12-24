/**
 * M2 voice (PLAN §14.1): speech rides its own peer connection, one per pair, so
 * a saturated movie channel can never delay a sentence. Push-to-talk is the
 * default — the microphone is not opened until somebody holds the key, and it
 * is closed again the moment they let go.
 *
 * Signalling is the room socket the file transport already uses, tagged `voice`
 * so neither handshake mistakes the other's SDP. The host offers to each viewer
 * when that viewer's `join` arrives; the viewer answers. The connection carries
 * one Opus track in each direction and nothing else.
 */
import { describe } from './loopback'
import { peerConfiguration } from './ice'
import { HOST_ID, openSignal, seatId, type PeerId } from './signal'
import { trace } from '@/lib/trace'

export type VoiceState = 'off' | 'talking' | 'blocked'

export type VoiceStatus = {
  /** `off` while no track is held, `talking` while it is open, `blocked` when refused. */
  state: VoiceState
  /** Remote tabs whose voice connection is up. */
  connected: number
  /** Loudest inbound level in the last sample, 0–1. */
  inbound: number
  /**
   * §28.68: the seats whose voice is above the talking threshold right now.
   * Voice is one connection per pair, so the level of each connection names the
   * person it came from — no extra message has to cross the room.
   */
  talking: PeerId[]
  /** §14.2: loudness of every remote voice, 0–100. The movie has its own. */
  volume: number
  /** §14.2: this tab has silenced every remote voice. */
  muted: boolean
  /** §14.2: the seats this tab has silenced one by one. */
  seatMuted: PeerId[]
  error: string | null
}

export type Voice = {
  /**
   * `true` opens the microphone and `false` closes it. The key `V` holds it;
   * §28.69's toggle on the seat tile latches it, and closing is the same call.
   */
  hold(on: boolean): void
  /**
   * §28.68: the microphone this tab was told to use; '' is the system default.
   * §28.71: an open microphone reopens on the new device at once, because the
   * tile is claiming it is sending.
   */
  setInput(deviceId: string): void
  /** §28.68: the speaker remote voices play through; '' is the system default. */
  setOutput(deviceId: string): void
  /** §14.2: loudness of every remote voice, 0–100; the movie has its own slider. */
  setVolume(percent: number): void
  /** §14.2: silence every remote voice at once. */
  setMuted(muted: boolean): void
  /** §14.2: silence or restore one seat's voice. */
  setSeatMuted(id: PeerId, muted: boolean): void
  /**
   * §14.2: called when a voice this tab can hear starts talking, and again once
   * 400 ms (DUCK_HOLD_MS) have passed since the last loud sample. `null` turns the calls off. A muted seat or a
   * master mute never calls: a voice nobody hears does not duck the movie.
   */
  onSpeech(listener: ((speaking: boolean) => void) | null): void
  stop(): void
}

/** §14.1's constraints: the browser's own cleanup, one channel, nothing else. */
const MIC_CONSTRAINTS: MediaTrackConstraints = {
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
  channelCount: 1,
}

/**
 * §28.76: on iOS the microphone moves the page's audio session into call mode.
 * While any capture track is live, movie audio drops to call quality, and on
 * iOS 26.2–27.1 it crackles with echo cancellation on; WebKit keeps that session
 * after the track is stopped unless it is reset. A closed mic must therefore be
 * released, and the session reset through `playback` then `auto`.
 */
type AudioSessionLike = { type?: string }
function audioSession(): AudioSessionLike | null {
  return (navigator as Navigator & { audioSession?: AudioSessionLike }).audioSession ?? null
}
function setAudioSession(type: string) {
  const session = audioSession()
  if (!session) return
  try {
    session.type = type
  } catch {
    // WebKit versions without this type keep their own default.
  }
}
function resetAudioSession() {
  setAudioSession('playback')
  setAudioSession('auto')
}

/** §14.1: 24–32 kbps mono. Opus at 32 kbps is transparent for speech. */
const MAX_BITRATE = 32_000

/** How often the inbound level is sampled, for the button and for evidence. */
const LEVEL_MS = 1000
/**
 * §28.68: an inbound `audioLevel` above this is somebody talking. Opus silence
 * sits near 0.001, speech between 0.03 and 0.3, so this is above the noise and
 * below the first syllable.
 */
const TALKING_LEVEL = 0.02
/**
 * §14.2: ducking reads the inbound level more often than the one-second ring
 * sample, and waits this long after the last speech before it lets go.
 */
const SPEECH_POLL_MS = 200
const DUCK_HOLD_MS = 400
/**
 * A viewer asks to be offered voice this often until it has a connection. The
 * host offers once per `join`, and a frame lost in that first moment would
 * otherwise leave a room with no talking in it for the whole movie.
 */
const ASK_MS = 3000
/** A failed offer is not retried before this, and a pending one is left alone. */
const OFFER_RETRY_MS = 8000

const MIC_BLOCKED = 'The microphone is blocked. Allow it in the browser, then hold V again.'

type Peer = {
  id: PeerId
  pc: RTCPeerConnection
  sender: RTCRtpSender | null
  /** The element this peer's voice plays through; reused across reconnects. */
  audio: HTMLAudioElement | null
  /** When the host last offered to this seat, for the retry window. */
  offeredAt: number
  /**
   * Candidates that arrived before the remote description did. Gathering starts
   * the instant the local description is set, so the first candidate can reach
   * the other side ahead of the offer; dropping it left a connection that sat in
   * `connecting` until the retry replaced it (§28.20).
   */
  pending: RTCIceCandidateInit[]
}

export function createVoice(
  { room, role }: { room: string | null; role: 'host' | 'viewer' },
  onStatus: (status: VoiceStatus) => void,
): Voice {
  const status: VoiceStatus = {
    state: 'off',
    connected: 0,
    inbound: 0,
    talking: [],
    volume: 100,
    muted: false,
    seatMuted: [],
    error: null,
  }
  const peers = new Map<PeerId, Peer>()
  /** Voice playback elements, one per peer id, across reconnects. */
  const elements = new Map<PeerId, HTMLAudioElement>()
  /** The one mic track this tab holds; every peer's sender points at it. */
  let mic: MediaStreamTrack | null = null
  /** §28.68: the chosen microphone; the next open uses it. */
  let input = ''
  /** §28.68: the chosen speaker for every voice element; '' is the default. */
  let output = ''
  /** §14.2: remote voice loudness 0–100, master mute, and the seats muted by hand. */
  let voiceVolume = 100
  let masterMuted = false
  const seatMuted = new Set<PeerId>()
  /** §14.2: who asked to hear when a voice this tab can hear starts and stops. */
  let speechListener: ((speaking: boolean) => void) | null = null
  let speaking = false
  /** When the last loud sample was seen; the hold counts from here. */
  let lastLoudAt = 0
  let speechTimer: number | null = null
  /** One poll at a time: a slow `getStats` must not overlap the next tick. */
  let speechBusy = false
  /**
   * Whether the microphone should be open. Held down by `V`, latched by the
   * tile's toggle, and false again the moment it is closed — so a slow
   * permission prompt that lands after the close still ends muted.
   */
  let holding = false
  /**
   * §28.71: which open is the current one. Two quick picks each await a
   * `getUserMedia`; the newer one wins and the older answer is closed unadopted,
   * so a slow prompt cannot leave the tab on the device just replaced.
   */
  let generation = 0
  let stopped = false
  const me = seatId()
  /**
   * The name this tab answers to on the wire. Viewers address the host as
   * `host` — they never learn its seat id — so an offer, an answer or an ICE
   * candidate carries this, and every side keys its peers by it.
   */
  const identity = role === 'host' ? HOST_ID : me

  const publish = () => {
    // Evidence reads this, exactly as it reads `__cinedenTrace` (§22.4).
    ;(window as unknown as { __cinedenVoice?: VoiceStatus }).__cinedenVoice = { ...status }
    onStatus({ ...status })
  }

  const countConnected = () => {
    let count = 0
    for (const peer of peers.values()) if (peer.pc.connectionState === 'connected') count += 1
    status.connected = count
  }

  /** Close a connection but keep its audio element: a new one may not autoplay. */
  function closePeer(id: PeerId) {
    const peer = peers.get(id)
    if (!peer) return
    peers.delete(id)
    peer.pc.onicecandidate = null
    peer.pc.ontrack = null
    peer.pc.onconnectionstatechange = null
    try {
      peer.pc.close()
    } catch {
      // A closed connection throws on the way back in; it is gone either way.
    }
    countConnected()
    publish()
  }

  /**
   * §28.68: put a voice element on the chosen speaker. `setSinkId` is not on the
   * DOM type yet, and a browser without it simply keeps the system output.
   *
   * §28.71: this runs on every voice element that already exists, so a speaker
   * chosen while people are talking moves them then and there rather than on the
   * next connection. `''` is the system default; a browser that will not take an
   * empty id takes the device its own list calls `default`, which is the same
   * speaker by another name.
   */
  function applyOutput(audio: HTMLAudioElement) {
    const sink = audio as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> }
    if (!sink.setSinkId) {
      trace('voice: this browser cannot choose a speaker')
      return
    }
    void sink.setSinkId(output).catch(() => {
      if (output !== '') {
        trace('voice: that speaker could not be used')
        return
      }
      void sink.setSinkId('default').catch(() => trace('voice: that speaker could not be used'))
    })
  }

  /**
   * §14.2: the voice slider and the mute switches act on the element, so the
   * stream, the bitrate and the movie's own element are never touched.
   */
  function applyMix(audio: HTMLAudioElement, id: PeerId) {
    audio.volume = voiceVolume / 100
    audio.muted = masterMuted || seatMuted.has(id)
  }

  /** One element per peer, kept for the tab's lifetime: a rebuilt connection reuses it. */
  function element(id: PeerId): HTMLAudioElement {
    const existing = elements.get(id)
    if (existing) return existing
    const audio = new Audio()
    audio.autoplay = true
    audio.dataset.cinedenVoice = 'true'
    audio.style.display = 'none'
    document.body.appendChild(audio)
    applyOutput(audio)
    applyMix(audio, id)
    elements.set(id, audio)
    return audio
  }

  /**
   * §28.72: a phone will not start an audio element that no touch has allowed,
   * so a guest could hear the movie and not the room until a microphone prompt
   * happened to be the click that unlocked it. The first touch or key press
   * after a voice arrives is asked to start every element again.
   */
  const unlockAudio = () => {
    for (const audio of elements.values()) {
      if (audio.srcObject && audio.paused) void audio.play().catch(() => undefined)
    }
  }
  document.addEventListener('pointerdown', unlockAudio, true)
  document.addEventListener('keydown', unlockAudio, true)

  function attachRemote(peer: Peer, track: MediaStreamTrack) {
    if (stopped) return
    // The element is made with the peer and outlives it, so a reconnecting pair
    // reuses the one the browser has already allowed to play.
    const audio = peer.audio ?? element(peer.id)
    audio.srcObject = new MediaStream([track])
    applyMix(audio, peer.id)
    void audio.play().catch(() => trace('voice: remote audio is waiting for a click'))
    trace('voice: remote track')
  }

  /** §14.1: a cap on the send, so two talkers cannot eat the movie's headroom. */
  async function tune(sender: RTCRtpSender | null) {
    if (!sender) return
    try {
      const parameters = sender.getParameters()
      const encoding = parameters.encodings[0] ?? {}
      encoding.maxBitrate = MAX_BITRATE
      parameters.encodings = [encoding, ...parameters.encodings.slice(1)]
      await sender.setParameters(parameters)
    } catch {
      // An encoder that refuses the cap still sends voice; this is not fatal.
    }
  }

  /** Hold a candidate until there is a remote description to add it to. */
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

  function wireCandidates(peer: Peer, from: PeerId) {
    peer.pc.onicecandidate = (event) => {
      if (!event.candidate) return
      signal.send({ t: 'ice', from, candidate: event.candidate.toJSON(), tag: 'voice' })
    }
    peer.pc.ontrack = (event) => attachRemote(peer, event.track)
    peer.pc.onconnectionstatechange = () => {
      trace(`voice: ${peer.id} ${peer.pc.connectionState}`)
      if (peer.pc.connectionState === 'failed' || peer.pc.connectionState === 'closed') {
        closePeer(peer.id)
        // A viewer whose connection died asks again, and the host re-offers.
        if (role === 'viewer') signal.send({ t: 'join', id: me, tag: 'voice' })
        return
      }
      countConnected()
      publish()
    }
  }

  /**
   * Offer to a seat that has just announced itself (§14.1: one connection per
   * pair, so in a full room there are three of these). Only seats already in the
   * room offer; the arrival never does, which is what keeps two offers from
   * racing for one pair.
   */
  async function offerTo(id: PeerId) {
    const existing = peers.get(id)
    if (existing) {
      const state = existing.pc.connectionState
      const pending = state !== 'failed' && state !== 'closed' && Date.now() - existing.offeredAt < OFFER_RETRY_MS
      if (state === 'connected' || pending) return
    }
    closePeer(id)
    const pc = new RTCPeerConnection(await peerConfiguration({ relay: false }))
    // The transceiver is created before the offer, so a mic that arrives later
    // is attached with `replaceTrack` and needs no second negotiation.
    const transceiver = pc.addTransceiver('audio', { direction: 'sendrecv' })
    const peer: Peer = { id, pc, sender: transceiver.sender, audio: element(id), offeredAt: Date.now(), pending: [] }
    peers.set(id, peer)
    wireCandidates(peer, identity)
    if (mic) await peer.sender?.replaceTrack(mic).catch(() => undefined)
    await tune(peer.sender)
    const offer = await pc.createOffer()
    await pc.setLocalDescription(offer)
    signal.send({ t: 'offer', to: id, from: identity, sdp: offer.sdp ?? '', tag: 'voice' })
    trace(`voice: offer to ${id.slice(0, 8)}`)
  }

  /** Answer an offer from any seat, and offer this tab's mic back. */
  async function acceptOffer(from: PeerId, sdp: string) {
    closePeer(from)
    const pc = new RTCPeerConnection(await peerConfiguration({ relay: false }))
    const peer: Peer = { id: from, pc, sender: null, audio: element(from), offeredAt: Date.now(), pending: [] }
    peers.set(from, peer)
    wireCandidates(peer, identity)
    await pc.setRemoteDescription({ type: 'offer', sdp })
    await flushIce(peer)
    const transceiver = pc.getTransceivers()[0]
    if (transceiver) {
      // The answerer starts recvonly; the offer was sendrecv, so this is legal
      // without another offer and is what lets the viewer talk at all.
      transceiver.direction = 'sendrecv'
      peer.sender = transceiver.sender
      if (mic) await peer.sender.replaceTrack(mic).catch(() => undefined)
      await tune(peer.sender)
    }
    const answer = await pc.createAnswer()
    await pc.setLocalDescription(answer)
    signal.send({ t: 'answer', from: identity, sdp: answer.sdp ?? '', tag: 'voice' })
    trace(`voice: answered ${from.slice(0, 8)}`)
  }

  const signal = openSignal((message) => {
    void (async () => {
      const tag = 'tag' in message ? message.tag : undefined
      try {
        // Every seat behaves the same way, whatever its role: an arrival is
        // offered to, an offer is answered, and answers and candidates are
        // filed under the seat that sent them. With three people that is one
        // connection per pair (§14.1), host↔guest and guest↔guest alike.
        if (message.t === 'join') {
          // §28.72: the camera's join is another connection's; only this tab's
          // own tag and the movie's untagged join ask for voice.
          if ('tag' in message && message.tag === 'cam') return
          if (message.id !== identity) await offerTo(message.id)
        } else if (message.t === 'answer' && tag === 'voice') {
          const peer = peers.get(message.from)
          if (peer && peer.pc.signalingState === 'have-local-offer') {
            await peer.pc.setRemoteDescription({ type: 'answer', sdp: message.sdp })
            await flushIce(peer)
          }
        } else if (message.t === 'ice' && tag === 'voice') {
          const peer = peers.get(message.from)
          if (peer) await addIce(peer, message.candidate)
        } else if (message.t === 'offer' && tag === 'voice' && message.to === identity) {
          await acceptOffer(message.from, message.sdp)
        }
      } catch (error) {
        trace(`voice: signal failed: ${describe(error)}`)
      }
    })()
  }, room)

  /** Drop the held track and return iOS to playback audio. An in-flight open is no longer wanted. */
  function releaseMic() {
    generation += 1
    if (!mic) return
    mic.stop()
    mic = null
    resetAudioSession()
  }

  /**
   * Opened on the first key press, never before: the prompt is the user's
   * choice. This is the only way a microphone opens (§28.71), so the latch, the
   * device pick `V` and the tile's toggle cannot open two tracks at once.
   *
   * The track comes back muted; the caller enables it when the state that asked
   * for it is still the one in force. `null` means a newer open or a close
   * happened meanwhile, and that answer has already been stopped.
   */
  async function openMic(): Promise<MediaStreamTrack | null> {
    const mine = ++generation
    trace('voice: asking for the microphone')
    // Ask iOS for the shared playback-and-record session before capture, so
    // the movie keeps its level while the mic opens.
    setAudioSession('play-and-record')
    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { ...MIC_CONSTRAINTS, ...(input ? { deviceId: { exact: input } } : {}) },
      })
    } catch (error) {
      resetAudioSession()
      throw error
    }
    const track = stream.getAudioTracks()[0]
    if (!track) {
      resetAudioSession()
      throw new Error('the microphone gave no audio track')
    }
    if (stopped || mine !== generation) {
      track.stop()
      resetAudioSession()
      return null
    }
    // Setting it after capture too settles the route (WebKit bug 282939).
    setAudioSession('play-and-record')
    track.enabled = false
    mic = track
    trace('voice: microphone open')
    for (const peer of peers.values()) await peer.sender?.replaceTrack(track).catch(() => undefined)
    return track
  }

  async function hold(on: boolean) {
    if (stopped) return
    holding = on
    if (!on) {
      // §28.76: stop the track, not just mute it; a muted live mic still holds
      // iOS in call mode and degrades the movie's sound.
      releaseMic()
      status.state = 'off'
      status.error = null
      publish()
      return
    }
    try {
      const track = await openMic()
      // A newer open or a close won; that one sets the state it is in.
      if (!track) return
      if (!holding) {
        releaseMic()
        status.state = 'off'
        publish()
        return
      }
      track.enabled = true
      status.state = 'talking'
      status.error = null
    } catch (error) {
      trace(`voice: microphone refused: ${describe(error)}`)
      status.state = 'blocked'
      status.error = MIC_BLOCKED
      holding = false
      releaseMic()
    }
    publish()
  }

  /**
   * §28.71: the microphone was pointed at another device. A microphone nobody
   * wants open only remembers the choice — the next open picks it up, so a
   * switch still cannot land mid-sentence — but one that is open, or opening,
   * reopens straight away: `setInput` used to stop the track and leave the
   * sender holding a dead one, which was a tile saying "talking" over a
   * microphone that had stopped. A reopen that fails says so through §28.69's
   * blocked state, so the toggle goes back to off.
   */
  async function swapMic() {
    const wanted = holding
    releaseMic()
    if (!wanted) {
      status.state = 'off'
      status.error = null
      publish()
      return
    }
    try {
      const track = await openMic()
      // A newer pick or a close won, and it sets the state it is in.
      if (!track) return
      // The switch may have been closed while the new device was opening.
      if (!holding) {
        releaseMic()
        status.state = 'off'
        publish()
        return
      }
      track.enabled = true
      status.state = 'talking'
      status.error = null
      trace('voice: microphone switched')
    } catch (error) {
      trace(`voice: microphone switch refused: ${describe(error)}`)
      status.state = 'blocked'
      status.error = MIC_BLOCKED
      holding = false
      releaseMic()
    }
    publish()
  }

  /** §14.2: the loudest inbound audio level on one connection, 0–1. */
  async function peakLevel(pc: RTCPeerConnection): Promise<number> {
    let peak = 0
    const report = await pc.getStats().catch(() => null)
    report?.forEach((entry) => {
      const stat = entry as { type?: string; kind?: string; mediaType?: string; audioLevel?: number }
      // §28.72: Safari names the kind `mediaType` and leaves `kind` out, so
      // the ring for a talking guest never lit on a phone. Both are read.
      const kind = stat.kind ?? stat.mediaType
      if (stat.type === 'inbound-rtp' && kind === 'audio' && typeof stat.audioLevel === 'number') {
        peak = Math.max(peak, stat.audioLevel)
      }
    })
    return peak
  }

  async function sampleLevel() {
    let level = 0
    const talking: PeerId[] = []
    for (const [id, peer] of peers) {
      if (peer.pc.connectionState !== 'connected') continue
      const loudest = await peakLevel(peer.pc)
      // §28.68: per pair, so this is who is talking rather than that somebody is.
      if (loudest >= TALKING_LEVEL) talking.push(id)
      level = Math.max(level, loudest)
    }
    status.inbound = Number(level.toFixed(4))
    status.talking = talking
    countConnected()
    publish()
  }

  const levelTimer = window.setInterval(() => void sampleLevel(), LEVEL_MS)

  /**
   * §14.2: ducking listens to the same inbound level as the talking ring, but
   * only for voices this tab can hear: a muted seat or a master mute never
   * ducks. The hold counts from the last loud sample, so a gap between words
   * shorter than DUCK_HOLD_MS does not pump the movie's volume.
   */
  async function speechTick() {
    const listener = speechListener
    if (!listener || stopped || speechBusy) return
    speechBusy = true
    let loud = false
    try {
      for (const [id, peer] of peers) {
        if (peer.pc.connectionState !== 'connected') continue
        if (masterMuted || seatMuted.has(id)) continue
        if ((await peakLevel(peer.pc)) >= TALKING_LEVEL) {
          loud = true
          break
        }
      }
    } finally {
      speechBusy = false
    }
    if (speechListener !== listener || stopped) return
    if (loud) {
      lastLoudAt = Date.now()
      if (!speaking) {
        speaking = true
        listener(true)
      }
      return
    }
    if (speaking && Date.now() - lastLoudAt >= DUCK_HOLD_MS) {
      speaking = false
      listener(false)
    }
  }

  let asks = 0
  const ask = () => {
    if (stopped || role !== 'viewer') return
    // Asked for the whole minute even after the host answers: in a full room a
    // lost offer from the other guest is repaired by the next of these, and
    // every seat treats an ask it cannot use as a no-op.
    if (asks >= 20) {
      window.clearInterval(askTimer)
      return
    }
    asks += 1
    signal.send({ t: 'join', id: me, tag: 'voice' })
  }
  const askTimer = window.setInterval(ask, ASK_MS)
  ask()

  publish()

  return {
    hold(on: boolean) {
      void hold(on)
    },
    setInput(deviceId: string) {
      if (deviceId === input) return
      input = deviceId
      void swapMic()
    },
    setOutput(deviceId: string) {
      if (deviceId === output) return
      output = deviceId
      // Every element that is already playing somebody is moved, not just the
      // ones a later connection makes (§28.71).
      for (const audio of elements.values()) applyOutput(audio)
      trace(`voice: speaker ${output === '' ? 'system default' : 'changed'}`)
    },
    setVolume(percent: number) {
      const next = Math.max(0, Math.min(100, Math.round(percent)))
      if (next === voiceVolume) return
      voiceVolume = next
      for (const [id, audio] of elements) applyMix(audio, id)
      status.volume = voiceVolume
      publish()
    },
    setMuted(muted: boolean) {
      if (masterMuted === muted) return
      masterMuted = muted
      for (const [id, audio] of elements) applyMix(audio, id)
      status.muted = masterMuted
      publish()
    },
    setSeatMuted(id: PeerId, muted: boolean) {
      if (seatMuted.has(id) === muted) return
      if (muted) seatMuted.add(id)
      else seatMuted.delete(id)
      const audio = elements.get(id)
      if (audio) applyMix(audio, id)
      status.seatMuted = [...seatMuted]
      publish()
    },
    onSpeech(listener) {
      if (speechTimer !== null) window.clearInterval(speechTimer)
      speechTimer = null
      speechListener = listener
      speaking = false
      lastLoudAt = 0
      if (listener && !stopped) speechTimer = window.setInterval(() => void speechTick(), SPEECH_POLL_MS)
    },
    stop() {
      stopped = true
      document.removeEventListener('pointerdown', unlockAudio, true)
      document.removeEventListener('keydown', unlockAudio, true)
      window.clearInterval(levelTimer)
      window.clearInterval(askTimer)
      if (speechTimer !== null) window.clearInterval(speechTimer)
      speechTimer = null
      speechListener = null
      speaking = false
      lastLoudAt = 0
      for (const id of [...peers.keys()]) closePeer(id)
      for (const audio of elements.values()) {
        audio.srcObject = null
        audio.remove()
      }
      elements.clear()
      releaseMic()
      // §28.89: the teardown itself is part of the iPhone sound reset: after
      // the peers and their audio elements are gone, ask WebKit for playback
      // audio again.
      resetAudioSession()
      signal.close()
      status.state = 'off'
      status.connected = 0
      status.inbound = 0
      status.talking = []
      status.volume = 100
      status.muted = false
      status.seatMuted = []
      status.error = null
      publish()
    },
  }
}
