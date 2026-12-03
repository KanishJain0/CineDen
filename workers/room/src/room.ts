import {
  CHAT_LIMIT,
  PROTOCOL_VERSION,
  ROOM_ALARM_MS,
  ROOM_CHAT_MAX,
  ROOM_FRAME_MAX,
  ROOM_NAME_MAX,
  ROOM_STALE_MS,
  SIGNAL_LIMIT,
  TYPING_LIMIT,
  VIEWER_CAPACITY,
  type Member,
  type Role,
  type RoomEvent,
  type RoomFile,
  type RoomMessage,
  type Welcome,
} from '@cineden/protocol'

/**
 * One room (PLAN §8). The members, their names and the chat exist only in this
 * object's memory; the only thing ever written to storage is the janitor's
 * alarm timestamp (§8.3). A Durable Object restart ends the session, which is
 * what rooms are: temporary (RULES A4).
 *
 * The object answers `hello`, `bye`, `chat` and `typing` itself — capacity,
 * presence and the §8.5 rate limits live here so two tabs cannot race for the
 * third seat — and relays every other frame to the room's other sockets, which
 * is how SDP, ICE and the pages' own start/pause notices travel (§28.19).
 */

type Seat = { id: string; name: string; role: Role; lastSeen: number; socket: WebSocket | null }

type Session = {
  /** Set once the socket has been given a seat; until then it may only probe. */
  seat: Seat | null
  chatAt: number[]
  typingAt: number
  signalAt: number[]
}

/** The signalling frames §8.5 counts; room decisions are not spam. */
const SIGNAL_TYPES = new Set(['join', 'offer', 'answer', 'ice'])

export type Env = {
  ROOM: DurableObjectNamespace
  /** §10.4/§28.36: the free-relay ledger, one object for every room. */
  GATE?: DurableObjectNamespace
  /** The relay's ICE URLs, comma separated; a Worker var, not a secret (§10.1). */
  TURN_URLS?: string
  /** The relay credential the account issued; Worker secrets, never in the bundle (§10.1). */
  TURN_USERNAME?: string
  TURN_CREDENTIAL?: string
  /** §28.36: base32 secrets for the six-digit unlock codes, current and next. */
  TURN_UNLOCK?: string
  TURN_UNLOCK_BACKUP?: string
}

export class Room {
  private readonly sessions = new Map<WebSocket, Session>()
  /** Seats by member id. Presence is a heartbeat's `lastSeen` (§8.4). */
  private readonly seats = new Map<string, Seat>()

  constructor(
    private readonly state: DurableObjectState,
    private readonly env: Env,
  ) {}

  async fetch(request: Request): Promise<Response> {
    if ((request.headers.get('Upgrade') ?? '').toLowerCase() !== 'websocket') {
      return new Response('expected a websocket', { status: 426 })
    }
    const code = (new URL(request.url).searchParams.get('code') ?? '').trim().toUpperCase()

    const pair = new WebSocketPair()
    const client = pair[0]
    const server = pair[1]
    server.accept()
    this.sessions.set(server, { seat: null, chatAt: [], typingAt: 0, signalAt: [] })

    server.addEventListener('message', (event) => {
      this.onMessage(server, code, event.data)
    })
    server.addEventListener('close', () => this.drop(server))
    server.addEventListener('error', () => this.drop(server))

    await this.schedule()
    return new Response(null, { status: 101, webSocket: client })
  }

  /** §8.4: on fire, sweep the stale seats; with nobody left, forget the room. */
  async alarm(): Promise<void> {
    const now = Date.now()
    for (const seat of [...this.seats.values()]) {
      if (now - seat.lastSeen <= ROOM_STALE_MS) continue
      this.seats.delete(seat.id)
      this.broadcast({ t: 'bye', id: seat.id, name: seat.name, role: seat.role }, null)
    }
    if (this.seats.size === 0) {
      await this.state.storage.deleteAll()
      return
    }
    await this.schedule()
  }

