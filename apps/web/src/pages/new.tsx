import { useNavigate } from '@tanstack/react-router'
import { useCallback, useEffect, useState } from 'react'
import { Check, Film, RefreshCw } from 'lucide-react'
import type { CompanionHealth, CompanionStat } from '@cineden/protocol'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog'
import { CenteredPage } from '@/components/cineden/Shell'
import { NameDialog } from '@/components/cineden/NameDialog'
import { formatSize, makeCode, middleTruncate } from '@/lib/format'
import { session, useSession, type SessionFile } from '@/lib/session'
import { companionBase, isAppOutdated } from '@/engine/pair'
import { launchFragment, pairing, recheckPairing } from '@/lib/pairing'

function Step({ n, title, done, locked, children }: { n: number; title: string; done: boolean; locked?: boolean; children: React.ReactNode }) {
  return (
    <section className={`border-t py-6 transition-opacity ${locked ? 'pointer-events-none opacity-40' : ''}`}>
      <div className="mb-4 flex items-center gap-3">
        <span
          className={`grid size-7 place-items-center rounded-full text-xs font-bold ${
            done ? 'bg-primary text-primary-foreground' : 'bg-secondary text-secondary-foreground'
          }`}
        >
          {done ? <Check className="size-4" /> : n}
        </span>
        <h2 className="font-semibold">{title}</h2>
      </div>
      {children}
    </section>
  )
}

