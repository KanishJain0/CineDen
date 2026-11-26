import { useNavigate, useParams } from '@tanstack/react-router'
import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Bar, CenteredPage } from '@/components/cineden/Shell'
import { NameDialog } from '@/components/cineden/NameDialog'
import { session, useSession } from '@/lib/session'
import { openRoom } from '@/room/bus'

type Status = 'connecting' | 'gone' | 'full'

export function Join() {
  const { code } = useParams({ from: '/join/$code' })
  const navigate = useNavigate()
  const { name } = useSession()
  const [status, setStatus] = useState<Status>('connecting')
  const navigated = useRef(false)

  useEffect(() => {
    if (!name) return
    const id = crypto.randomUUID()
    const room = openRoom(code)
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
    // Probe, do not join: a closed room must not leave a phantom guest behind.
    room.post({ t: 'probe', id })

    // No host answered: the room closed or never existed (PLAN §20.1).
    const timer = window.setTimeout(() => {
      if (!navigated.current) setStatus('gone')
    }, 1600)

    return () => {
      window.clearTimeout(timer)
      off()
      room.close()
    }
  }, [code, name, navigate])

  return (
    <CenteredPage>
      <NameDialog open={!name} onCancel={() => void navigate({ to: '/' })} onDone={(value) => session.set({ name: value, isHost: false })} />
      <div className="mx-auto max-w-lg py-10 text-center">
        <p className="mb-4 font-hand text-2xl text-muted-foreground">a spot with your name on it</p>
        <h1 className="font-display text-4xl font-bold">
          Getting you comfy<span className="text-primary">.</span>
        </h1>
        <p className="mt-6 select-all border-y border-dashed py-6 font-mono text-4xl tracking-widest text-foreground">{code}</p>
        <div className="mx-auto mt-10 max-w-xs">
          {status === 'connecting' ? (
            <div className="space-y-3">
              <p className="text-sm">Connecting...</p>
              <Bar />
            </div>
          ) : (
            <div className="space-y-6">
              <p>
                {status === 'gone'
                  ? 'That room has ended. Rooms close when the movie does.'
                  : 'This room is full. It holds three people.'}
              </p>
              <Button variant="hero" size="xl" className="w-full" onClick={() => void navigate({ to: '/' })}>
                Back to start
              </Button>
            </div>
          )}
        </div>
      </div>
    </CenteredPage>
  )
}
