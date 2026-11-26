import { useState } from 'react'
import { Copy, Check, Link } from 'lucide-react'
import { Button } from '@/components/ui/button'

export function InviteCode({ code }: { code: string }) {
  const [copied, setCopied] = useState<'code' | 'link' | null>(null)
  const link = `${window.location.origin}/join/${code}`
  const copy = (what: 'code' | 'link') => {
    navigator.clipboard?.writeText(what === 'code' ? code : link).catch(() => {})
    setCopied(what)
    setTimeout(() => setCopied(null), 2000)
  }
  return (
    <div>
      <p className="font-display text-xl font-semibold">Send the group chat this</p>
      <p className="mt-2 text-sm text-muted-foreground">Share this code with up to two friends</p>
      <div className="my-5 flex items-center justify-between gap-2 rounded-md border-2 border-dashed border-foreground/30 bg-card px-4 py-5">
        <span className="select-all font-mono text-3xl font-bold tracking-wide text-foreground sm:text-4xl">{code}</span>
        <Button variant="quiet" size="icon" aria-label="Copy code" onClick={() => copy('code')}>
          {copied === 'code' ? <Check className="text-ok" /> : <Copy />}
        </Button>
      </div>
      <div className="mt-3 flex gap-2 text-sm">
        <Button variant="outline" size="sm" onClick={() => copy('link')}>
          <Link />
          {copied === 'link' ? 'Copied' : 'Copy link'}
        </Button>
      </div>
      <p className="mt-4 break-all font-mono text-[11px] text-muted-foreground">{link}</p>
    </div>
  )
}
