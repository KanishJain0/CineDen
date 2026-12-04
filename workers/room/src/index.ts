import { PROTOCOL_VERSION, ROOM_CODE_PATTERN, ROOM_PATH } from '@cineden/protocol'
import type { Env } from './room'
import { json, relayFor, startClock, unlockWith } from './turn'

export { Room } from './room'
export { RelayGate } from './gate'
export type { Env } from './room'

/**
 * The room service's front door (PLAN §8). One Durable Object per room code;
 * the Worker itself holds no state, so a code that nobody is using costs
 * nothing until someone opens it.
 */
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)

    if (url.pathname === '/health') {
      return Response.json({ ok: true, protocol: PROTOCOL_VERSION })
    }

    // §28.37: the relayed traffic exists now, so the room's twenty minutes
    // start with it. The page sends this once a nominated pair is on the relay;
    // a room that never relays is never charged a session for trying.
    if (url.pathname === '/turn/start') {
      if (request.method === 'OPTIONS') return preflight()
      if (request.method !== 'POST') return new Response('method not allowed', { status: 405 })
      const text = await request.text()
      if (text.length > 512) return json({ error: 'bad request' }, 400)
      let body: Record<string, unknown> = {}
      try {
        const parsed: unknown = JSON.parse(text)
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) body = parsed as Record<string, unknown>
      } catch {
        return json({ error: 'bad request' }, 400)
      }
      const room = roomCode(typeof body.room === 'string' ? body.room : null)
      if (!room) return json({ error: 'not a room code' }, 400)
      return startClock(env, room, clientIp(request))
    }

    // §10.4/§28.36: the relay's credentials, per room and measured. The room
    // code is the invitation, so it is the unit a free session is counted in.
    if (url.pathname === '/turn') {
      if (request.method === 'OPTIONS') return preflight()
      if (request.method !== 'GET') return new Response('method not allowed', { status: 405 })
      const room = roomCode(url.searchParams.get('room'))
      if (!room) return new Response('not a room code', { status: 400 })
      return relayFor(env, room, url.searchParams.get('token'), clientIp(request))
    }

    // §28.36: a six-digit code from the owner's authenticator app, and a token
    // that lifts the twenty-minute limit for the room it was issued for.
    if (url.pathname === '/unlock') {
      if (request.method === 'OPTIONS') return preflight()
      if (request.method !== 'POST') return new Response('method not allowed', { status: 405 })
      const text = await request.text()
      // A code and a room code are a few dozen bytes; anything larger is not a
      // tab typing six digits.
      if (text.length > 512) return json({ error: 'bad request' }, 400)
      let body: Record<string, unknown> = {}
      try {
        const parsed: unknown = JSON.parse(text)
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) body = parsed as Record<string, unknown>
      } catch {
        return json({ error: 'bad request' }, 400)
      }
      const room = roomCode(typeof body.room === 'string' ? body.room : null)
      if (!room) return json({ error: 'not a room code' }, 400)
      return unlockWith(env, room, typeof body.code === 'string' ? body.code : '', clientIp(request))
    }

    if (url.pathname !== ROOM_PATH) {
      return new Response('not found', { status: 404 })
    }
    if ((request.headers.get('Upgrade') ?? '').toLowerCase() !== 'websocket') {
      return new Response('expected a websocket', { status: 426 })
    }

    const code = roomCode(url.searchParams.get('code'))
    if (!code) {
      return new Response('not a room code', { status: 400 })
    }

    return env.ROOM.get(env.ROOM.idFromName(code)).fetch(request)
  },
}

/**
 * §8's codes are the only thing accepted here: uppercased, matched against the
 * pattern, and never passed through as given.
 */
function roomCode(raw: string | null): string | null {
  const code = (raw ?? '').trim().toUpperCase()
  return ROOM_CODE_PATTERN.test(code) ? code : null
}

/**
 * §28.36: the ledger counts an address, not a tab. Cloudflare puts the client's
 * address here; a local `wrangler dev` has none, and `local` is one address,
 * which is exactly what a single machine is.
 */
function clientIp(request: Request): string {
  return (request.headers.get('CF-Connecting-IP') ?? '').trim() || 'local'
}

function preflight(): Response {
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'content-type',
      'Access-Control-Max-Age': '86400',
    },
  })
}
