import { PROTOCOL_VERSION, ROOM_CODE_PATTERN, ROOM_PATH } from '@cineden/protocol'
import type { Env } from './room'
import { turnServers } from './turn'

export { Room } from './room'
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

    // The relay's credentials (§10.1). Read-only and cached by the Worker, so a
    // room full of tabs costs Metered one request an hour.
    if (url.pathname === '/turn') {
      if (request.method === 'OPTIONS') {
        return new Response(null, {
          status: 204,
          headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, OPTIONS' },
        })
      }
      if (request.method !== 'GET') return new Response('method not allowed', { status: 405 })
      // The key is a Worker secret (§28.30): without one this is 204 and the tab
      // uses STUN alone, which is what a public deployment is meant to do.
      const key = url.searchParams.get('key') ?? request.headers.get('x-cineden-turn')
      return turnServers(env, key)
    }

    if (url.pathname !== ROOM_PATH) {
      return new Response('not found', { status: 404 })
    }
    if ((request.headers.get('Upgrade') ?? '').toLowerCase() !== 'websocket') {
      return new Response('expected a websocket', { status: 426 })
    }

    const code = (url.searchParams.get('code') ?? '').trim().toUpperCase()
    if (!ROOM_CODE_PATTERN.test(code)) {
      return new Response('not a room code', { status: 400 })
    }

    return env.ROOM.get(env.ROOM.idFromName(code)).fetch(request)
  },
}
