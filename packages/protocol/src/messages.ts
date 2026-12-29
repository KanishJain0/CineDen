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
  // The file's size and type, sent as soon as the companion answers, so a
  // viewer joining during the host's pre-flight knows the movie it waits for
  // (§28.44). `go` is only set once that measurement is done: the bytes stay
  // behind it, because a viewer fetching them would fill the same `bulk`
  // channel the probe is measuring (§13.1, §28.24). Additive: PROTOCOL_VERSION
  // does not move, and a viewer that does not know `go` simply never fetches.
  | { t: 'stat'; size: number; mime: string; go?: boolean }
  // §13.2: brackets the three seconds of random probe traffic the host pushes
  // on `bulk` (id 0), so each viewer can measure its own download rate from the
  // same frames and judge it by §13.5/§13.6. Additive: PROTOCOL_VERSION does
  // not move (§9.1); an older viewer ignores it.
  | { t: 'probe'; phase: 'start' | 'end'; bitrate?: number }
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
  // §28.66: relayed camera bytes this tab measured on its own camera
  // connections. The host holds the relay budget (A3), and a guest↔guest
  // camera never crosses it, so the guest reports the delta and the host adds
  // it. Additive: PROTOCOL_VERSION does not move (§9.1), and a host that does
  // not know this frame simply does not count it — the state before it existed.
  | { t: 'camBytes'; bytes: number }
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
      /**
       * §28.49: when the free relay window ends, epoch ms, 0 when there is none.
       * The room service names the end time, so both ends count down to the same
       * moment; without it a guest could see that it is relayed but not whether
       * it is nearly over. Additive: PROTOCOL_VERSION does not move (PLAN §9.1),
       * and a viewer that does not know the field reads 0.
       */
      until: number
    }

/** Server and companion responses, kept beside the frames that trigger them. */
export type CompanionHealth = {
  ok: boolean
  version: string
  protocol: number
  platform: string
  /**
   * §21.2/§28.107: the newer release tag the companion's launch check found,
   * only when there is one. Additive: older companions omit it.
   */
  update?: string
}

export type CompanionStat = {
  name: string
  size: number
  mime: string
}
