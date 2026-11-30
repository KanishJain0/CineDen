import {
  roomSocketUrl,
  type ChatMessage,
  type EndReason,
  type Member,
  type Role,
  type RoomEvent,
  type RoomFile,
  type RoomPing,
} from '@cineden/protocol'
import type { SignalMessage } from '@/engine/signal'

export type { ChatMessage, EndReason, Member, Role, RoomEvent, RoomFile }

/**
 * The room transport (PLAN §8, §9.2, §9.3).
 *
 * M0 met other tabs of the same browser on a `BroadcastChannel` named after the
 * room code (§28.16). M1 meets them on the room service instead, over one
 * WebSocket per tab per room; the pages above this module cannot tell the
 * difference. That socket carries everything the room says — presence, chat,
 * start/stop, and the SDP and ICE that connect the peers — because they all go
 * to the same three people.
 *
 * One tab, one socket: the room seats a socket, so a second connection for the
 * same person would be a second member. Calls for the same code share the
 * connection and are counted, which is what lets the player's signalling and
 * the lobby's presence ride the same seat.
 */

export type WireMessage = RoomEvent | SignalMessage

/**
 * Whether the room service is answering at all. Separate from what the room
 * says: a code that nobody answers and a service that cannot be reached look
 * identical from above — no host, and silence — and only this tells them apart.
 */
export type RoomLink = 'connecting' | 'open' | 'unreachable'

type Handler = (event: WireMessage) => void
type LinkHandler = (link: RoomLink) => void

type Connection = {
  socket: WebSocket | null
  open: boolean
  closed: boolean
  /** Events posted before the socket opened, in the order they were posted. */
  outbox: WireMessage[]
  handlers: Set<Handler>
  statusHandlers: Set<LinkHandler>
  link: RoomLink
  /** Set once a handshake has completed; until then a close means "unreachable". */
  reached: boolean
  refs: number
  retry: number | null
  /** Escalation to `unreachable` while a socket that had opened stays down. */
  lost: number | null
  /** A handshake that never completes is a blackholed service, not a slow one. */
  handshake: number | null
  /** When a frame last arrived. Any frame at all proves the socket is carrying. */
  lastSeen: number
  /** The liveness tick, running only while a socket is open. */
  beat: number | null
  /** The last `hello`, resent after a reconnect so the seat comes straight back. */
  hello: RoomEvent | null
}

/** A dropped socket is usually a sleeping machine or a moved network, not a gone room. */
const RETRY_MS = 1000
/**
 * How long a socket that *had* opened may stay down before the pages are told the
 * service is unreachable. Retrying under "Connecting..." forever hides an outage
 * that the room screen can name; the retry loop runs either way, so this only
 * changes what a person is told, never what the transport does.
 */
const LOST_MS = 5000
/** How long a connect may hang before it is treated as no service at all. */
const CONNECT_MS = 8000
/**
 * How often an idle socket is asked whether the service is still there. The
 * room answers `pong` itself (§28.19), so the question costs one frame each way
 * and never touches the room's traffic.
 */
const PING_MS = 4000
/**
 * No frame at all for this long is a socket that is no longer carrying
 * anything, whatever `readyState` says.
 *
 * A Wi-Fi network that vanishes, or a middlebox that drops a flow, leaves a TCP
 * socket open and silent: there is no FIN, so `close` never fires, and nothing
 * else in the transport would ever notice. Three unanswered pings is well past a
 * slow round trip and still short enough that the player can say the service is
 * unreachable before the silence is mistaken for a quiet room.
 */
const SILENCE_MS = 12000
/** The tick is finer than the ping so neither clock lands late. */
const BEAT_MS = 1000

const connections = new Map<string, Connection>()

export function roomServiceOrigin(): string {
  const configured = (import.meta.env.VITE_ROOM_ORIGIN as string | undefined)?.trim()
  if (configured) return configured
  // `vite dev` serves the page on 5173 and the room beside it on 8787; a built
  // site is served by the same Worker that owns the rooms.
  return import.meta.env.DEV ? 'http://127.0.0.1:8787' : location.origin
}

function setLink(connection: Connection, link: RoomLink): void {
  if (connection.link === link) return
  connection.link = link
  for (const handler of connection.statusHandlers) handler(link)
}

function stopBeat(connection: Connection): void {
  if (connection.beat !== null) window.clearInterval(connection.beat)
  connection.beat = null
}

/**
 * Prove an open socket is still a socket, not just an object with an `open`
 * flag. `socket.close()` on a silent one is deliberate: nothing can be sent on
 * it and nothing comes back on it, so the retry loop is the only way home, and
 * closing turns the silence into the `unreachable` a dropped connection gives.
 */
function startBeat(connection: Connection, socket: WebSocket): void {
  stopBeat(connection)
  connection.lastSeen = Date.now()
  connection.beat = window.setInterval(() => {
    if (connection.socket !== socket || socket.readyState !== WebSocket.OPEN) {
      stopBeat(connection)
      return
    }
    const quiet = Date.now() - connection.lastSeen
    if (quiet >= SILENCE_MS) {
      stopBeat(connection)
      setLink(connection, 'unreachable')
      socket.close()
      return
    }
    if (quiet >= PING_MS) {
      const ping: RoomPing = { t: 'ping', at: Date.now() }
      try {
        socket.send(JSON.stringify(ping))
      } catch {
        // A socket that cannot even be written to is closed by the browser's
        // own error path; the silence timer is the backstop.
      }
    }
  }, BEAT_MS)
}

