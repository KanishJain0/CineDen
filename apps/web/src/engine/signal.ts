/**
 * M0 needs no room service (PLAN §22.4): tabs of the same origin exchange SDP
 * and ICE over a BroadcastChannel. Because a host now serves two viewers, every
 * message names who it is for: the host addresses an offer with the viewer's id,
 * and a viewer answers with its own. M1 replaces exactly this module with the
 * Durable Object relay in §8.1.
 */

/** One tab in a room. The host is a fixed name because viewers never address it. */
export type PeerId = string

export const HOST_ID: PeerId = 'host'

export type SignalMessage =
  | { t: 'join'; id: PeerId }
  | { t: 'offer'; to: PeerId; sdp: string }
  | { t: 'answer'; from: PeerId; sdp: string }
  | { t: 'ice'; from: PeerId; candidate: RTCIceCandidateInit }

const SPIKE_CHANNEL = 'cineden-spike2'

export function openSignal(onMessage: (message: SignalMessage) => void, room: string | null = null) {
  // A product room carries its own code, so two rooms in one browser never see
  // each other's SDP. The spike pages keep their single fixed channel.
  const channel = new BroadcastChannel(room ? `cineden-room-${room}-sig` : SPIKE_CHANNEL)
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
