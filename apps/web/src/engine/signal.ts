import { openRoom } from '@/room/bus'

/**
 * Peer signalling (PLAN §10.1). Until M1 this was a `BroadcastChannel`, which
 * only reaches tabs of one browser; it now rides the room service's socket, so
 * an offer and its ICE candidates cross the internet like everything else the
 * room says. The spike pages (no room) keep the browser channel: they are
 * single-machine evidence, not the product (§28.8).
 */

/** One tab in a room. The host is a fixed name because viewers never address it. */
export type PeerId = string

export const HOST_ID: PeerId = 'host'

/**
 * This tab's signalling name. One per tab, shared by the file transport and the
 * voice connection (§14.1), so an offer addressed to a seat reaches both — a
 * reload makes a new name, which is what makes the host see a new peer.
 */
const SEAT_ID = crypto.randomUUID()

export function seatId(): PeerId {
  return SEAT_ID
}

/**
 * `tag` separates the handshakes that travel the same socket: absent means
 * the movie's connection, `voice` means the audio-only one (§14.1), and `cam`
 * means the optional camera (§14.3). Every message is additive, so
 * `PROTOCOL_VERSION` does not move (§9.1).
 */
export type SignalTag = 'voice' | 'cam'

export type SignalMessage =
  | { t: 'join'; id: PeerId; tag?: SignalTag }
  // `from` is what lets a seat hold more than one connection: with three people
  // the host is offered to by nobody but viewers offer to each other (§14.1), so
  // an offer has to say whose it is. Additive; PROTOCOL_VERSION does not move.
  | { t: 'offer'; to: PeerId; from: PeerId; sdp: string; tag?: SignalTag }
  | { t: 'answer'; from: PeerId; sdp: string; tag?: SignalTag }
  | { t: 'ice'; from: PeerId; candidate: RTCIceCandidateInit; tag?: SignalTag }

const SIGNAL_TYPES = new Set(['join', 'offer', 'answer', 'ice'])

const SPIKE_CHANNEL = 'cineden-spike2'

export function openSignal(onMessage: (message: SignalMessage) => void, room: string | null = null) {
  if (!room) {
    const channel = new BroadcastChannel(SPIKE_CHANNEL)
    channel.onmessage = (event: MessageEvent<SignalMessage>) => {
      const message = event.data
      if (!message || typeof message !== 'object') return
      onMessage(message)
    }
    return {
      send(message: SignalMessage) {
        channel.postMessage(message)
      },
      close() {
        channel.close()
      },
    }
  }

  // A product room carries its own code, so two rooms never see each other's
  // SDP. This is the same socket the lobby posts on: the room seats the socket,
  // so opening a second connection would seat the same person twice.
  const bus = openRoom(room)
  const off = bus.on((message) => {
    if (SIGNAL_TYPES.has(message.t)) onMessage(message as SignalMessage)
  })

  return {
    send(message: SignalMessage) {
      bus.post(message)
    },
    close() {
      off()
      bus.close()
    },
  }
}
