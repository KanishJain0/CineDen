/**
 * The ICE servers every peer connection is created with (PLAN §10.1, §10.3,
 * §10.4).
 *
 * The relay is a backup that costs the account's allowance, so it is asked for
 * per room and only when a connection is being made: the room service answers
 * `/turn` with the credential, a free window, or a refusal, and this module
 * remembers which so the panel can say it (§28.36). A deployment without a
 * relay answers 204, and a relay that cannot be reached is the same thing,
 * because a movie that cannot use a relay should still start.
 *
 * STUN is always first: ICE prefers a direct pair and only falls back to the
 * relay when the two networks cannot meet, which is the "try without it first"
 * rule in practice — a person whose network does not need the relay never
 * spends a byte of it.
 */
import { ICE_SERVERS } from '@cineden/protocol'
import { roomServiceOrigin } from '@/room/bus'
import { trace } from '@/lib/trace'

export type IceServers = RTCIceServer[]

/**
 * What the room service said about this room's relay:
 *
 * - `unavailable` — no relay configured, or the answer could not be read.
 * - `free` — a ledger session, ending at `until` (epoch ms).
 * - `unlocked` — a six-digit code was accepted; no time limit.
 * - `refused` — this room or this address has spent its free sessions.
 */
export type RelayAccess =
  | { kind: 'unavailable' }
  | { kind: 'free'; until: number }
  | { kind: 'unlocked' }
  | { kind: 'refused'; reason: 'room' | 'ip' | 'gate' }

let access: RelayAccess = { kind: 'unavailable' }
let cached: IceServers | null = null
let currentRoom: string | null = null

/** Per room, so a code entered for one room cannot lift another's limit. */
const TOKEN_PREFIX = 'cineden.relay.token.'

/** §10.4: the room a connection belongs to; the relay is counted in rooms. */
export function setRelayRoom(code: string): void {
  if (currentRoom === code) return
  currentRoom = code
  cached = null
  access = { kind: 'unavailable' }
}

/** What the last `/turn` said. Read by the budget so the panel can explain it. */
export function relayAccess(): RelayAccess {
  return access
}

/** Forget the cached answer, so the next connection asks again. */
export function refreshRelay(): void {
  cached = null
  access = { kind: 'unavailable' }
}

function tokenFor(room: string): string | null {
  try {
    return window.sessionStorage.getItem(TOKEN_PREFIX + room)
  } catch {
    return null
  }
}

/**
 * Try a six-digit code for this room. Success stores the token the room service
 * signed and forgets the cached refusal, so the next connection can relay.
 */
export async function unlockRelay(code: string): Promise<'ok' | 'wrong' | 'limited' | 'unavailable'> {
  const room = currentRoom
  if (!room) return 'unavailable'
  try {
    const response = await fetch(`${roomServiceOrigin()}/unlock`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ room, code }),
    })
    if (response.ok) {
      const body = (await response.json()) as { token?: unknown }
      if (typeof body?.token !== 'string') return 'unavailable'
      window.sessionStorage.setItem(TOKEN_PREFIX + room, body.token)
      refreshRelay()
      return 'ok'
    }
    if (response.status === 429) return 'limited'
    if (response.status === 401) return 'wrong'
    return 'unavailable'
  } catch {
    return 'unavailable'
  }
}

/**
 * §28.37: the relay is carrying this connection, so the room's twenty minutes
 * start now. Called by the relay budget on every tick until the room service
 * answers with an end time, so a request that failed while the network was
 * still settling is simply asked again.
 */
export async function startRelayClock(): Promise<void> {
  const room = currentRoom
  if (!room) return
  try {
    const response = await fetch(`${roomServiceOrigin()}/turn/start`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ room }),
    })
    if (response.status === 204) return
    const body = (await response.json().catch(() => null)) as {
      relay?: unknown
      reason?: unknown
      until?: unknown
    } | null
    if (response.ok && body?.relay === 'free') {
      const until = Number(body.until)
      if (Number.isFinite(until) && until > 0) {
        access = { kind: 'free', until }
        trace('ice: relay clock started')
        return
      }
    }
    if (response.status === 403) {
      const reason = body?.reason === 'ip' || body?.reason === 'gate' ? body.reason : 'room'
      access = { kind: 'refused', reason }
      trace(`ice: relay clock refused (${reason})`)
      return
    }
    trace(`ice: relay clock ${response.status}`)
  } catch (error) {
    trace(`ice: relay clock unavailable (${error instanceof Error ? error.message : 'unknown'})`)
  }
}

