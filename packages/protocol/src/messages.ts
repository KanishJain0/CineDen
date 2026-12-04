/**
 * Frames sent as JSON on the ordered `ctrl` data channel (PLAN §9.4, §10.1).
 *
 * Bytes never travel here: they go on the separate `bulk` channel as
 * [4-byte little-endian request id][payload] frames of at most CHUNK_SIZE bytes,
 * so a burst of media never delays a pause command (PLAN §10.2).
 *
 * The room service's frames (§9.2, §9.3) live in `./room.ts`: they are shared with the
 * Worker that hosts them, and that Worker must not pull in anything DOM-shaped.
 */

export type CtrlMessage =
  /** `name` lets the host name the viewer it is waiting for (PLAN §12.5). */
  | { t: 'hello'; protocol: number; role: 'host' | 'viewer'; name?: string }
  | { t: 'stat'; size: number; mime: string }
  | { t: 'rangeReq'; id: number; start: number; end: number }
  | { t: 'rangeCancel'; id: number }
  | { t: 'rangeEnd'; id: number; ok: boolean }
  | { t: 'rangeErr'; id: number; reason: string }
  // Transport events, sent from the element's own events, never from the poll
  // (PLAN §12.6). A viewer applies these; it does not infer them from `sync`.
  | { t: 'play'; position: number; sentAt: number }
  | { t: 'pause'; position: number; sentAt: number }
  // A host seek is a decision, not a sample (PLAN §12.6): viewers hard-resync
  // on it instead of waiting for the next heartbeat to notice.
  | { t: 'seek'; position: number; sentAt: number }
  // §12.5: what the viewer has buffered, so the host waits instead of letting
  // it miss the scene. `buffering` means no data, `ahead` is in seconds.
  | { t: 'buffer'; buffering: boolean; ahead: number }
  // Clock sync (PLAN §12.2): one round trip, nothing cached on the host.
  | { t: 'clockReq'; t1: number }
  | { t: 'clockRes'; t1: number; t2: number }
  // Heartbeat: position, transport state and rate for drift measurement only (§12.3).
  | { t: 'sync'; position: number; playing: boolean; rate: number; sentAt: number }
  // §10.3/§10.4: the host's relay state. It counts the bytes (RULES A3), and a
  // viewer is told both what the session is and why it stopped, rather than
  // keeping a second count or inferring a reason from a pause it cannot explain.
  | {
      t: 'relay'
      mode: 'unknown' | 'direct' | 'relayed'
      spent: boolean
      bytes: number
      limit: number
      /** §28.37: why the stop happened — the byte cap, or the free window's end. */
      why: 'bytes' | 'time' | null
    }

/** Server and companion responses, kept beside the frames that trigger them. */
export type CompanionHealth = {
  ok: boolean
  version: string
  protocol: number
  platform: string
}

export type CompanionStat = {
  name: string
  size: number
  mime: string
}
