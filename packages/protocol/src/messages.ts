/**
 * Frames sent as JSON on the ordered `ctrl` data channel (PLAN §9.4, §10.1).
 *
 * Bytes never travel here: they go on the separate `bulk` channel as
 * [4-byte little-endian request id][payload] frames of at most CHUNK_SIZE bytes,
 * so a burst of media never delays a pause command (PLAN §10.2).
 *
 * Room-service frames (§9.2, §9.3) belong to M1 and live here when they exist.
 */

export type CtrlMessage =
  | { t: 'hello'; protocol: number; role: 'host' | 'viewer' }
  | { t: 'stat'; size: number; mime: string }
  | { t: 'rangeReq'; id: number; start: number; end: number }
  | { t: 'rangeCancel'; id: number }
  | { t: 'rangeEnd'; id: number; ok: boolean }
  | { t: 'rangeErr'; id: number; reason: string }
  // Transport events, sent from the element's own events, never from the poll
  // (PLAN §12.6). A viewer applies these; it does not infer them from `sync`.
  | { t: 'play'; position: number; sentAt: number }
  | { t: 'pause'; position: number; sentAt: number }
  // Clock sync (PLAN §12.2): one round trip, nothing cached on the host.
  | { t: 'clockReq'; t1: number }
  | { t: 'clockRes'; t1: number; t2: number }
  // Heartbeat: position, transport state and rate for drift measurement only (§12.3).
  | { t: 'sync'; position: number; playing: boolean; rate: number; sentAt: number }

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
