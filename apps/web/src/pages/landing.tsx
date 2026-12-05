import { Link, useNavigate } from '@tanstack/react-router'
import { useRef, useState } from 'react'
import { APP_NAME } from '@cineden/protocol'
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { CinemaCover, Wordmark } from '@/components/cineden/Shell'
import { ArrowRight, Play, Popcorn, Moon, Users, LockKeyhole, HelpCircle } from 'lucide-react'
import { NameDialog } from '@/components/cineden/NameDialog'
import { session } from '@/lib/session'

export function Landing() {
  const navigate = useNavigate()
  const [code, setCode] = useState('')
  const [asking, setAsking] = useState<null | 'join' | 'new'>(null)
  const [help, setHelp] = useState(false)
  const field = useRef<HTMLInputElement>(null)
  const ready = code.length === 6
  const clean = (value: string) => value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6)

  return (
    <div className="min-h-screen bg-background">
      <CinemaCover>
        <header className="flex h-20 items-center justify-between">
          <Wordmark />
          <div className="flex items-center gap-4">
            <span className="hidden items-center gap-2 rounded-full bg-background px-3 py-2 text-xs sm:flex">
              <Moon className="size-4" /> currently: off duty
            </span>
            {/* §28.58: the header sits on the photograph. The hero's dark red drops to
                2.8:1 over its dark window pane and the pale player red drops to 1.6:1
                over the cream blind, so the link wears the bright red on a backing of
                the page colour — the same pill as "currently: off duty" beside it.
                Phones put the photo at the bottom of the cover, under solid green, so
                there the link stays bare text in the bright red. */}
            <Link
              to="/how"
              className="rounded-full text-xs font-medium text-primary-bright underline-offset-4 hover:underline sm:bg-background sm:px-3 sm:py-2"
            >
              How it works
            </Link>
            <Button variant="quiet" size="icon" aria-label="Need a hand?" title="Need a hand?" onClick={() => setHelp(true)}>
              <HelpCircle />
            </Button>
          </div>
        </header>
        <div className="night-copy">
          <p className="mb-4 flex items-center gap-2 text-sm font-medium">
            <span className="h-2 w-2 rounded-full bg-ok" /> the group chat has plans tonight
          </p>
          <h1 className="night-title font-display font-extrabold">
            {APP_NAME.toLowerCase()}
            <span className="text-night-accent">.</span>
          </h1>
          <p className="mt-2 font-display text-3xl font-semibold sm:text-4xl">
            Less doing.
            <br />
            More hanging.
          </p>
          <p className="mt-4 max-w-72 text-sm leading-relaxed text-muted-foreground">
            One movie. Your favorite people.
            <br />
            Absolutely nowhere you need to be.
          </p>
          <Button variant="hero" size="xl" className="mt-6 gap-5" onClick={() => setAsking('new')}>
            <Play fill="currentColor" /> Start a movie night <ArrowRight />
          </Button>
          <p className="mt-3 font-hand text-2xl text-night-accent">you bring the movie, we'll save the seats</p>
        </div>
        <span className="absolute bottom-7 right-10 hidden rotate-[-6deg] font-hand text-3xl lg:block">the cat called dibs ↗</span>
      </CinemaCover>

      <main>
        <section className="mx-auto grid max-w-7xl items-center gap-6 px-6 py-8 sm:px-10 md:grid-cols-[1fr_1.1fr]">
          <div className="flex items-center gap-4">
            <span className="grid size-14 shrink-0 place-items-center rounded-full border-2 border-foreground">
              <Popcorn className="size-7" />
            </span>
            <div>
              <p className="font-hand text-2xl text-muted-foreground">got the invite?</p>
              <h2 className="font-display text-2xl font-bold">Come on in.</h2>
            </div>
          </div>
          <form
            className="min-w-0"
            onSubmit={(event) => {
              event.preventDefault()
              if (ready) setAsking('join')
            }}
          >
            <label htmlFor="code" className="mb-2 block text-xs font-medium text-muted-foreground">
              Your six-character room code
            </label>
            <div className="flex gap-2">
              {/* §28.27: not a controlled field. Writing the value back on every
                  keystroke interrupted a phone keyboard mid-composition, and the
                  composition then replaced what was already there — typing a
                  digit left only that digit. The text stays as the keyboard
                  wrote it; `code` and the tidy-up on blur are what the app reads. */}
              <input
                id="code"
                ref={field}
                autoComplete="off"
                autoCapitalize="characters"
                autoCorrect="off"
                spellCheck={false}
                maxLength={6}
                defaultValue=""
                onChange={(event) => setCode(clean(event.target.value))}
                onBlur={() => {
                  if (field.current) field.current.value = clean(field.current.value)
                }}
                placeholder="K7M2QF"
                className="h-12 min-w-0 flex-1 rounded-md border border-foreground/30 bg-card px-4 font-mono text-lg uppercase placeholder:text-muted-foreground/60"
              />
              <Button type="submit" variant="secondary" size="xl" disabled={!ready}>
                Join room <ArrowRight />
              </Button>
            </div>
          </form>
        </section>
        <footer className="border-t">
          <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-6 py-5 text-xs text-muted-foreground sm:px-10">
            <span className="flex items-center gap-2">
              <Users className="size-4" /> You + two friends. That's the whole guest list.
            </span>
            {/* §28.52: today-scoped, like the /how page. An absolute here would
                be a promise about builds that do not exist yet. */}
            <span className="flex items-center gap-2">
              <LockKeyhole className="size-4" /> Today: no accounts, nothing stored.
            </span>
            <Link to="/how" className="underline-offset-4 hover:text-foreground hover:underline">
              What this is, and how the relay limit works
            </Link>
          </div>
        </footer>
      </main>

      <NameDialog
        open={asking !== null}
        onCancel={() => setAsking(null)}
        onDone={(name) => {
          const creating = asking === 'new'
          session.set({ name, isHost: creating })
          setAsking(null)
          if (creating) void navigate({ to: '/new' })
          else void navigate({ to: '/join/$code', params: { code } })
        }}
      />

      <Dialog open={help} onOpenChange={setHelp}>
        <DialogContent className="max-w-[400px] rounded-lg">
          <DialogTitle className="font-display text-2xl">Movie night, minus the fuss.</DialogTitle>
          <DialogDescription asChild>
            <ol className="list-decimal space-y-2 pl-5 text-sm">
              <li>Start the companion helper on your movie, then create a room.</li>
              <li>Send the six-character code to up to two friends.</li>
              <li>Watch together, in sync. Nothing is uploaded or saved.</li>
            </ol>
            <p className="mt-3 text-sm">
              <Link to="/how" className="underline underline-offset-2 hover:text-foreground">
                The whole thing in one page
              </Link>
            </p>
          </DialogDescription>
        </DialogContent>
      </Dialog>
    </div>
  )
}
