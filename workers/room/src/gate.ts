/**
 * The free-relay ledger (PLAN §10.4, §28.36).
 *
 * The relay is a backup path that costs the account's 20 GB, so it is handed
 * out in measured slices: one twenty-minute session per room code, and at most
 * three such sessions per visitor IP per day. A session starts with the first
 * relayed byte, not with the first `/turn`: a voice connection or a tab left
 * open on the waiting screen must not run the movie's twenty minutes down
 * before the movie ever takes the paid path (§28.37). Without the per-IP part a room
 * code is a reroll button — leave, make a new code, get another twenty minutes
 * — and the allowance would go to whoever presses the button most.
 *
 * One object holds every counter (`idFromName('relay')`), because the point of
 * the per-IP number is to span rooms: three rooms in one evening are still
 * three sessions from one address. The numbers are a few bytes each and a room
 * code stops mattering when it expires, so there is no sweep — a stale key is
 * a key nobody asks about again.
 *
 * This is not a wall against a determined person. The credential is the
 * account's, not the session's (§28.36): someone who lifts it out of a page can
 * relay outside CineDen, and no ledger here can see that. What this does make
 * real is the rule for everyone playing by the rules: when the twenty minutes
 * are up, the room service stops answering with a relay, and a reload asks the
 * same question and gets the same no.
 */

/** §10.4: a free relay session is twenty minutes of movie. */
export const FREE_RELAY_MS = 20 * 60 * 1000

/**
 * The window a `wrangler dev` run may shorten, never lengthen (§28.39).
 *
 * Twenty minutes is impossible to watch end to end on every change, and the
 * rule that matters — an ended window is refused, not restarted — is the same
 * arithmetic two seconds or twenty minutes in. Only a shorter value is
 * accepted and only the deployment's own operator can set the var, so the
 * twenty minutes remain the ceiling everywhere the public worker runs.
 *
 * Read in the Worker, not here: a Durable Object's `env` in local `wrangler
 * dev` did not carry the var (§28.39), so the ceiling travels with the request
 * instead and `span` treats anything out of bounds as the real twenty minutes.
 */
export function freeWindow(env: { FREE_RELAY_MS?: string } | undefined): number {
  const raw = Number((env?.FREE_RELAY_MS ?? '').trim())
  if (Number.isFinite(raw) && raw >= 1000 && raw <= FREE_RELAY_MS) return Math.floor(raw)
  return FREE_RELAY_MS
}

/** The end time's distance from now: a valid shorter span, or the ceiling. */
function span(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 1000 && value <= FREE_RELAY_MS) {
    return Math.floor(value)
  }
  return FREE_RELAY_MS
}
/** Three free sessions per address per day, across every room (§28.36). */
const IP_PER_DAY = 3
/** Eight code attempts an hour: a six-digit code is not guessable at that rate. */
const ATTEMPTS_PER_HOUR = 8

export type Claim = {
  grant: boolean
  /**
   * When the granted session ends, in epoch milliseconds. `0` means the room
   * may use the relay but its twenty minutes have not started: the window
   * begins with the first relayed byte, not with the first `/turn` (§28.36).
   */
  until?: number
  /** `room` when this code already had its session, `ip` when this address did. */
  reason?: 'room' | 'ip'
}

type Slot = { until: number }
type IpDay = { day: string; count: number }
type IpHour = { hour: number; count: number }

export class RelayGate {
  constructor(private readonly state: DurableObjectState) {}

  async fetch(request: Request): Promise<Response> {
    let body: Record<string, unknown> | null = null
    try {
      const parsed: unknown = await request.json()
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) body = parsed as Record<string, unknown>
    } catch {
      body = null
    }
    if (!body) return Response.json({ error: 'bad request' }, { status: 400 })

    const ip = typeof body.ip === 'string' ? body.ip : ''
    if (body.op === 'claim' && typeof body.room === 'string') {
      return Response.json(await this.claim(body.room, ip))
    }
    if (body.op === 'start' && typeof body.room === 'string') {
      return Response.json(await this.start(body.room, ip, body.window))
    }
    if (body.op === 'attempt') {
      return Response.json(await this.attempt(ip))
    }
    return Response.json({ error: 'bad request' }, { status: 400 })
  }

  /**
   * May this room use the relay, and until when?
   *
   * A room with a live window gets it again — the host and the viewer each ask
   * for themselves, and refusing the second would break the connection the
   * first one paid for. A room with no window and an address under its daily
   * count is told `until: 0`: allowed, **not started**. Nothing is written yet,
   * because a voice connection or a tab left open on the waiting screen must
   * not spend the twenty minutes before a movie ever goes through the relay.
   */
  private async claim(room: string, ip: string): Promise<Claim> {
    const now = Date.now()
    const key = `room:${room}`
    const slot = await this.state.storage.get<Slot>(key)
    if (slot) {
      return now < slot.until ? { grant: true, until: slot.until } : { grant: false, reason: 'room' }
    }

    const day = new Date(now).toISOString().slice(0, 10)
    const seen = await this.state.storage.get<IpDay>(`ip:${ip}`)
    const count = seen && seen.day === day ? seen.count : 0
    if (count >= IP_PER_DAY) return { grant: false, reason: 'ip' }

    return { grant: true, until: 0 }
  }

  /**
   * The movie is on the relay, so the twenty minutes start here.
   *
   * Called once per connection that actually carries traffic over the relay,
   * and idempotent: the second peer of the same room gets the first peer's end
   * time instead of starting a second window. The daily count is incremented at
   * the same moment, so a room that never relays never costs the address one of
   * its three sessions either.
   */
  private async start(room: string, ip: string, window: unknown): Promise<Claim> {
    const now = Date.now()
    const key = `room:${room}`
    const slot = await this.state.storage.get<Slot>(key)
    if (slot) {
      // A window that already ended is spent, not restarted: the room's one
      // free session was used, whatever the caller thinks it is asking for.
      return now < slot.until ? { grant: true, until: slot.until } : { grant: false, reason: 'room' }
    }

    const day = new Date(now).toISOString().slice(0, 10)
    const ipKey = `ip:${ip}`
    const seen = await this.state.storage.get<IpDay>(ipKey)
    const count = seen && seen.day === day ? seen.count : 0
    if (count >= IP_PER_DAY) return { grant: false, reason: 'ip' }

    const until = now + span(window)
    await this.state.storage.put(key, { until } satisfies Slot)
    await this.state.storage.put(ipKey, { day, count: count + 1 } satisfies IpDay)
    return { grant: true, until }
  }

  /** Count one code attempt against the address that made it. */
  private async attempt(ip: string): Promise<{ grant: boolean }> {
    const hour = Math.floor(Date.now() / 3_600_000)
    const key = `try:${ip}`
    const seen = await this.state.storage.get<IpHour>(key)
    const count = seen && seen.hour === hour ? seen.count : 0
    if (count >= ATTEMPTS_PER_HOUR) return { grant: false }
    await this.state.storage.put(key, { hour, count: count + 1 } satisfies IpHour)
    return { grant: true }
  }
}
