import { PROTOCOL_VERSION, ROOM_CODE_PATTERN, ROOM_PATH } from '@cineden/protocol'
import type { Env } from './room'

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