  /**
   * Keep the janitor one minute ahead. A heartbeat arrives every 4s and there is
   * no reason to write a timestamp for each one: a pending alarm is already the
   * next sweep, so only set one when none is waiting.
   */
  private async schedule(): Promise<void> {
    if ((await this.state.storage.getAlarm()) !== null) return
    await this.state.storage.setAlarm(Date.now() + ROOM_ALARM_MS)
  }

  private onMessage(socket: WebSocket, code: string, raw: unknown): void {
    if (typeof raw !== 'string' || raw.length > ROOM_FRAME_MAX) return
    let message: Record<string, unknown>
    try {
      const parsed: unknown = JSON.parse(raw)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return
      message = parsed as Record<string, unknown>
    } catch {
      return
    }
    if (typeof message.t !== 'string') return

    const session = this.sessions.get(socket)
    if (!session) return

    switch (message.t) {
      case 'hello':
        this.hello(socket, session, code, message)
        return
      case 'ping':
        // Answered before any seat exists: a prober or a refused guest still
        // needs to know the service is there, and a `pong` tells it nothing
        // about the room. The page's liveness watchdog is what asks (§28.19).
        this.send(socket, { t: 'pong', at: number(message.at) })
        return
      case 'bye':
        this.bye(socket, session, message)
        return
      case 'probe': {
        // A closed door with a light on: the room answers whether a host is
        // seated, and the prober stays unseated — no phantom member appears on
        // the sofa, and an unseated socket hears nothing else (see `broadcast`).
        const host = [...this.seats.values()].find((seat) => seat.role === 'host')
        if (host) this.send(socket, { t: 'here', id: host.id, name: host.name, role: host.role })
        return
      }
      case 'chat':
        this.chat(socket, session, message)
        return
      case 'typing':
        this.typing(socket, session, message)
        return
      default: {
        if (!session.seat) return
        if (SIGNAL_TYPES.has(message.t) && !this.allow(session.signalAt, SIGNAL_LIMIT)) return
        this.broadcast(message as unknown as RoomEvent, socket)
      }
    }
  }

  private hello(socket: WebSocket, session: Session, code: string, message: Record<string, unknown>): void {
    const id = text(message.id, 64)
    const name = text(message.name, ROOM_NAME_MAX)
    const role = message.role === 'host' || message.role === 'viewer' ? message.role : null
    if (!id || !name || !role) return

    const existing = this.seats.get(id)

    // §15.3: three people, host included. Refused before the seat exists, so
    // the sofa never announces someone the room is about to turn away.
    if (!existing && role === 'viewer' && this.viewerCount() >= VIEWER_CAPACITY) {
      this.send(socket, { t: 'full', id })
      return
    }

    // A host that reloads comes back with a new id (§28.15): its old seat would
    // otherwise hold the room for 90s, so a new host replaces a *stale* one. A
    // host whose socket is still open is not stale — without this check any
    // guest could take the room by announcing itself as the host, and the
    // reload case is already covered because a reload closes its old socket
    // first.
    if (!existing && role === 'host') {
      const live = [...this.seats.values()].find(
        (seat) => seat.role === 'host' && seat.socket !== null && this.sessions.has(seat.socket),
      )
      if (live) return
      for (const seat of [...this.seats.values()]) {
        if (seat.role === 'host') this.seats.delete(seat.id)
      }
    }

    const seat: Seat = existing ?? { id, name, role, lastSeen: 0, socket: null }
    seat.name = name
    seat.role = role
    seat.lastSeen = Date.now()
    seat.socket = socket
    this.seats.set(id, seat)
    session.seat = seat
    // The janitor only has work while somebody is seated: a room holding nothing
    // but an unseated socket (the "this room is full" tab) must not wake a
    // Durable Object every minute for as long as that socket stays open.
    void this.schedule()

    if (!existing) {
      const welcome: Welcome = { t: 'welcome', you: id, code, members: this.members(), protocol: PROTOCOL_VERSION }
      this.send(socket, welcome)
    }
    this.broadcast({ t: 'hello', id, name, role, file: fileOf(message.file) }, socket)
  }

