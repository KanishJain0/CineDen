import { Link } from '@tanstack/react-router'
import type { ReactNode } from 'react'
import { ArrowRight } from 'lucide-react'
import { APP_NAME } from '@cineden/protocol'
import { Button } from '@/components/ui/button'
import { Wordmark } from '@/components/cineden/Shell'

/**
 * The public page: what the product is, how a night runs, and what the relay's
 * twenty minutes mean. It is written for someone who was sent a link and has no
 * idea what any of it does — no jargon, no architecture, no feature grid
 * (RULES F9). The detail behind it stays in PLAN.md.
 */
function Section({ label, title, children }: { label: string; title: string; children: ReactNode }) {
  return (
    <section className="grid gap-3 border-t py-9 sm:grid-cols-[12rem_1fr] sm:gap-12">
      <div>
        <p className="font-hand text-xl text-primary">{label}</p>
        <h2 className="mt-1 font-display text-xl font-bold">{title}</h2>
      </div>
      <div className="space-y-3 text-sm leading-relaxed text-muted-foreground">{children}</div>
    </section>
  )
}

function Strong({ children }: { children: ReactNode }) {
  return <strong className="font-semibold text-foreground">{children}</strong>
}

export function How() {
  return (
    <div className="min-h-screen bg-background">
      <header className="flex h-20 items-center justify-between border-b px-6 sm:px-10">
        <Wordmark />
        <Button asChild variant="secondary" size="sm">
          <Link to="/">
            Start a movie night <ArrowRight />
          </Link>
        </Button>
      </header>

      <main className="mx-auto max-w-4xl px-6 pb-14 pt-10 sm:px-10">
        <p className="font-hand text-2xl text-primary">for anyone who was sent a link</p>
        <h1 className="mt-2 max-w-2xl font-display text-4xl font-extrabold leading-tight sm:text-5xl">
          What {APP_NAME} is, in one page
          <span className="text-primary">.</span>
        </h1>
        <p className="mt-4 max-w-2xl text-base leading-relaxed text-muted-foreground">
          Two or three people watch the same movie file, at the same second, at full quality. The file stays on the
          host's computer. It is never uploaded to us and never copied to anyone else's.
        </p>
        {/* §28.51: every promise on this page is about the build you are using,
            not about a version that does not exist yet. Saying so once keeps the
            page honest if a feature is ever added or removed. */}
        <p className="mt-3 text-sm text-muted-foreground">This page describes how it works today.</p>

        <div className="mt-10">
          <Section label="the idea" title="One file, shared as a picture">
            <p>
              You already have the movie. {APP_NAME} does not stream films from anywhere, sell anything, or keep a
              library. It connects your computers so one of you can show the others the file that is already on their
              disk.
            </p>
            <p>
              Whoever holds the file is the <Strong>host</Strong>. One or two friends join with a six-letter code or an
              invite link. The movie plays on everyone's screen at the same moment, in the original quality — the bytes
              your friend receives are exactly the bytes on your disk.
            </p>
            <p>
              Nothing about the movie is kept. There is no history, no library, no copy left behind, and when the movie
              ends or the host leaves the room is gone. Today you join with a name rather than with an account, and that
              name lives in the room and goes with it.
            </p>
          </Section>

          <Section label="getting set up" title="What the host needs">
            <p>
              A browser is not allowed to read a file out of a folder by itself. That is the only reason the{' '}
              <Strong>companion app</Strong> exists: a small helper for Windows that serves the one movie you hand it,
              on your own computer, to your own browser tab. It uploads nothing and knows nothing else.
            </p>
            <ol className="list-decimal space-y-2 pl-5">
              <li>
                Start the companion app with your movie. Drag the file into its window (or pass the path), press Enter,
                and it opens this site with the movie attached.
              </li>
              <li>Pick a name and create a room. You get a six-letter code and an invite link.</li>
              <li>Send the code to up to two friends. They open it, choose a name, and wait in the lobby.</li>
              <li>
                When everyone is in, press <Strong>Start movie</Strong>. Everyone sees the same frame at the same
                moment.
              </li>
            </ol>
            <p>
              A name is asked when you join and lives only in the room. Duplicate names are shown as "Alex (2)" so
              nobody is confused about who is talking.
            </p>
          </Section>

          <Section label="joining" title="If you were invited">
            <p>
              Open the link you were sent, or type the six-letter code on the front page, then choose a name. You will
              sit in the lobby until the host starts. If the movie is already running, you join at the exact point the
              host is at, not at the beginning.
            </p>
            <p>
              You do not need the companion app to watch. Only the host does, because only the host has the file.
            </p>
          </Section>

          <Section label="watching" title="Who holds the remote">
            <p>
              The host's controls are the room's controls. Play, pause, skipping and the timeline belong to them, and
              everyone else follows automatically — never more than a second behind. If someone's connection falls
              behind, the movie waits rather than letting them miss a scene.
            </p>
            <ul className="space-y-1.5">
              <li>
                <Strong>Space</Strong> play or pause (host) · <Strong>← →</Strong> five seconds ·{' '}
                <Strong>Shift + arrow</Strong> thirty seconds
              </li>
              <li>
                <Strong>M</Strong> mute the movie · <Strong>C</Strong> show or hide chat · <Strong>F</Strong> fullscreen
              </li>
              <li>
                Hold <Strong>V</Strong> to talk, if you have a microphone. The mic is only open while you hold it.
              </li>
            </ul>
            <p>
              The sidebar is the chat. Clicking the time beside a message jumps the host to that moment. The emoji row
              above the message field throws a reaction that floats over the movie for everyone; the pencil lets you
              swap those six for any you like, and they return to the defaults when the room closes. The smiley button
              puts emoji into a message.
            </p>
            <p>
              Your volume is yours alone. The speaker button sets the movie and the voices on their own sliders, and can
              mute either one without changing anyone else's. Each person's seat tile has its own mute for their voice,
              and the movie can duck by 6 dB while somebody talks — off until you turn it on.
            </p>
          </Section>

          <Section label="the relay" title="The twenty-minute limit, and why it exists">
            <p>
              Normally the movie travels straight from the host's computer to yours. That is the fast path, it has no
              time limit, and it is tried first every time.
            </p>
            <p>
              Some networks refuse to let two computers talk directly — a strict office firewall, a mobile carrier, two
              home routers that will not cooperate. For those, the connection falls back to a <Strong>relay server</Strong>{' '}
              that forwards the movie between you. It works, but it is the only part of {APP_NAME} that costs real
              money, so it comes with a free window.
            </p>
            <p>
              <Strong>The relay is free for twenty minutes per room.</Strong> The clock starts on the first byte that
              goes through it, not when the room opens, so time spent waiting or chatting is not spent. A network gets
              three of these sessions per day.
            </p>
            <p>
              The player always tells you which path you are on. A quiet <Strong>Direct</Strong> badge means the two
              computers found each other. <Strong>Relayed · N min left</Strong> means the movie is going through the
              relay and the clock is running.
            </p>
            <p>
              When the twenty minutes end, playback stops there rather than quietly running up a bill. To carry on,
              rejoin from a different network — a phone hotspot often connects directly, and a direct connection has no
              limit — or start a new room.
            </p>
          </Section>

          <Section label="the limits" title="What it does not do">
            <ul className="space-y-1.5">
              <li>There is nothing to sign up for. You choose a name when you join, and it is forgotten with the room.</li>
              <li>No uploads, no downloads, no library, no watch history. Guests never get a copy of the file.</li>
              <li>Three people per room, host included.</li>
              <li>Windows in Chrome, Edge or Firefox is the supported setup. Safari and phones are not supported yet.</li>
              <li>
                Because the movie goes straight between computers, the people in a room can see each other's IP
                addresses. That is the trade for having no server in the middle; the lobby says so too.
              </li>
            </ul>
            <p>
              The host needs enough upload speed for one copy of the movie per guest — roughly the movie's bitrate,
              doubled with two guests. A very high-bitrate 4K file can outrun what a browser can carry, and the player
              says so before it starts rather than stuttering through the film.
            </p>
          </Section>

          <Section label="when it breaks" title="The message is usually the fix">
            <p>
              Every failure names what happened and what to do next: the file moved, the browser cannot play this
              format, the connection is slower than the movie needs, the relay window is over. Read that line first —
              it is written to send you to the one thing that helps.
            </p>
          </Section>
        </div>

        <div className="mt-6 flex flex-wrap items-center justify-between gap-4 border-t pt-8">
          <p className="max-w-md text-sm text-muted-foreground">
            That is everything you need to know before the first movie. The rest is just pressing play.
          </p>
          <Button asChild variant="hero" size="xl">
            <Link to="/">
              Start a movie night <ArrowRight />
            </Link>
          </Button>
        </div>
      </main>
    </div>
  )
}
