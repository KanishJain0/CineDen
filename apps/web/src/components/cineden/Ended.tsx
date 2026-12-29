import { ArrowRight, Moon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { CenteredPage } from './Shell'
import { NewVersionNotice } from './NewVersionNotice'
import type { EndReason } from '@/room/bus'

type Props = { reason: EndReason; host: string; self?: boolean; newVersion?: boolean; onDone: () => void }

export function Ended({ reason, host, self = false, newVersion = false, onDone }: Props) {
  const line =
    reason === 'movie-ended'
      ? "That's the end."
      : reason === 'host-left'
        ? host
          ? `${host} closed the room.`
          : 'That room has ended.'
        : reason === 'update'
          ? self
            ? 'Companion update installing. Open the new link in the companion window to make a room.'
            : `${host || 'The host'} closed the room to install a companion update.`
          : 'Room closed.'

  return (
    <CenteredPage>
      <div className="mx-auto max-w-xl py-10">
        <Moon className="mb-8 size-12 text-primary" />
        <p className="mb-3 font-hand text-2xl text-primary">same couch, next time?</p>
        <h1 className="font-display text-5xl font-bold sm:text-6xl">Same time next time?</h1>
        <p className="mt-4 font-medium">{line}</p>
        <p className="mt-3 text-muted-foreground">Nothing was saved. Codes and messages are gone.</p>
        {newVersion && <NewVersionNotice className="mt-6" />}
        <Button variant="hero" size="xl" className="mt-8" onClick={onDone}>
          Back to start <ArrowRight />
        </Button>
      </div>
    </CenteredPage>
  )
}
