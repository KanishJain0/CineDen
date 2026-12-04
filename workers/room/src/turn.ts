/**
 * The relay's credentials, its free tier and the code that lifts the limit
 * (PLAN §10.1, §10.3, §10.4, §28.36).
 *
 * The relay is Metered's Open Relay on the account's 20 GB/month (§28.33), and
 * it is the backup path: ICE prefers a direct pair and only uses this when the
 * two networks cannot meet (§10.3). It is also the only part of CineDen that
 * costs money per minute, so it is handed out in slices rather than to anyone
 * who asks:
 *
 * - A room code gets **one twenty-minute relay session** (§10.4), and the
 *   twenty minutes start with the first **relayed** traffic, not with the first
 *   `/turn` (§28.37). A tab asks before it connects, and at that moment nobody
 *   knows whether ICE will need the relay at all; a voice connection or a tab
 *   left open on the waiting screen must not run the movie's window down. So
 *   `/turn` answers `free` with `until: 0` (allowed, not started) and the page
 *   says `POST /turn/start` when a nominated pair is actually on the relay.
 *   The room and the viewer each do this for themselves, so a second start is
 *   the same session and gets the same end time — refusing it would break the
 *   connection the first one paid for.
 * - An address gets **three** such sessions a day (`gate.ts`), across rooms,
 *   because a room code is one button away.
 * - Everything after that needs a six-digit code from the owner's
 *   authenticator app (§28.36). The code is checked here, and what comes back
 *   is a token, not a credential: `relayFor` accepts the token while it lasts
 *   and skips the ledger.
 *
 * What this cannot do, stated plainly: the credential is the **account's**,
 * not the session's. Metered issues it once and it never expires, so a person
 * who lifts it out of a page can relay outside CineDen and no ledger here sees
 * it. The limit stops everyone playing by the rules; it is not a wall against
 * someone who has opened the developer tools.
 *
 * Why no expiry to hand out ourselves: Metered's credential API lives on the
 * account's own host (`cine_den.metered.live`), an underscore host a Worker's
 * `fetch` cannot resolve — 530 from Cloudflare's edge (§28.21). So the room
 * service serves the credential the account issued, and the twenty minutes are
 * kept by this ledger and by the page, which stops the movie when they end.
 */
import { freeWindow, type Claim } from './gate'
import { verifyTotp } from './totp'

export type TurnEnv = {
  /** `stun:…,turn:…,turns:…` — the account's ICE URLs (§10.1). */
  TURN_URLS?: string
  /** Worker secrets: the credential the account issued. */
  TURN_USERNAME?: string
  TURN_CREDENTIAL?: string
  /** Worker secrets: base32 secrets for the six-digit codes, current and next. */
  TURN_UNLOCK?: string
  TURN_UNLOCK_BACKUP?: string
  /** The free-relay ledger (§10.4). */
  GATE?: DurableObjectNamespace
  /** §28.39: a `wrangler dev` run may shorten the twenty minutes, never lengthen. */
  FREE_RELAY_MS?: string
}

export type IceServer = { urls: string; username?: string; credential?: string }

/** CORS: a plain GET is a simple request, and the origin is all a tab needs. */
export const CORS = { 'Access-Control-Allow-Origin': '*' } as const
const NO_STORE = { ...CORS, 'Cache-Control': 'no-store' } as const

/** A code is good for a movie night, not forever. */
const TOKEN_MS = 12 * 60 * 60 * 1000
const TOKEN_PREFIX = 'cineden-relay'

export function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: NO_STORE })
}

/** 204: this deployment has no relay, or the room's session was refused. */
export function noRelay(): Response {
  return new Response(null, { status: 204, headers: NO_STORE })
}

/**
 * What a tab is given: the ICE servers, and which kind of session it is.
 *
 * - `free` — a ledger session, ending at `until` (epoch ms). `0` means the room
 *   may relay but its twenty minutes start with the first relayed byte.
 * - `unlocked` — a code was entered; no `until`, the limit is lifted.
 * - `refused` — the room or the address has spent its free sessions; the tab
 *   is told why so the panel can say which.
 */
export async function relayFor(env: TurnEnv, room: string, token: string | null, ip: string): Promise<Response> {
  const servers = parse(env)
  // No relay configured at all: 204, and the tab uses STUN and says nothing.
  if (servers.length === 0) return noRelay()

  if (await validToken(env, room, token)) return json({ relay: 'unlocked', servers })

  const claim = await claimFor(env, room, ip)
  // A ledger that cannot answer is not a ledger: refusing keeps the allowance
  // from being spent by a deployment whose counter is down.
  if (!claim) return json({ relay: 'refused', reason: 'gate' }, 503)
  if (!claim.grant) return json({ relay: 'refused', reason: claim.reason ?? 'room' }, 403)
  return json({ relay: 'free', servers, until: claim.until ?? 0 })
}

/**
 * §28.37: the movie is going through the relay, so its twenty minutes start
 * now. Idempotent: the answer is the end time the room already has, or a fresh
 * one if this is the first relayed connection in it.
 */
export async function startClock(env: TurnEnv, room: string, ip: string): Promise<Response> {
  if (!env.GATE) return json({ relay: 'refused', reason: 'gate' }, 503)
  const started = await startFor(env, room, ip)
  if (!started) return json({ relay: 'refused', reason: 'gate' }, 503)
  if (!started.grant) return json({ relay: 'refused', reason: started.reason ?? 'room' }, 403)
  return json({ relay: 'free', until: started.until })
}

