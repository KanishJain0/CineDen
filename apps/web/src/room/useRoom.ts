import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { VIEWER_CAPACITY } from '@cineden/protocol'
import { setRelayRoom } from '@/engine/ice'
import { seatId } from '@/engine/signal'
import { openRoom, type ChatMessage, type EndReason, type Member, type RoomFile, type Role, type RoomLink } from './bus'

export type RoomPhase = 'waiting' | 'started' | 'ended' | 'full'

const HEARTBEAT_MS = 4000
/**
 * How long a member may go quiet before its seat is cleared. It has to outlast
 * a backgrounded tab: Chromium throttles a hidden tab's timers to once a minute
 * after a few minutes, and clearing a seat it is still sitting on empties the
 * sofa for someone who never left.
 */
const STALE_MS = 90_000
/**
 * A host that leaves closes the room, but a host that reloads comes back: give
 * it a moment to reappear before the room ends for everyone.
 */
const HOST_GONE_GRACE_MS = 4000
const CHAT_LIMIT = 500
/** §28.49: reactions are ephemeral, so the list only has to outlive the climb. */
const REACTION_LIMIT = 60

export type RoomReaction = { key: string; emoji: string }

type Options = { code: string; me: string; role: Role; file: RoomFile | null }

/**
 * Presence, chat, notices and start/end signalling for one room. Members are
 * pruned when their heartbeat stops, so a closed tab leaves the sofa (PLAN §8.4).
 */