  private bye(socket: WebSocket, session: Session, message: Record<string, unknown>): void {
    const seat = session.seat
    if (!seat) return
    if (typeof message.id === 'string' && message.id !== seat.id) return
    // The seat may have moved to a newer socket (a reconnect that raced the old
    // socket's goodbye). That socket owns the seat now; this one cannot end it.
    if (seat.socket !== socket) return
    session.seat = null
    seat.socket = null
    if (this.seats.get(seat.id) !== seat) return
    this.seats.delete(seat.id)
    this.broadcast({ t: 'bye', id: seat.id, name: seat.name, role: seat.role }, socket)
  }

  private chat(socket: WebSocket, session: Session, message: Record<string, unknown>): void {
    const seat = session.seat
    if (!seat || seat.socket !== socket) return
    if (!this.allow(session.chatAt, CHAT_LIMIT)) return
    const body = text(message.text, ROOM_CHAT_MAX)
    if (!body) return
    // The name on a message is the seat's, never the sender's claim (§8.2).
    this.broadcast(
      { t: 'chat', id: crypto.randomUUID(), from: seat.name, at: number(message.at), text: body, sentAt: Date.now() },
      socket,
    )
  }

  private typing(socket: WebSocket, session: Session, message: Record<string, unknown>): void {
    const seat = session.seat
    if (!seat || seat.socket !== socket) return
    const now = Date.now()
    if (now - session.typingAt < TYPING_LIMIT.windowMs) return
    session.typingAt = now
    const until = number(message.until)
    this.broadcast({ t: 'typing', id: seat.id, from: seat.name, until: until > now ? until : now + 4000 }, socket)
  }

  private drop(socket: WebSocket): void {
    const session = this.sessions.get(socket)
    if (!session) return
    this.sessions.delete(socket)
    const seat = session.seat
    if (seat && seat.socket === socket && this.seats.get(seat.id) === seat) {
      seat.socket = null
      this.seats.delete(seat.id)
      this.broadcast({ t: 'bye', id: seat.id, name: seat.name, role: seat.role }, socket)
    }
    void this.schedule()
  }

  private allow(times: number[], limit: { count: number; windowMs: number }): boolean {
    const now = Date.now()
    while (times.length > 0 && now - (times[0] ?? 0) >= limit.windowMs) times.shift()
    if (times.length >= limit.count) return false
    times.push(now)
    return true
  }

  private viewerCount(): number {
    let count = 0
    for (const seat of this.seats.values()) if (seat.role === 'viewer') count += 1
    return count
  }

  private members(): Member[] {
    return [...this.seats.values()].map((seat) => ({ id: seat.id, name: seat.name, role: seat.role, seen: seat.lastSeen }))
  }

  private send(socket: WebSocket, message: RoomMessage | RoomEvent): void {
    try {
      socket.send(JSON.stringify(message))
    } catch {
      // A socket that has already gone is not an error worth reporting: `close`
      // is what clears its seat.
    }
  }

  /**
   * Only a seated socket hears the room. A connection that asked to join and was
   * turned away — or one that has only probed — stays open and hears nothing,
   * so a refused fourth person cannot read the chat by keeping its socket.
   */
  private broadcast(message: RoomMessage | RoomEvent, except: WebSocket | null): void {
    for (const [socket, session] of this.sessions) {
      if (socket === except || session.seat === null) continue
      this.send(socket, message)
    }
  }
}

function text(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > max) return null
  return trimmed
}

function number(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function fileOf(value: unknown): RoomFile | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  const name = text(raw.name, 512)
  const size = typeof raw.size === 'number' && Number.isFinite(raw.size) && raw.size >= 0 ? raw.size : null
  const mime = text(raw.mime, 128)
  if (!name || size === null || !mime) return null
  return { name, size, mime }
}
