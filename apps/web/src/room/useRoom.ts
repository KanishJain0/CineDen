import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { VIEWER_CAPACITY } from '@cineden/protocol'
import { openRoom, type ChatMessage, type EndReason, type Member, type RoomFile, type Role } from './bus'

export type RoomPhase = 'waiting' | 'started' | 'ended' | 'full'

const HEARTBEAT_MS = 4000
const STALE_MS = 12_000
const CHAT_LIMIT = 500

type Options = { code: string; me: string; role: Role; file: RoomFile | null }

/**
 * Presence, chat and start/end signalling for one room. Members are pruned when
 * their heartbeat stops, so a closed tab leaves the sofa within 12s (PLAN §8.4).
 */
export function useRoom({ code, me, role, file }: Options) {
  const [id] = useState(() => crypto.randomUUID())
  const [members, setMembers] = useState<Member[]>([])
  const [phase, setPhase] = useState<RoomPhase>('waiting')
  const [endReason, setEndReason] = useState<EndReason>('host-left')
  const [departedHost, setDepartedHost] = useState('')
  const [msgs, setMsgs] = useState<ChatMessage[]>([])
  const [typing, setTyping] = useState<{ name: string; until: number } | null>(null)
  /** The file the host announced, so a viewer's lobby can name the movie. */
  const [hostFile, setHostFile] = useState<RoomFile | null>(null)

  const bus = useRef<ReturnType<typeof openRoom> | null>(null)
  const known = useRef(new Map<string, Member>())
  /** Seats handed to viewers, from the same constant the transport enforces. */
  const accepted = useRef(new Set<string>())
  const lastTyping = useRef(0)
  const fileRef = useRef(file)
  fileRef.current = file

  const flush = useCallback(() => setMembers([...known.current.values()]), [])

  useEffect(() => {
    if (!me) return
    const room = openRoom(code)
    bus.current = room
    known.current.set(id, { id, name: me, role, seen: Date.now() })
    flush()

    const push = (message: ChatMessage) => setMsgs((prev) => [...prev, message].slice(-CHAT_LIMIT))
    const post = room.post
    post({ t: 'hello', id, name: me, role, file: role === 'host' ? fileRef.current : null })

    const off = room.on((event) => {
      switch (event.t) {
        case 'hello': {
          if (event.role === 'host') setHostFile(event.file)
          // Over capacity: answer before the guest exists anywhere, or the sofa
          // would announce someone it is about to turn away.
          if (
            role === 'host' &&
            event.role === 'viewer' &&
            accepted.current.size >= VIEWER_CAPACITY &&
            !accepted.current.has(event.id)
          ) {
            post({ t: 'full', id: event.id })
            return
          }
          const isNew = !known.current.has(event.id)
          known.current.set(event.id, { id: event.id, name: event.name, role: event.role, seen: Date.now() })
          flush()
          if (!isNew) return
          post({ t: 'here', id, name: me, role })
          if (role === 'host' && event.role === 'viewer') accepted.current.add(event.id)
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
          known.current.set(event.id, { id: event.id, name: event.name, role: event.role, seen: Date.now() })
          flush()
          return
        case 'bye': {
          const leaving = known.current.get(event.id)
          known.current.delete(event.id)
          flush()
          accepted.current.delete(event.id)
          if (event.role === 'host' && role !== 'host') {
            setEndReason('host-left')
            setDepartedHost(event.name)
            setPhase('ended')
            return
          }
          if (leaving) push({ id: `${event.id}-leave-${Date.now()}`, from: '', at: 0, text: `${event.name} left.`, notice: true })
          return
        }
        case 'full':
          if (event.id === id) setPhase('full')
          return
        case 'start':
          if (role !== 'host') setPhase('started')
          return
        case 'ended':
          if (role === 'host') return
          setEndReason(event.reason)
          setDepartedHost(event.host)
          setPhase('ended')
          return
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
      }
    })

    const timer = window.setInterval(() => {
      post({ t: 'hello', id, name: me, role, file: role === 'host' ? fileRef.current : null })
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

    return () => {
      window.clearInterval(timer)
      off()
      post({ t: 'bye', id, name: me, role })
      room.close()
      bus.current = null
    }
  }, [code, me, role, id, flush])

  const start = useCallback(() => {
    bus.current?.post({ t: 'start', id })
    setPhase((current) => (current === 'waiting' ? 'started' : current))
  }, [id])

  const end = useCallback(
    (reason: Exclude<EndReason, 'left'>) => {
      bus.current?.post({ t: 'ended', id, reason, host: me })
      setEndReason(reason)
      setPhase('ended')
    },
    [id, me],
  )

  const sendChat = useCallback(
    (text: string, at: number) => {
      const trimmed = text.trim()
      if (!trimmed) return
      setMsgs((prev) =>
        [...prev, { id: `${id}-${Date.now()}`, from: me, at, text: trimmed }].slice(-CHAT_LIMIT),
      )
      bus.current?.post({ t: 'chat', id, from: me, at, text: trimmed, sentAt: Date.now() })
    },
    [id, me],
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

  return { id, members, phase, endReason, hostName, hostFile, msgs, typing, start, end, sendChat, sendTyping }
}