export function NewRoom() {
  const navigate = useNavigate()
  const { name } = useSession()
  const [connected, setConnected] = useState<'checking' | 'ready' | 'missing' | 'outdated'>('checking')
  const [file, setFile] = useState<SessionFile | null>(null)
  const [help, setHelp] = useState(false)

  const check = useCallback(async () => {
    const { pair } = recheckPairing()
    if (!pair) {
      setConnected('missing')
      setFile(null)
      return
    }
    setConnected('checking')
    try {
      // §21.4: the companion states its protocol in /health; one below the
      // site's minimum gets app-outdated instead of a half-working room.
      const health = await fetch(`http://127.0.0.1:${pair.port}/health`, { cache: 'no-store' })
      if (!health.ok) throw new Error(`HTTP ${health.status}`)
      const info = (await health.json()) as CompanionHealth
      if (isAppOutdated(info.protocol)) {
        setFile(null)
        setConnected('outdated')
        return
      }
      const response = await fetch(`${companionBase(pair)}/stat`, { cache: 'no-store' })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const stat = (await response.json()) as CompanionStat
      setFile({ name: stat.name, size: stat.size, mime: stat.mime })
      setConnected('ready')
    } catch {
      setFile(null)
      setConnected('missing')
    }
  }, [])

  useEffect(() => {
    void check()
  }, [check])

  const create = () => {
    if (!file) return
    session.set({ isHost: true, file })
    // The role rides along in the fragment so a reload returns as the host. The
    // pairing fragment goes with it: client navigation would otherwise drop it,
    // and a reloaded host needs it to reach the companion again.
    const pairHash = launchFragment()
    const hash = pairHash ? `${pairHash}&host=1` : 'host=1'
    void navigate({ to: '/room/$code', params: { code: makeCode() }, hash })
  }

  return (
    <CenteredPage>
      <NameDialog open={!name} onCancel={() => void navigate({ to: '/' })} onDone={(value) => session.set({ name: value, isHost: true })} />

      <p className="mb-3 font-hand text-2xl text-primary">first, the important question…</p>
      <h1 className="mb-3 font-display text-4xl font-bold sm:text-5xl">What are we putting on?</h1>
      <p className="mb-8 text-muted-foreground">Pick your movie. We'll handle the comfy part.</p>
      <div>
        <Step n={1} title="Tonight's movie" done={Boolean(file)}>
          {file ? (
            <div className="flex items-center gap-3 rounded-md bg-secondary p-4 text-secondary-foreground">
              <Film className="size-5 shrink-0 text-secondary-foreground" />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium break-all" title={file.name}>
                  {middleTruncate(file.name, 48)}
                </p>
                <p className="font-mono text-xs text-secondary-foreground/80">
                  {formatSize(file.size)} · {file.mime}
                </p>
              </div>
              <Button variant="link" size="sm" className="shrink-0 text-secondary-foreground" onClick={() => setHelp(true)}>
                Change
              </Button>
            </div>
          ) : (
            <div className="flex flex-col items-start gap-3 rounded-md border border-dashed bg-card p-6">
              <p className="text-sm text-muted-foreground">
                The companion app is the only thing that can read a movie off this computer. It serves the file to this page
                and nothing else.
              </p>
              <Button variant="secondary" size="sm" onClick={() => setHelp(true)}>
                Where do I get it?
              </Button>
            </div>
          )}
          <p className="mt-3 text-xs text-muted-foreground">It stays on this computer. Nothing is uploaded.</p>
        </Step>

        <Step n={2} title="Companion app" done={connected === 'ready'} locked={!file && connected === 'ready'}>
          <div role="status" className="flex items-center gap-2 text-sm">
            <span className={`size-2 rounded-full ${connected === 'ready' ? 'bg-ok' : 'bg-primary'}`} />
            {connected === 'ready' ? (
              <span>
                Connected · serving <span className="text-muted-foreground">{file && middleTruncate(file.name, 24)}</span>
              </span>
            ) : connected === 'checking' ? (
              <span>Checking for the companion app.</span>
            ) : connected === 'outdated' ? (
              <span>Your companion app is out of date. Update it to continue.</span>
            ) : (
              <span>The companion app isn't running. Open it, then try again.</span>
            )}
          </div>
          {connected === 'missing' && (
            <div className="mt-3 flex items-center gap-3">
              <Button variant="secondary" size="sm" onClick={() => void check()}>
                <RefreshCw /> Check again
              </Button>
              <Button variant="link" size="sm" onClick={() => setHelp(true)}>
                Where do I get it?
              </Button>
            </div>
          )}
          {connected === 'outdated' && (
            <div className="mt-3 flex items-center gap-3">
              <Button variant="secondary" size="sm" onClick={() => void check()}>
                <RefreshCw /> Check again
              </Button>
              <a
                className="text-sm underline underline-offset-2 hover:text-foreground"
                href="https://github.com/KanishJain0/CineDen/releases"
                target="_blank"
                rel="noreferrer"
              >
                Get it
              </a>
            </div>
          )}
          {connected === 'checking' && (
            <div className="mt-4 h-0.5 overflow-hidden rounded bg-border">
              <div className="h-full w-1/3 animate-indeterminate bg-primary" />
            </div>
          )}
        </Step>

        {file && file.size > 4 * 1024 ** 3 && (
          <p className="text-sm text-muted-foreground">
            This MP4 was made with an older format and breaks above 4 GB. Repackaging it fixes it without losing quality.
          </p>
        )}

        <Button variant="hero" size="xl" className="mt-6 w-full sm:w-64" disabled={connected !== 'ready' || !file} onClick={create}>
          Create room
        </Button>
      </div>

      <Dialog open={help} onOpenChange={setHelp}>
        <DialogContent className="max-w-[400px] rounded-lg">
          <DialogTitle className="font-display text-2xl">The companion app</DialogTitle>
          <DialogDescription>
            A small helper that lets this page read your movie file without uploading it. Start it, drag the movie into
            its window (or drop the file onto the app), press Enter, then open the link it prints.
          </DialogDescription>
          <p className="font-mono text-xs text-muted-foreground">cineden-companion.exe "D:\Movies\movie.mkv"</p>
          <p className="text-xs text-muted-foreground">
            Newer builds are on the{' '}
            <a
              className="underline underline-offset-2 hover:text-foreground"
              href="https://github.com/KanishJain0/CineDen/releases"
              target="_blank"
              rel="noreferrer"
            >
              releases page
            </a>
            .
          </p>
        </DialogContent>
      </Dialog>
    </CenteredPage>
  )
}
