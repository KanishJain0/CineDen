import { ArrowRight, Popcorn } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Wordmark } from './Shell'
import { MovieNightScene } from './MovieNightScene'
import { InviteCode } from './InviteCode'
import { LeaveButton } from './LeaveButton'
import { formatSize } from '@/lib/format'
import type { Member } from '@/room/bus'
import type { SessionFile } from '@/lib/session'

type Props = {
  code: string
  me: string
  /** This tab's room id, so a guest can tell itself from the other guest. */
  meId: string
  isHost: boolean
  hostName: string
  members: Member[]
  file: SessionFile | null
  onStart: () => void
  onLeave: () => void
}

export function Lobby({ code, me, meId, isHost, hostName, members, file, onStart, onLeave }: Props) {
  const viewers = members.filter((member) => member.role === 'viewer')
  const guestJoined = viewers.length > 0
  // Everyone but this tab, host included: a guest must see the third person
  // too, not just the host and itself.
  const others = viewers.filter((member) => member.id !== meId)

  const couch = isHost
    ? [{ name: me, role: 'Host', you: true }, ...others.map((member) => ({ name: member.name, role: '', you: false }))]
    : [
        { name: hostName || 'the host', role: 'Host', you: false },
        { name: me, role: '', you: true },
        ...others.map((member) => ({ name: member.name, role: '', you: false })),
      ]

  return (
    <div className="min-h-screen bg-marquee">
      <header className="flex items-center justify-between border-b px-6 py-5 sm:px-10">
        <Wordmark />
        <LeaveButton onLeave={onLeave} />
      </header>
      <main className="mx-auto max-w-6xl animate-rise px-6 pb-12 pt-7 sm:px-10">
        <div className="mb-7 flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="mb-2 flex items-center gap-2 font-hand text-2xl text-muted-foreground">
              <Popcorn className="size-5" /> officially off the clock
            </p>
            <h1 className="font-display text-4xl font-extrabold sm:text-5xl">This is your couch now.</h1>
            <p className="mt-3 text-muted-foreground">Stretch out. Get the snacks. Your people are on their way.</p>
          </div>
          <span className="flex items-center gap-2 text-xs font-medium text-ok">
            <span className="size-2 rounded-full bg-ok" /> Room open
          </span>
        </div>
        <div className="grid gap-10 md:grid-cols-[0.85fr_1.4fr] md:gap-14">
          <div className="border-b pb-8 md:border-b-0 md:border-r md:pb-0 md:pr-10">
            <InviteCode code={code} />
          </div>
          <MovieNightScene members={couch} movie={file?.name ?? 'Waiting for the host to pick a movie'} />
        </div>
        <section className="mt-8 flex flex-wrap items-center justify-between gap-3 border-y py-4 text-xs text-muted-foreground">
          <p className="font-mono">{file ? `${formatSize(file.size)} · ${file.mime}` : 'No file shared yet'}</p>
          <p>Shared from {hostName || 'the host'}'s computer · never uploaded</p>
        </section>

        <div className="mt-6 flex flex-col-reverse items-start justify-between gap-6 sm:flex-row sm:items-center">
          <p className="max-w-sm text-xs leading-relaxed text-muted-foreground">
            You'll see each other's IP addresses, because the video goes straight between you.
          </p>
          {isHost ? (
            <div className="flex flex-wrap items-center gap-3">
              {!guestJoined && <span className="text-sm text-muted-foreground">Waiting for someone to join</span>}
              <Button variant="hero" size="xl" disabled={!guestJoined} onClick={onStart}>
                Start movie <ArrowRight />
              </Button>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">Waiting for {hostName || 'the host'} to start.</p>
          )}
        </div>
      </main>
    </div>
  )
}
