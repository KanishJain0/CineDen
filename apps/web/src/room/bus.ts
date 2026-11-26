/**
 * M0 room bus (PLAN §22.4): with no room service deployed, the tabs of one
 * browser meet on a BroadcastChannel named after the room code. Presence, chat
 * and transport announcements travel here; the media itself still goes over the
 * WebRTC data channel. M1 replaces this module with the Durable Object relay
 * (§8.1) without touching the pages.
 */

export type Role = 'host' | 'viewer'

export type Member = { id: string; name: string; role: Role; seen: number }

export type RoomFile = { name: string; size: number; mime: string }

export type ChatMessage = { id: string; from: string; at: number; text: string; notice?: boolean }

export type EndReason = 'host-left' | 'movie-ended' | 'left'

export type RoomEvent =
  | { t: 'hello'; id: string; name: string; role: Role; file: RoomFile | null }
  /** Asks whether a host is here, without taking a seat in the room. */
  | { t: 'probe'; id: string }
  | { t: 'here'; id: string; name: string; role: Role }
  | { t: 'bye'; id: string; name: string; role: Role }
  | { t: 'full'; id: string }
  /** `to` names one viewer: a seat that arrives mid-movie skips the couch. */
  | { t: 'start'; id: string; to?: string }
  /** A one-line system message, such as "Alex paused at 4:12." */
  | { t: 'notice'; id: string; text: string }
  /**
   * A viewer hands a reloaded host the position the room had reached, so the
   * movie continues instead of starting over on the couch.
   */
  | { t: 'handoff'; id: string; position: number }
  | { t: 'ended'; id: string; reason: Exclude<EndReason, 'left'>; host: string }
  | { t: 'chat'; id: string; from: string; at: number; text: string; sentAt: number }
  | { t: 'typing'; id: string; from: string; until: number }

export type Room = ReturnType<typeof openRoom>

export function openRoom(code: string) {
  const channel = new BroadcastChannel(`cineden-room-${code}`)

  return {
    post(event: RoomEvent) {
      channel.postMessage(event)
    },
    on(handler: (event: RoomEvent) => void) {
      channel.onmessage = (message: MessageEvent<RoomEvent>) => {
        const data = message.data
        if (!data || typeof data !== 'object' || typeof (data as { t?: unknown }).t !== 'string') return
        handler(data)
      }
      return () => {
        channel.onmessage = null
      }
    },
    close() {
      channel.close()
    },
  }
}