/**
 * Check a six-digit code for `room` and answer with a token the tab sends back
 * on every `/turn`. Attempts are counted per address, so a code that is not
 * being typed correctly stays a six-digit problem rather than a public one.
 */
export async function unlockWith(env: TurnEnv, room: string, code: string, ip: string): Promise<Response> {
  const secrets = [env.TURN_UNLOCK, env.TURN_UNLOCK_BACKUP]
    .map((value) => (value ?? '').trim())
    .filter((value): value is string => value !== '')
  // No secret on this deployment: there is nothing to unlock with, and saying
  // so is not "wrong code".
  if (secrets.length === 0) return json({ error: 'not configured' }, 503)

  const allowed = await attempt(env, ip)
  if (!allowed) return json({ error: 'too many attempts' }, 429)

  for (const secret of secrets) {
    if (await verifyTotp(secret, code)) {
      const expiresAt = Date.now() + TOKEN_MS
      const token = await sign(room, expiresAt, secret)
      if (token) return json({ token, expiresAt })
    }
  }
  // One answer for "wrong code": which secret was tried is not the caller's.
  return json({ error: 'wrong code' }, 401)
}

async function claimFor(env: TurnEnv, room: string, ip: string): Promise<Claim | null> {
  if (!env.GATE) return null
  try {
    const response = await env.GATE.get(env.GATE.idFromName('relay')).fetch('https://gate/claim', {
      method: 'POST',
      body: JSON.stringify({ op: 'claim', room, ip }),
    })
    if (!response.ok) return null
    const body = (await response.json()) as Claim
    return typeof body?.grant === 'boolean' ? body : null
  } catch {
    return null
  }
}

async function startFor(env: TurnEnv, room: string, ip: string): Promise<Claim | null> {
  if (!env.GATE) return null
  try {
    const response = await env.GATE.get(env.GATE.idFromName('relay')).fetch('https://gate/start', {
      method: 'POST',
      body: JSON.stringify({ op: 'start', room, ip, window: freeWindow(env) }),
    })
    if (!response.ok) return null
    const body = (await response.json()) as Claim
    return typeof body?.grant === 'boolean' ? body : null
  } catch {
    return null
  }
}

async function attempt(env: TurnEnv, ip: string): Promise<boolean> {
  // Without a ledger there is nothing to count against, and no relay either:
  // `relayFor` refuses the same deployment.
  if (!env.GATE) return true
  try {
    const response = await env.GATE.get(env.GATE.idFromName('relay')).fetch('https://gate/attempt', {
      method: 'POST',
      body: JSON.stringify({ op: 'attempt', ip }),
    })
    if (!response.ok) return false
    const body = (await response.json()) as { grant?: boolean }
    return body?.grant === true
  } catch {
    return false
  }
}

/** `v1.<expiresAt>.<signature>`: the room and the end time, signed. */
async function sign(room: string, expiresAt: number, secret: string): Promise<string | null> {
  const key = await hmacKey(secret)
  if (!key) return null
  const message = new TextEncoder().encode(`${TOKEN_PREFIX}:${room}:${expiresAt}`)
  const signature = new Uint8Array(await crypto.subtle.sign('HMAC', key, message))
  return `v1.${expiresAt}.${base64url(signature)}`
}

/**
 * A token is only good for the room it was issued for and only until it
 * expires, and the signature is checked before either is trusted. Both secrets
 * are tried so a rotated code keeps the token it already handed out.
 */
async function validToken(env: TurnEnv, room: string, token: string | null): Promise<boolean> {
  if (!token) return false
  const parts = token.split('.')
  if (parts.length !== 3 || parts[0] !== 'v1') return false
  const expiresAt = Number(parts[1])
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) return false
  const signature = parts[2] ? fromBase64url(parts[2]) : null
  if (!signature) return false
  const message = new TextEncoder().encode(`${TOKEN_PREFIX}:${room}:${expiresAt}`)
  for (const raw of [env.TURN_UNLOCK, env.TURN_UNLOCK_BACKUP]) {
    const secret = (raw ?? '').trim()
    if (!secret) continue
    const key = await hmacKey(secret)
    if (!key) continue
    if (await crypto.subtle.verify('HMAC', key, signature, message)) return true
  }
  return false
}

async function hmacKey(secret: string): Promise<CryptoKey | null> {
  try {
    return await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [
      'sign',
      'verify',
    ])
  } catch {
    return null
  }
}

function base64url(bytes: Uint8Array): string {
  let text = ''
  for (const byte of bytes) text += String.fromCharCode(byte)
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function fromBase64url(text: string): Uint8Array | null {
  try {
    const padded = text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4)
    const binary = atob(padded)
    const bytes = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
    return bytes
  } catch {
    return null
  }
}


/**
 * The list a tab is given. STUN needs no account; every TURN entry needs both
 * halves of the credential, and a half-configured deployment is no relay at all
 * rather than a list the browser would silently ignore.
 */
function parse(env: TurnEnv): IceServer[] {
  const username = (env.TURN_USERNAME ?? '').trim()
  const credential = (env.TURN_CREDENTIAL ?? '').trim()
  const servers: IceServer[] = []

  for (const raw of (env.TURN_URLS ?? '').split(',')) {
    const urls = raw.trim()
    const scheme = urls.toLowerCase()
    // Nothing but the three ICE schemes, so a typo cannot become a request for
    // something else when the browser is handed this list.
    if (scheme.startsWith('stun:')) {
      servers.push({ urls })
      continue
    }
    if (!scheme.startsWith('turn:') && !scheme.startsWith('turns:')) continue
    if (!username || !credential) return []
    servers.push({ urls, username, credential })
  }

  return servers
}