/** §22.4's forced-relay run sets this before the room mounts. */
function transportPolicy(): RTCIceTransportPolicy {
  return (window as unknown as { __cinedenForceRelay?: unknown }).__cinedenForceRelay ? 'relay' : 'all'
}

/**
 * Every `RTCPeerConnection` in the app is created with this (§10.1).
 *
 * §28.72: `relay: false` asks for a connection that may not use the paid
 * relay. Voice and the camera pass it: they are optional extras, and every
 * connection that carries the relay in its ICE list makes the browser gather a
 * relay candidate — an allocation the provider meters — even when the two ends
 * then find each other directly. Only the movie's connections ask for it, so
 * the one path that must work is the only one that touches the allowance.
 */
export async function peerConfiguration({ relay = true }: { relay?: boolean } = {}): Promise<RTCConfiguration> {
  return { iceServers: await iceServers(relay), iceTransportPolicy: transportPolicy() }
}

async function iceServers(withRelay = true): Promise<IceServers> {
  // §28.72: no relay for this connection, and nothing to ask the room about.
  // A run forced onto the relay (§22.4) keeps it, or voice and the camera would
  // have no path at all in the one run that is all path.
  if (!withRelay && transportPolicy() !== 'relay') return ICE_SERVERS
  // A window that ended while this page held the answer is not an answer. A
  // reused expiry would make the next connection stop the movie the moment it
  // started; asking again is what tells the page the room has spent its
  // session, and what turns the relay off for the connection after it.
  if (cached && !(access.kind === 'free' && access.until > 0 && Date.now() >= access.until)) return cached
  if (access.kind === 'free' && access.until > 0) trace('ice: free relay window ended, asking again')
  cached = null
  const room = currentRoom
  // No room yet: there is nothing a relay session could be counted against.
  if (!room) {
    access = { kind: 'unavailable' }
    return ICE_SERVERS
  }
  try {
    const token = tokenFor(room)
    const query = `room=${encodeURIComponent(room)}${token ? `&token=${encodeURIComponent(token)}` : ''}`
    const response = await fetch(`${roomServiceOrigin()}/turn?${query}`, {
      headers: { accept: 'application/json' },
    })
    // 204: this deployment has no relay configured. Nothing to report.
    if (response.status === 204) {
      access = { kind: 'unavailable' }
      cached = ICE_SERVERS
      return cached
    }
    if (response.status === 403) {
      const refusal = (await response.json().catch(() => null)) as { reason?: string } | null
      const reason = refusal?.reason === 'ip' || refusal?.reason === 'gate' ? refusal.reason : 'room'
      access = { kind: 'refused', reason }
      cached = ICE_SERVERS
      trace(`ice: relay refused (${reason})`)
      return cached
    }
    if (!response.ok) throw new Error(`turn ${response.status}`)
    const body = (await response.json()) as { relay?: unknown; servers?: unknown; until?: unknown }
    if (!Array.isArray(body?.servers)) throw new Error('turn: not a list')
    const relay = body.servers.filter(
      (entry): entry is RTCIceServer => Boolean(entry) && typeof entry === 'object' && 'urls' in entry,
    )
    const until = Number(body.until)
    access =
      body.relay === 'unlocked'
        ? { kind: 'unlocked' }
        : body.relay === 'free' && Number.isFinite(until)
          ? { kind: 'free', until }
          : { kind: 'unavailable' }
    // STUN first, then the relay: ICE prefers what is cheaper and the relay is
    // the fallback (§10.3), never the default.
    cached = [...ICE_SERVERS, ...relay]
    trace(`ice: ${ICE_SERVERS.length} stun, ${relay.length} turn entries, ${access.kind}`)
    return cached
  } catch (error) {
    // Not cached: a relay that was unreachable a moment ago may answer for the
    // next connection, and a silent fallback would hide that it never did.
    trace(`ice: relay unavailable (${error instanceof Error ? error.message : 'unknown'})`)
    return ICE_SERVERS
  }
}
