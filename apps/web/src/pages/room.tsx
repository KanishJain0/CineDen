import { useNavigate, useParams } from '@tanstack/react-router'
import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react'
import type { CompanionStat } from '@cineden/protocol'
import { Button } from '@/components/ui/button'
import { CenteredPage } from '@/components/cineden/Shell'
import { NameDialog } from '@/components/cineden/NameDialog'
import { Lobby } from '@/components/cineden/Lobby'
import { Watching } from '@/components/cineden/Watching'
import { Ended } from '@/components/cineden/Ended'
import { forgetSeat, recallSeat, rememberSeat, session, useSession } from '@/lib/session'
import { useRoom } from '@/room/useRoom'
import { pairing } from '@/lib/pairing'
import { companionBase } from '@/engine/pair'

export function Room() {
  const { code } = useParams({ from: '/room/$code' })
  const navigate = useNavigate()
  const { name } = useSession()
  // The role travels in the fragment, so a host that reloads comes back as the
  // host instead of leaving the room with nobody in charge.
  const hostedHere = useMemo(() => new URLSearchParams(location.hash.replace(/^#/, '')).get('host') === '1', [])

  /**
   * §28.60: a reload is the same tab and the same room, so it asks nobody for
   * a name they already gave. The seat is read in a layout effect, before the
   * first paint, so the dialog never flashes in front of someone who has
already answered; `asked` only becomes true once that read has happened.
   */
  const [asked, setAsked] = useState(Boolean(name))
  useLayoutEffect(() => {
    if (name) return
    const seat = recallSeat(code)
    if (seat) session.set(seat)
    setAsked(true)
  }, [code, name])

  if (!asked) return null

  if (!name) {
    return (
      <CenteredPage>
        <NameDialog
          open
          onCancel={() => void navigate({ to: '/' })}
          onDone={(value) => {
            session.set({ name: value, isHost: hostedHere })
            rememberSeat(code, { name: value, isHost: hostedHere })
          }}
        />
        <p className="text-sm text-muted-foreground">Room {code}</p>
      </CenteredPage>
    )
  }
  return <Session code={code} />
}

function Session({ code }: { code: string }) {
  const { isHost, file, name } = useSession()
  const navigate = useNavigate()
  const room = useRoom({ code, me: name, role: isHost ? 'host' : 'viewer', file: isHost ? file : null })

  /** §28.60: whichever way this tab got here — the landing page, /new, a code
   * link — the seat it is actually sitting in is what a reload comes back to. */
  useEffect(() => {
    if (name) rememberSeat(code, { name, isHost })
  }, [code, name, isHost])
  const [watching, setWatching] = useState(false)
  const [gone, setGone] = useState(false)

  // A reloaded host has no session file: the companion still knows it, so ask
  // it rather than leaving the lobby without a movie.
  useEffect(() => {
    if (!isHost || file) return
    const { pair } = pairing()
    if (!pair) return
    let live = true
    void fetch(`${companionBase(pair)}/stat`, { cache: 'no-store' })
      .then((response) => (response.ok ? response.json() : Promise.reject(new Error(`HTTP ${response.status}`))))
      .then((stat: CompanionStat) => {
        if (live) session.set({ file: { name: stat.name, size: stat.size, mime: stat.mime } })
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [isHost, file])

  useEffect(() => {
    if (room.phase === 'started') setWatching(true)
  }, [room.phase])

  // A viewer who opens a code with no host behind it has joined a closed room.
  // Only once the room service has actually answered: a service that is not
  // there says nothing about the room, and its silence is not an ending. Nor
  // while the room is still waiting: "full" and "ended" are answers from a host
  // that is very much there, and must not be overwritten by silence.
  useEffect(() => {
    if (isHost) return
    if (room.phase !== 'waiting' || room.hostName || room.link !== 'open') {
      setGone(false)
      return
    }
    const timer = window.setTimeout(() => {
      if (!room.hostName) setGone(true)
    }, 5000)
    return () => window.clearTimeout(timer)
  }, [isHost, room.hostName, room.phase, room.link])

  const leave = useCallback(() => {
    // Leaving is not reloading: the seat is forgotten, so the next room asks.
    forgetSeat(code)
    session.reset()
    void navigate({ to: '/' })
  }, [code, navigate])

  if (room.phase === 'ended' || gone) {
    return <Ended reason={gone ? 'host-left' : room.endReason} host={room.hostName} onDone={leave} />
  }

  // The service is not answering at all. That is not a closed room, and saying
  // so would send someone away from a room that is still open.
  if (room.link === 'unreachable' && room.phase === 'waiting') {
    return (
      <CenteredPage>
        <div className="mx-auto max-w-lg py-10">
          <h1 className="font-display text-4xl font-bold">Can't reach the room service.</h1>
          <p className="mt-3 text-muted-foreground">
            The room is not closed; nothing is answering on the socket. Check your connection — this page rejoins on its own.
          </p>
          <Button variant="hero" size="xl" className="mt-8" onClick={leave}>
            Back to start
          </Button>
        </div>
      </CenteredPage>
    )
  }

  if (room.phase === 'full') {
    return (
      <CenteredPage>
        <div className="mx-auto max-w-lg py-10">
          <h1 className="font-display text-4xl font-bold">This room is full.</h1>
          <p className="mt-3 text-muted-foreground">It holds three people. Ask the host to start another room.</p>
          <Button variant="hero" size="xl" className="mt-8" onClick={leave}>
            Back to start
          </Button>
        </div>
      </CenteredPage>
    )
  }

  if (watching) {
    return (
      <Watching
        code={code}
        me={name}
        meId={room.id}
        isHost={isHost}
        notify={room.notify}
        startAt={room.resumeAt}
        reportPosition={room.reportPosition}
        hostName={room.hostName}
        members={room.members}
        link={room.link}
        file={isHost ? file : room.hostFile}
        msgs={room.msgs}
        typing={room.typing}
        reactions={room.reactions}
        sendChat={room.sendChat}
        sendTyping={room.sendTyping}
        sendReaction={room.sendReaction}
        onEnd={leave}
        onMovieEnded={() => room.end('movie-ended')}
      />
    )
  }

  return (
    <Lobby
      code={code}
      me={name}
      meId={room.id}
      isHost={isHost}
      hostName={room.hostName}
      members={room.members}
      file={isHost ? file : room.hostFile}
      msgs={room.msgs}
      typing={room.typing}
      sendChat={room.sendChat}
      sendTyping={room.sendTyping}
      onStart={room.start}
      onLeave={leave}
    />
  )
}
