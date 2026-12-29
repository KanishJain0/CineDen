/**
 * Single source of truth for the product name (PLAN §26.1, RULES D15).
 * Never hardcode "CineDen" in a component.
 */
export const APP_NAME = 'CineDen'

/** Bumped when a message shape changes in a way that is not additive (PLAN §9.1). */
export const PROTOCOL_VERSION = 1

/**
 * Oldest companion app protocol this site works with (PLAN §21.4). The companion
 * reports its own protocol in `/health`; a lower number gets `app-outdated`.
 */
export const MIN_APP_PROTOCOL = 1

/** Data channel chunk size (PLAN §10.2, RULES D9). */
export const CHUNK_SIZE = 16 * 1024

/**
 * §13.2: the frame id of the host's pre-flight probe on `bulk`. Viewers number
 * their movie ranges from 1, so 0 is never a range.
 */
export const PROBE_ID = 0

/** Never send while bufferedAmount is above this (PLAN §10.2). */
export const BULK_HIGH_WATER = 1024 * 1024

/** Resume sending at this bufferedAmount (PLAN §10.2). */
export const BULK_LOW_WATER = 512 * 1024

/** PLAN §15.3: three people in a room, one host and two guests. */
export const ROOM_PEOPLE = 3

/** Viewer connections the host serves: everyone but itself (PLAN §10.1). */
export const VIEWER_CAPACITY = ROOM_PEOPLE - 1

/** Max concurrent range requests in flight (PLAN §10.2). */
export const MAX_CONCURRENT_RANGES = 4

/**
 * STUN servers for every peer connection (PLAN §10.1).
 *
 * They are not optional in practice: a browser hides host candidates behind
 * mDNS names, and where mDNS does not resolve — this build machine, 2026-11-25 —
 * a connection with no ICE servers never leaves `new`. Server-reflexive
 * candidates gathered through STUN connect where host candidates alone cannot.
 */
export const ICE_SERVERS: { urls: string }[] = [
  { urls: 'stun:stun.cloudflare.com:3478' },
  { urls: 'stun:stun.l.google.com:19302' },
]

/**
 * Largest slice the Service Worker will answer in one response.
 *
 * A media element asks for `bytes=N-` (open ended) and drains whatever it is
 * given as fast as it can, so answering with the whole file buffers it all in
 * the tab — measured at 432 MB for a 1.03 GB file, against RULES D6's 200 MB
 * ceiling. Answering a bounded window is a legal partial response (RFC 9110
 * §14.2 permits a server to return fewer bytes than requested) and the element
 * simply asks for the next window.
 */
export const MEDIA_WINDOW = 8 * 1024 * 1024

/** Same-origin media URL so the Service Worker can intercept it (PLAN §10.5, RULES D10). */
export function mediaUrl(id: string): string {
  return `/media/${id}`
}
