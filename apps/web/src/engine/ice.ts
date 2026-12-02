/**
 * The ICE servers every peer connection is created with (PLAN §10.1).
 *
 * The room service hands over the relay's credentials (`/turn`, see
 * `workers/room/src/turn.ts`), so the key stays on the Worker and a tab only
 * ever holds the ICE servers. A deployment without a TURN account answers 204
 * and this is the old STUN-only list; a relay that cannot be reached is the same
 * thing, because a movie that cannot use a relay should still start.
 */
import { ICE_SERVERS } from '@cineden/protocol'
import { roomServiceOrigin } from '@/room/bus'
import { trace } from '@/lib/trace'

export type IceServers = RTCIceServer[]

let cached: IceServers | null = null

/**
 * §22.4's forced-relay run sets this before the room mounts: with `relay`, host
 * and server-reflexive candidates are never gathered, so a connection proves
 * the relay carried it. Nothing but evidence sets it.
 */
function transportPolicy(): RTCIceTransportPolicy {
  return (window as unknown as { __cinedenForceRelay?: unknown }).__cinedenForceRelay ? 'relay' : 'all'
}

/** Every `RTCPeerConnection` in the app is created with this (§10.1). */
export async function peerConfiguration(): Promise<RTCConfiguration> {
  return { iceServers: await iceServers(), iceTransportPolicy: transportPolicy() }
}

async function iceServers(): Promise<IceServers> {
  if (cached) return cached
  try {
    // §28.30: the room service serves the relay only to a caller with its key.
    // The key exists in a development build (`VITE_TURN_KEY`, from the same value
    // as the local worker's `TURN_KEY`); a deployed bundle has none, gets 204 and
    // uses STUN alone.
    const key = import.meta.env.DEV
      ? (import.meta.env.VITE_TURN_KEY as string | undefined)?.trim()
      : undefined
    const query = key ? `?key=${encodeURIComponent(key)}` : ''
    const response = await fetch(`${roomServiceOrigin()}/turn${query}`, {
      headers: { accept: 'application/json' },
    })
    // 204: this deployment has no relay configured. Nothing to report.
    if (response.status === 204) {
      cached = ICE_SERVERS
      return cached
    }
    if (!response.ok) throw new Error(`turn ${response.status}`)
    const body: unknown = await response.json()
    if (!Array.isArray(body)) throw new Error('turn: not a list')
    const relay = body.filter((entry): entry is RTCIceServer => Boolean(entry) && typeof entry === 'object' && 'urls' in entry)
    // STUN first, then the relay: ICE prefers what is cheaper and the relay is
    // the fallback (§10.3), never the default.
    cached = [...ICE_SERVERS, ...relay]
    trace(`ice: ${ICE_SERVERS.length} stun, ${relay.length} turn entries`)
    return cached
  } catch (error) {
    // Not cached: a relay that was unreachable a moment ago may answer for the
    // next connection, and a silent fallback would hide that it never did.
    trace(`ice: relay unavailable (${error instanceof Error ? error.message : 'unknown'})`)
    return ICE_SERVERS
  }
}
