import { useNavigate, useParams } from '@tanstack/react-router'
import { useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { CenteredPage } from '@/components/cineden/Shell'
import { NameDialog } from '@/components/cineden/NameDialog'
import { Lobby } from '@/components/cineden/Lobby'
import { Watching } from '@/components/cineden/Watching'
import { Ended } from '@/components/cineden/Ended'
import { session, useSession } from '@/lib/session'
import { useRoom } from '@/room/useRoom'

export function Room() {
  const { code } = useParams({ from: '/room/$code' })
  const navigate = useNavigate()
  const { name } = useSession()

  if (!name) {
    return (
      <CenteredPage>
        <NameDialog open onCancel={() => void navigate({ to: '/' })} onDone={(value) => session.set({ name: value, isHost: false })} />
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
  const [watching, setWatching] = useState(false)
  const [gone, setGone] = useState(false)

  useEffect(() => {
    if (room.phase === 'started') setWatching(true)
  }, [room.phase])

  // A viewer who opens a code with no host behind it has joined a closed room.
  useEffect(() => {
    if (isHost) return
    const timer = window.setTimeout(() => {
      if (!room.hostName) setGone(true)
    }, 3000)
    return () => window.clearTimeout(timer)
  }, [isHost, room.hostName])

  const leave = useCallback(() => {
    session.reset()
    void navigate({ to: '/' })
  }, [navigate])

  if (room.phase === 'ended' || gone) {
    return <Ended reason={gone ? 'host-left' : room.endReason} host={room.hostName} onDone={leave} />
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
        isHost={isHost}
        hostName={room.hostName}
        members={room.members}
        file={isHost ? file : room.hostFile}
        msgs={room.msgs}
        typing={room.typing}
        sendChat={room.sendChat}
        sendTyping={room.sendTyping}
        onEnd={leave}
        onMovieEnded={() => room.end('movie-ended')}
      />
    )
  }

  return (
    <Lobby
      code={code}
      me={name}
      isHost={isHost}
      hostName={room.hostName}
      members={room.members}
      file={isHost ? file : room.hostFile}
      onStart={room.start}
      onLeave={leave}
    />
  )
}
