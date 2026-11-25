/**
 * M0 needs no room service (PLAN §22.4): two tabs of the same origin exchange
 * SDP and ICE over a BroadcastChannel. M1 replaces exactly this module with the
 * Durable Object relay in §8.1.
 */

export type Role = 'host' | 'viewer'

export type SignalMessage =
  | { t: 'join'; role: Role }
  | { t: 'offer'; sdp: string }
  | { t: 'answer'; sdp: string }
  | { t: 'ice'; from: Role; candidate: RTCIceCandidateInit }

const CHANNEL = 'cineden-spike2'

export function openSignal(role: Role, onMessage: (message: SignalMessage) => void) {
  const channel = new BroadcastChannel(CHANNEL)
  channel.onmessage = (event: MessageEvent<SignalMessage>) => {
    const message = event.data
    if (!message || typeof message !== 'object') return
    if ('from' in message && message.from === role) return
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
