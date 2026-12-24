import { useState } from 'react'
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'

export function NameDialog({ open, onCancel, onDone }: { open: boolean; onCancel: () => void; onDone: (name: string) => void }) {
  const [value, setValue] = useState('')
  const [error, setError] = useState(false)
  const submit = () => {
    if (!value.trim()) return setError(true)
    onDone(value.trim())
  }
  return (
    <Dialog open={open} onOpenChange={(open) => !open && onCancel()}>
      <DialogContent className="max-w-[400px] rounded-lg border-border bg-popover p-7">
        <DialogTitle className="font-display text-2xl">What should we call you?</DialogTitle>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            submit()
          }}
          className="space-y-3"
        >
          <div className="relative">
            <Input
              autoFocus
              maxLength={24}
              value={value}
              onChange={(event) => {
                setValue(event.target.value)
                setError(false)
              }}
              placeholder="Your name"
              aria-invalid={error}
              className="h-12 rounded-md text-base"
            />
            {value.length > 20 && (
              <span className="absolute right-3 top-3.5 font-mono text-xs text-muted-foreground">{value.length}/24</span>
            )}
          </div>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              A name, so people know who's talking.
            </p>
          )}
          <Button type="submit" variant="hero" size="xl" className="w-full">
            Continue
          </Button>
          <DialogDescription className="text-center text-xs">
            Only people in this room see it. It's gone when the room closes.
          </DialogDescription>
        </form>
      </DialogContent>
    </Dialog>
  )
}
