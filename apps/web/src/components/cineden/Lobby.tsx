import { useEffect, useRef, useState } from 'react'
import { ArrowRight, MessageSquare, Popcorn, Send } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Wordmark } from './Shell'
import { MovieNightScene } from './MovieNightScene'
import { InviteCode } from './InviteCode'
import { LeaveButton } from './LeaveButton'
import { NewVersionNotice } from './NewVersionNotice'
import { formatSize } from '@/lib/format'
import type { ChatMessage, Member } from '@/room/bus'
import type { SessionFile } from '@/lib/session'

/** §21.2.3/§28.108: where the one-click install stands. */
export type UpdateState = 'idle' | 'installing' | 'failed' | 'blocked'

type Props = {
  code: string
  me: string
  /** This tab's room id, so a guest can tell itself from the other guest. */
  meId: string
  isHost: boolean
  hostName: string
  members: Member[]
  file: SessionFile | null
  /** §21.2: the newer companion release the host's app found, if any. */
  update?: string | null
  updateState?: UpdateState
  /** §21.3: a newer site build is waiting; it applies after the room ends. */
  newVersion?: boolean
  onInstallUpdate?: () => void
  /** §28.50: the waiting room's chat, which the movie does not inherit. */
  msgs: ChatMessage[]
  typing: { name: string; until: number } | null
  sendChat: (text: string, at: number) => void
  sendTyping: () => void
  onStart: () => void
  onLeave: () => void
}

export function Lobby({ code, me, meId, isHost, hostName, members, file, update, updateState = 'idle', newVersion = false, onInstallUpdate, msgs, typing, sendChat, sendTyping, onStart, onLeave }: Props) {
  const [draft, setDraft] = useState('')
  /**
   * §28.61: the list scrolls itself. `scrollIntoView` on a node inside it moves
   * *every* scrollable ancestor, the window included, so a message — a sent
   * one, or a notice — yanked the page, and on a phone it landed back at the
   * top. Setting `scrollTop` on this one box cannot move anything else.
   */
  const chatList = useRef<HTMLDivElement>(null)
  const viewers = members.filter((member) => member.role === 'viewer')

  useEffect(() => {
    const list = chatList.current
    if (list) list.scrollTop = list.scrollHeight
  }, [msgs])

  const send = () => {
    const text = draft.trim()
    if (!text) return
    // No movie has started, so there is no playhead for a message to point at.
    sendChat(text, 0)
    setDraft('')
  }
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
        <div className="flex items-center gap-3">
          {newVersion && <NewVersionNotice />}
          <LeaveButton onLeave={onLeave} />
        </div>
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

            {/* §28.50: the same chat the player has, so the waiting room is not
                a silent page with a sofa on it. It is discarded with the phase
                change, not carried into the movie. */}
            <div className="mt-7 overflow-hidden rounded-md border bg-card">
              <div className="flex items-center justify-between gap-2 border-b px-4 py-3">
                <span className="flex items-center gap-2 font-display text-sm font-semibold">
                  <MessageSquare className="size-4 text-primary" /> Couch chat
                </span>
                <span className="text-[10px] text-muted-foreground">Gone when the movie starts</span>
              </div>
              <div
                ref={chatList}
                role="region"
                aria-label="Chat messages"
                tabIndex={0}
                className="h-44 space-y-3 overflow-y-auto px-4 py-4"
              >
                {msgs.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No messages yet. Say hi while everyone settles in.</p>
                ) : (
                  msgs.map((message) =>
                    message.notice ? (
                      <p key={message.id} className="text-xs text-muted-foreground">
                        {message.text}
                      </p>
                    ) : (
                      <div key={message.id} className="animate-rise">
                        <p className={`text-xs font-semibold ${message.from === me ? 'text-mint' : ''}`}>{message.from}</p>
                        <p className="whitespace-pre-wrap break-words text-sm">{message.text}</p>
                      </div>
                    ),
                                  ))}
              </div>
              <div className="h-5 px-4 text-xs text-muted-foreground" role="status" aria-live="polite">
                {typing && typing.until > Date.now() ? `${typing.name} is typing...` : ''}
              </div>
              <div className="border-t p-3">
                <div className="flex items-end gap-2">
                  <textarea
                    rows={1}
                    maxLength={500}
                    value={draft}
                    aria-label="Message the room"
                    onChange={(event) => {
                      setDraft(event.target.value)
                      if (event.target.value.trim()) sendTyping()
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' && !event.shiftKey) {
                        event.preventDefault()
                        send()
                      }
                    }}
                    placeholder="Say something while you wait…"
                    className="field-sizing-content max-h-20 min-w-0 flex-1 resize-none rounded-md border bg-background px-3 py-2 text-sm placeholder:text-muted-foreground"
                  />
                  <Button variant="hero" size="icon" className="h-9 w-9" aria-label="Send message" disabled={!draft.trim()} onClick={send}>
                    <Send />
                  </Button>
                </div>
                <p className="mt-2 text-[11px] text-muted-foreground">Stays in this room. Never saved.</p>
              </div>
            </div>
          </div>
          <MovieNightScene members={couch} movie={file?.name ?? 'Waiting for the host to pick a movie'} />
        </div>
        <section className="mt-8 flex flex-wrap items-center justify-between gap-3 border-y py-4 text-xs text-muted-foreground">
          <p className="font-mono">{file ? `${formatSize(file.size)} · ${file.mime}` : 'No file shared yet'}</p>
          <p>Shared from {hostName || 'the host'}'s computer · never uploaded</p>
          {update && (
            <p className="text-primary">
              {updateState === 'installing' ? (
                `Installing companion ${update}. The room closes while it restarts.`
              ) : (
                <>
                  {updateState === 'blocked'
                    ? 'Another copy of the companion is still running. Close it first.'
                    : updateState === 'failed'
                      ? 'The update did not install.'
                      : `Update available: companion ${update}.`}{' '}
                  <button
                    type="button"
                    className="underline underline-offset-2 hover:text-foreground"
                    onClick={onInstallUpdate}
                  >
                    Update now
                  </button>{' '}
                  or{' '}
                  <a
                    className="underline underline-offset-2 hover:text-foreground"
                    href="https://github.com/KanishJain0/CineDen/releases"
                    target="_blank"
                    rel="noreferrer"
                  >
                    Get it
                  </a>
                </>
              )}
            </p>
          )}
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
