import { useState } from 'react'
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'

export function LeaveButton({ onLeave }: { onLeave: () => void }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button variant="quiet" size="sm" onClick={() => setOpen(true)}>
        Leave
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-[360px] rounded-lg">
          <DialogTitle className="font-display text-2xl">Leave the room?</DialogTitle>
          <DialogDescription>You can rejoin with the code while the room is open.</DialogDescription>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setOpen(false)}>
              Stay
            </Button>
            <Button variant="destructive" onClick={onLeave}>
              Leave
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}
