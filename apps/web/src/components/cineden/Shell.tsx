import { Link } from '@tanstack/react-router'
import { APP_NAME } from '@cineden/protocol'
import type { ReactNode } from 'react'
import { Moon, Sofa } from 'lucide-react'

export function CinemaCover({ compact = false, children }: { compact?: boolean; children?: ReactNode }) {
  return (
    <section className={`night-theme relative overflow-hidden bg-background text-foreground ${compact ? 'h-40' : 'night-cover'}`}>
      <img
        src="/off-duty-night.webp"
        alt="A sleepy cat on a lavender couch, popcorn and slippers ready for movie night"
        className="absolute inset-0 h-full w-full object-cover object-right sm:object-center"
      />
      {children && <div className="relative mx-auto h-full max-w-7xl px-6 sm:px-10">{children}</div>}
    </section>
  )
}

export function Wordmark() {
  return (
    <Link to="/" className="inline-flex items-center gap-2 rounded-md" aria-label={`${APP_NAME} home`}>
      <Sofa className="size-7" strokeWidth={2.5} />
      <span className="font-display text-2xl font-extrabold lowercase">
        {APP_NAME}
        <span className="text-primary">.</span>
      </span>
    </Link>
  )
}

export function CenteredPage({ children, footer }: { children: ReactNode; footer?: ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col bg-background">
      <header className="flex items-center justify-between border-b px-6 py-5 sm:px-10">
        <Wordmark />
        <span className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
          <Moon className="size-4" /> off-duty, together
        </span>
      </header>
      <main className="mx-auto flex w-full max-w-3xl flex-1 items-center px-6 py-10 sm:px-10">
        <div className="w-full animate-rise">{children}</div>
      </main>
      {footer}
    </div>
  )
}

export function Bar() {
  return (
    <div className="h-1 w-full overflow-hidden rounded-full bg-border">
      <div className="h-full w-1/3 animate-indeterminate bg-primary" />
    </div>
  )
}

export function Seat({ name, size = 'md' }: { name: string; size?: 'sm' | 'md' }) {
  return (
    <span
      className={`grid shrink-0 place-items-center rounded-full bg-secondary font-display font-bold text-secondary-foreground ${
        size === 'sm' ? 'size-6 text-[11px]' : 'size-10 text-sm'
      }`}
    >
      {name.slice(0, 1).toUpperCase()}
    </span>
  )
}