function connect(connection: Connection, code: string): void {
  const socket = new WebSocket(roomSocketUrl(code, roomServiceOrigin()))
  connection.socket = socket
  // A port that drops the packets instead of refusing them leaves a socket in
  // CONNECTING for far longer than any page should say "Connecting..." — and
  // never a close, so the link could not report anything. Closing it here turns
  // a black hole into the same `unreachable` a refused connection gives.
  const handshake = window.setTimeout(() => {
    if (connection.socket === socket && socket.readyState === WebSocket.CONNECTING) socket.close()
  }, CONNECT_MS)
  connection.handshake = handshake

  socket.addEventListener('open', () => {
    window.clearTimeout(handshake)
    if (connection.handshake === handshake) connection.handshake = null
    connection.open = true
    connection.reached = true
    if (connection.lost !== null) window.clearTimeout(connection.lost)
    connection.lost = null
    startBeat(connection, socket)
    setLink(connection, 'open')
    if (connection.hello) socket.send(JSON.stringify(connection.hello))
    for (const event of connection.outbox.splice(0)) socket.send(JSON.stringify(event))
  })

  socket.addEventListener('message', (message) => {
    // Any frame, from any member, is proof the socket is carrying.
    connection.lastSeen = Date.now()
    if (typeof message.data !== 'string') return
    let event: unknown
    try {
      event = JSON.parse(message.data)
    } catch {
      return
    }
    if (!event || typeof event !== 'object' || typeof (event as { t?: unknown }).t !== 'string') return
    // `welcome` is the room telling this socket where it now sits; §9.3's member
    // list is informational, and the pages learn presence from `hello`/`here`.
    // `pong` is the liveness answer, already counted above; the pages have no
    // use for it.
    const type = (event as { t: string }).t
    if (type === 'welcome' || type === 'pong') return
    for (const handler of connection.handlers) handler(event as WireMessage)
  })

  socket.addEventListener('close', () => {
    window.clearTimeout(handshake)
    if (connection.handshake === handshake) connection.handshake = null
    if (connection.socket === socket) stopBeat(connection)
    connection.open = false
    connection.socket = null
    if (connection.closed) return
    // A socket that never finished its handshake means nothing is listening at
    // that origin — a stopped service, a wrong `VITE_ROOM_ORIGIN`, a blocked
    // port — which is not the same as a room whose host has gone. A socket that
    // had been open and dropped is reconnecting, and says so; only if it stays
    // down does the service itself become the answer (§28.19).
    if (!connection.reached) {
      setLink(connection, 'unreachable')
    } else {
      if (connection.link !== 'unreachable') setLink(connection, 'connecting')
      if (connection.lost === null) {
        connection.lost = window.setTimeout(() => {
          connection.lost = null
          if (!connection.closed && !connection.open) setLink(connection, 'unreachable')
        }, LOST_MS)
      }
    }
    if (connection.retry !== null) return
    connection.retry = window.setTimeout(() => {
      connection.retry = null
      if (!connection.closed) connect(connection, code)
    }, RETRY_MS)
  })

  socket.addEventListener('error', () => socket.close())
}

export function openRoom(code: string) {
  let connection = connections.get(code)
  if (!connection) {
    connection = {
      socket: null,
      open: false,
      closed: false,
      outbox: [],
      handlers: new Set(),
      statusHandlers: new Set(),
      link: 'connecting',
      reached: false,
      refs: 0,
      retry: null,
      lost: null,
      handshake: null,
      lastSeen: 0,
      beat: null,
      hello: null,
    }
    connections.set(code, connection)
    connect(connection, code)
  }
  connection.refs += 1
  const current = connection

  return {
    post(event: WireMessage) {
      if (event.t === 'hello') current.hello = event
      if (current.open && current.socket) {
        current.socket.send(JSON.stringify(event))
        return
      }
      if (!current.closed) current.outbox.push(event)
    },
    on(handler: Handler) {
      current.handlers.add(handler)
      return () => {
        current.handlers.delete(handler)
      }
    },
    /**
     * The handshake, not the room. Called immediately with where the socket
     * stands, then on every change, so a caller never has to race the connect.
     */
    onLink(handler: LinkHandler) {
      current.statusHandlers.add(handler)
      handler(current.link)
      return () => {
        current.statusHandlers.delete(handler)
      }
    },
    close() {
      current.refs -= 1
      if (current.refs > 0) return
      current.closed = true
      stopBeat(current)
      if (current.retry !== null) window.clearTimeout(current.retry)
      if (current.lost !== null) window.clearTimeout(current.lost)
      if (current.handshake !== null) window.clearTimeout(current.handshake)
      current.retry = null
      current.lost = null
      current.handshake = null
      connections.delete(code)
      current.handlers.clear()
      current.statusHandlers.clear()
      current.outbox.length = 0
      current.open = false
      current.socket?.close()
      current.socket = null
    },
  }
}

export type Room = ReturnType<typeof openRoom>