export function useRoom({ code, me, role, file }: Options) {
  /**
   * §28.72: the seat this tab sits in is the *same* id the peer connections use.
   * They were two different random UUIDs, so a voice or camera connection named
   * the guest by one and the room's member list by the other: the host's picture
   * matched (its signalling name is `host`) and nobody else's did. That is why a
   * remote camera never appeared and the talking ring only lit on the tab whose
   * microphone was open.
   */
  const [id] = useState(seatId)
  const [members, setMembers] = useState<Member[]>([])
  const [phase, setPhase] = useState<RoomPhase>('waiting')
  const [endReason, setEndReason] = useState<EndReason>('host-left')
  const [departedHost, setDepartedHost] = useState('')
  const [msgs, setMsgs] = useState<ChatMessage[]>([])
  const [typing, setTyping] = useState<{ name: string; until: number } | null>(null)
  /** §28.49: emoji the room is throwing at the movie, oldest first, in memory only. */
  const [reactions, setReactions] = useState<RoomReaction[]>([])
  /** The file the host announced, so a viewer's lobby can name the movie. */
  const [hostFile, setHostFile] = useState<RoomFile | null>(null)
  /** Whether the room service is answering, as opposed to what the room says. */
  const [link, setLink] = useState<RoomLink>('connecting')
  /** Where a reloaded host has to put its playhead to rejoin the running movie. */
  const [resumeAt, setResumeAt] = useState(0)

  const bus = useRef<ReturnType<typeof openRoom> | null>(null)
  const known = useRef(new Map<string, Member>())
  /** Seats handed to viewers, from the same constant the transport enforces. */
  const accepted = useRef(new Set<string>())
  const lastTyping = useRef(0)
  const fileRef = useRef(file)
  fileRef.current = file
  /** Read by the bus handler, which must not close over a stale `phase`. */
  const phaseRef = useRef<RoomPhase>('waiting')
  const hostGone = useRef<number | null>(null)
  /** The viewer's playhead, handed to a host that reloads mid-movie. */
  const position = useRef(0)
  /** §28.72: this tab's own microphone and camera, repeated with the heartbeat. */
  const media = useRef({ mic: false, cam: false })

  const flush = useCallback(() => setMembers([...known.current.values()]), [])

  const setPhaseNow = useCallback((next: RoomPhase) => {
    phaseRef.current = next
    setPhase(next)
  }, [])

  useEffect(() => {
    if (!me) return
    // §28.36: the relay is asked for per room, so it is told which room this is
    // before any connection is made.
    setRelayRoom(code)
    const room = openRoom(code)
    bus.current = room
    const offLink = room.onLink(setLink)
    known.current.set(id, { id, name: me, role, seen: Date.now() })
    flush()

    const push = (message: ChatMessage) => setMsgs((prev) => [...prev, message].slice(-CHAT_LIMIT))
    const post = room.post
    post({ t: 'hello', id, name: me, role, file: role === 'host' ? fileRef.current : null })

    const hostIsBack = () => {
      if (hostGone.current === null) return
      window.clearTimeout(hostGone.current)
      hostGone.current = null
    }

    /**
     * A reloaded host returns with a new id. The old one never said goodbye (its
     * pagehide is not a departure), so drop it instead of seating a ghost.
     */
    const dropOtherHosts = (keepId: string) => {
      for (const [key, member] of known.current) {
        if (member.role === 'host' && key !== keepId) known.current.delete(key)
      }
    }

    const off = room.on((event) => {
      switch (event.t) {
        case 'hello': {
          if (event.role === 'host') {
            setHostFile(event.file)
            hostIsBack()
            dropOtherHosts(event.id)
            // A host that reloads comes back waiting, while the room is still
            // mid-movie. Tell it where we are so it picks the movie up.
            if (role === 'viewer' && phaseRef.current === 'started') {
              post({ t: 'handoff', id, position: Number(position.current.toFixed(2)) })
            }
          }
          // Over capacity: answer before the guest exists anywhere, or the sofa
          // would announce someone it is about to turn away.
          if (role === 'host' && event.role === 'viewer' && accepted.current.size >= VIEWER_CAPACITY && !accepted.current.has(event.id)) {
            post({ t: 'full', id: event.id })
            return
          }
          const isNew = !known.current.has(event.id)
          known.current.set(event.id, { id: event.id, name: event.name, role: event.role, seen: Date.now() })
          flush()
          if (!isNew) return
          post({ t: 'here', id, name: me, role })
          if (role === 'host' && event.role === 'viewer') {
            accepted.current.add(event.id)
            // A seat that arrives mid-movie joins it, not the couch: without
            // this a reconnecting viewer waits for a start that already happened.
            if (phaseRef.current === 'started') post({ t: 'start', id, to: event.id })
          }
          push({ id: `${event.id}-join-${Date.now()}`, from: '', at: 0, text: `${event.name} joined.`, notice: true })
          return
        }
        case 'probe':
          // A probe is a closed door with a light on, not a guest: answer it and
          // leave the sofa alone, or every join attempt would report a phantom
          // arrival and departure.
          if (role === 'host') post({ t: 'here', id, name: me, role })
          return
        case 'here':
          if (event.role === 'host') {
            hostIsBack()
            dropOtherHosts(event.id)
          }
          known.current.set(event.id, { id: event.id, name: event.name, role: event.role, seen: Date.now() })
          flush()
          return
        case 'bye': {
          const leaving = known.current.get(event.id)
          known.current.delete(event.id)
          flush()
          accepted.current.delete(event.id)
          if (event.role === 'host' && role !== 'host') {
            // A room that already ended keeps the reason it ended with; a host
            // closing its socket after an `ended` frame says nothing new.
            if (phaseRef.current === 'ended') return
            setDepartedHost(event.name)
            if (hostGone.current === null) {
              hostGone.current = window.setTimeout(() => {
                hostGone.current = null
                setEndReason('host-left')
                setPhaseNow('ended')
              }, HOST_GONE_GRACE_MS)
            }
            return
          }
          if (leaving) push({ id: `${event.id}-leave-${Date.now()}`, from: '', at: 0, text: `${event.name} left.`, notice: true })
          return
        }
        case 'full':
          if (event.id === id) setPhaseNow('full')
          return
        case 'start':
          if (role !== 'host' && (!event.to || event.to === id)) {
            // §28.50: the waiting room's chat belongs to the waiting room. The
            // movie gets its own, empty one, rather than a transcript of the
            // lobby that neither the plan nor the room promises to keep.
            setMsgs([])
            setTyping(null)
            setPhaseNow('started')
          }
          return
        case 'handoff':
          // Only a host that is still on the couch takes it: a movie already
          // running is the host's decision, not something a viewer yanks.
          if (role !== 'host' || phaseRef.current !== 'waiting') return
          setResumeAt(Math.max(0, event.position))
          setPhaseNow('started')
          return
        case 'ended': {
          if (role === 'host') return
          // This reason wins over a host-gone timer still waiting from a drop.
          if (hostGone.current !== null) {
            window.clearTimeout(hostGone.current)
            hostGone.current = null
          }
          setEndReason(event.reason)
          setDepartedHost(event.host)
          setPhaseNow('ended')
          return
        }
        case 'notice':
          push({ id: `${event.id}-notice-${Date.now()}`, from: '', at: 0, text: event.text, notice: true })
          return
        // §28.72: another seat said whether it is muted or sharing a picture.
        // The member is updated in place, so names, roles and seats stay put.
        case 'presence': {
          const member = known.current.get(event.id)
          if (!member) return
          member.mic = event.mic === true
          member.cam = event.cam === true
          flush()
          return
        }
        case 'chat':
          setMsgs((prev) =>
            [...prev, { id: `${event.id}-${event.sentAt}`, from: event.from, at: event.at, text: event.text }].slice(-CHAT_LIMIT),
          )
          // Sending ends the typing state early instead of waiting for its expiry.
          setTyping((current) => (current && current.name === event.from ? null : current))
          return
        case 'typing':
          if (event.id === id) return
          setTyping({ name: event.from, until: event.until })
          return
        case 'reaction':
          if (typeof event.emoji !== 'string' || !event.emoji) return
          setReactions((prev) => [...prev, { key: event.id, emoji: event.emoji.slice(0, 16) }].slice(-REACTION_LIMIT))
          return
      }
    })

    // A viewer the host turned away is not in the room: it must stop announcing
    // itself, or the host would seat it again on the next heartbeat.
    const announce = () => {
      if (phaseRef.current === 'full') return
      post({ t: 'hello', id, name: me, role, file: role === 'host' ? fileRef.current : null })
    }

    const timer = window.setInterval(() => {
      // §28.108: once `end` has closed this tab's room, the heartbeat stops.
      if (bus.current !== room) return
      announce()
      // §28.72: repeated, because a seat that joined after the last change has
      // seen no presence for this tab yet.
      post({ t: 'presence', id, mic: media.current.mic, cam: media.current.cam })
      const now = Date.now()
      let changed = false
      for (const [key, member] of known.current) {
        if (key === id) continue
        if (now - member.seen > STALE_MS) {
          known.current.delete(key)
          accepted.current.delete(key)
          changed = true
        }
      }
      if (changed) flush()
      setTyping((current) => (current && current.until < now ? null : current))
    }, HEARTBEAT_MS)

    // A backgrounded tab is not a departed one, but a tab that comes back has
    // been throttled, so it says hello at once instead of waiting a minute.
    const onVisible = () => {
      if (!document.hidden) announce()
    }
    document.addEventListener('visibilitychange', onVisible)

    // A reload or a closed tab leaves through `pagehide`, without the unmount
    // that means "this person left". Viewers say goodbye there so the sofa
    // clears; the host does not, because a host that reloads returns and must
    // not disband its own room on the way.
    const onPageHide = (event: PageTransitionEvent) => {
      if (role !== 'viewer') return
      // A page held for the back/forward cache has not left; it will announce
      // itself again from `pageshow`. Anything else is a real unload, and the
      // seat has to be given back or the room reads full for the next attempt.
      if (event.persisted) return
      post({ t: 'bye', id, name: me, role })
    }
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) announce()
    }
    window.addEventListener('pagehide', onPageHide)
    window.addEventListener('pageshow', onPageShow)

    return () => {
      window.clearInterval(timer)
      if (hostGone.current !== null) {
        window.clearTimeout(hostGone.current)
        hostGone.current = null
      }
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('pagehide', onPageHide)
      window.removeEventListener('pageshow', onPageShow)
      offLink()
      off()
      // `end` closes the socket itself; a bye after the room already ended is
      // not sent, and the room is not closed twice.
      if (bus.current === room) {
        post({ t: 'bye', id, name: me, role })
        room.close()
        bus.current = null
      }
    }
  }, [code, me, role, id, flush, setPhaseNow])

  const start = useCallback(() => {
    bus.current?.post({ t: 'start', id })
    // §28.50: the same discard the viewers get, from the other side.
    setMsgs([])
    setTyping(null)
    setPhaseNow(phaseRef.current === 'waiting' ? 'started' : phaseRef.current)
  }, [id, setPhaseNow])

  const end = useCallback(
    (reason: Exclude<EndReason, 'left'>) => {
      const room = bus.current
      if (room) {
        room.post({ t: 'ended', id, reason, host: me })
        // §28.108: the room service ends a room by the host leaving. Closing
        // this tab's socket right after `ended` tells it the host is gone, so
        // a viewer whose seat lands after the frame, or one who reconnects, is
        // still told the room closed instead of sitting in a lobby with no
        // host.
        room.close()
        bus.current = null
      }
      setEndReason(reason)
      setPhaseNow('ended')
    },
    [id, me, setPhaseNow],
  )

  /** The player reports its playhead so a reloaded host can rejoin it. */
  const reportPosition = useCallback((at: number) => {
    position.current = at
  }, [])

  /**
   * §28.72: the open microphone and the live camera, said to the room so the
   * other seats can mark them. Sent only when one of them changes, plus the
   * heartbeat's repeat; the room stores nothing.
   */
  const reportMedia = useCallback(
    (mic: boolean, cam: boolean) => {
      if (media.current.mic === mic && media.current.cam === cam) return
      media.current = { mic, cam }
      bus.current?.post({ t: 'presence', id, mic, cam })
    },
    [id],
  )

  /** A system line in the chat: "Alex paused at 4:12." (§15.4). */
  const notify = useCallback(
    (text: string) => {
      const trimmed = text.trim()
      if (!trimmed) return
      setMsgs((prev) => [...prev, { id: `${id}-notice-${Date.now()}`, from: '', at: 0, text: trimmed, notice: true }].slice(-CHAT_LIMIT))
      bus.current?.post({ t: 'notice', id, text: trimmed })
    },
    [id],
  )

  const sendChat = useCallback(
    (text: string, at: number) => {
      const trimmed = text.trim()
      if (!trimmed) return
      setMsgs((prev) => [...prev, { id: `${id}-${Date.now()}`, from: me, at, text: trimmed }].slice(-CHAT_LIMIT))
      bus.current?.post({ t: 'chat', id, from: me, at, text: trimmed, sentAt: Date.now() })
    },
    [id, me],
  )

  /**
   * §28.49: the room service relays a reaction to everyone else, so the sender
   * draws its own copy here — a reaction that arrives only on the other screens
   * reads as broken. Like chat, it is never stored (§C4): the room drops it,
   * and a room that ends takes the whole list with it.
   */
  const sendReaction = useCallback(
    (emoji: string) => {
      const clean = emoji.trim().slice(0, 16)
      if (!clean) return
      const key = `${id}-reaction-${crypto.randomUUID()}`
      setReactions((prev) => [...prev, { key, emoji: clean }].slice(-REACTION_LIMIT))
      bus.current?.post({ t: 'reaction', id: key, emoji: clean })
    },
    [id],
  )

  /** PLAN §16: at most one typing event every 3s. */
  const sendTyping = useCallback(() => {
    const now = Date.now()
    if (now - lastTyping.current < 3000) return
    lastTyping.current = now
    bus.current?.post({ t: 'typing', id, from: me, until: now + 4000 })
  }, [id, me])

  const hostName = useMemo(() => {
    if (role === 'host') return me
    return members.find((member) => member.role === 'host')?.name ?? departedHost
  }, [members, role, me, departedHost])

  return {
    id,
    link,
    members,
    phase,
    endReason,
    hostName,
    hostFile,
    resumeAt,
    msgs,
    typing,
    reactions,
    start,
    end,
    notify,
    reportPosition,
    reportMedia,
    sendChat,
    sendTyping,
    sendReaction,
  }
}
