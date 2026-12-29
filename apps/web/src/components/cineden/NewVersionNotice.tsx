/**
 * §21.3: a discreet notice that a newer site build is waiting. It reloads
 * nothing; the room applies the new build after the room ends.
 */
export function NewVersionNotice({ className = '' }: { className?: string }) {
  return (
    <span
      role="status"
      className={`inline-flex items-center gap-1.5 rounded-full border border-border px-2 py-0.5 font-mono text-[10px] tracking-wide text-muted-foreground ${className}`}
    >
      New version ready
    </span>
  )
}
