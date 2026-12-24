import { useNavigate, useParams } from '@tanstack/react-router'
import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Bar, CenteredPage } from '@/components/cineden/Shell'
import { NameDialog } from '@/components/cineden/NameDialog'
import { forgetSeat, rememberSeat, session, useRestoredSeat, useSession } from '@/lib/session'
import { openRoom } from '@/room/bus'

type Status = 'connecting' | 'gone' | 'full' | 'unreachable'

/** How long an *open* room has to answer the probe before it counts as ended. */
const PROBE_MS = 1600

export function Join() {
  const { code } = useParams({ from: '/join/$code' })
  const navigate = useNavigate()
  const { name } = useSession()
  // §28.64: an invite link is a page people reload (a phone reopens the link),
  // so it restores the seat the room page stored for this code. Without this a
  // reload asked for a name that had already been given, one screen before the
  // room that would have remembered it.
  const { restoring } = useRestoredSeat(code)
  const [status, setStatus] = useState<Status>('connecting')
  const navigated = useRef(false)

  useEffect(() => {
    if (!name) return
    const id = crypto.randomUUID()
    const room = openRoom(code)
    let timer: number | null = null

    const stopTimer = () => {
      if (timer !== null) window.clearTimeout(timer)
      timer = null
    }

    // Probe, do not join: a closed room must not leave a phantom guest behind.
    const ask = () => {
      room.post({ t: 'probe', id })
      // The 1.6s is the room's time to answer, so it starts when the socket is
      // open: counting the handshake against it made a slow connection look like
      // a room that had ended.
      stopTimer()
      timer = window.setTimeout(() => {
        timer = null
        if (!navigated.current) setStatus('gone')
      }, PROBE_MS)
    }

    const off = room.on((event) => {
      if (event.t === 'full' && event.id === id) {
        navigated.current = true
        setStatus('full')
      }
      if ((event.t === 'here' || event.t === 'hello') && event.role === 'host') {
        if (navigated.current) return
        navigated.current = true
        void navigate({ to: '/room/$code', params: { code } })
      }
    })

    // Silence means one of two very different things, and only the socket can
    // tell them apart: a room whose host has gone (§20.1), or a room service
    // that is not answering at all. The transport keeps retrying, so a service
    // that comes back puts this page back to "connecting" on its own.
    const offLink = room.onLink((link) => {
      if (navigated.current) return
      // The timer is the room's time to answer, and only an open socket is a
      // room: a link that is down or reconnecting must not spend it, or a drop
      // during the probe reads as "that room has ended".
      if (link !== 'open') stopTimer()
      if (link === 'unreachable') {
        setStatus('unreachable')
        return
      }
      if (link === 'open') {
        setStatus('connecting')
        ask()
      }
    })

    return () => {
      stopTimer()
      offLink()
      off()
      room.close()
    }
  }, [code, name, navigate])

  /**
   * Backing out of the invite is leaving, not reloading: the seat this tab
   * would restore is forgotten, so opening the same link again asks.
   */
  const leave = () => {
    forgetSeat(code)
    session.reset()
    void navigate({ to: '/' })
  }

  if (restoring) return null

  return (
    <CenteredPage>
      <NameDialog
        open={!name}
        onCancel={() => void navigate({ to: '/' })}
        onDone={(value) => {
          // §28.64: the name just given is this tab's seat for this room, so a
          // reload of the invite link comes back to it instead of asking again.
          // The room page writes the same key when it mounts; the join path
          // used to write nothing, which is why only this page asked.
          rememberSeat(code, { name: value, isHost: false })
          session.set({ name: value, isHost: false })
        }}
      />
      <div className="mx-auto max-w-lg py-10 text-center">
        <p className="mb-4 font-hand text-2xl text-muted-foreground">a spot with your name on it</p>
        <h1 className="font-display text-4xl font-bold">
          Getting you comfy<span className="text-primary">.</span>
        </h1>
        <p className="mt-6 select-all border-y border-dashed py-6 font-mono text-4xl tracking-widest text-foreground">{code}</p>
        <div className="mx-auto mt-10 max-w-xs">
          {status === 'connecting' ? (
            <div className="space-y-3">
              <p role="status" className="text-sm">Connecting...</p>
              <Bar />
            </div>
          ) : (
            <div className="space-y-6">
              <p role="status">
                {status === 'gone'
                  ? 'That room has ended. Rooms close when the movie does.'
                  : status === 'unreachable'
                    ? "We can't reach the room service. The room itself is probably fine — check your connection, we keep trying."
                    : 'This room is full. It holds three people.'}
              </p>
              <Button variant="hero" size="xl" className="w-full" onClick={leave}>
                Back to start
              </Button>
            </div>
          )}
        </div>
      </div>
    </CenteredPage>
  )
}
