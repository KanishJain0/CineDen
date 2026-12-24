import { useEffect, useRef, useState } from 'react'
import { formatTime } from '@/lib/format'
import {
  SPRITE_COLS,
  SPRITE_TILE_H,
  SPRITE_TILE_W,
  SPRITE_TILES,
  type SpriteSheet,
} from '@/lib/sprite'

type Props = {
  duration: number
  /** This element's playhead, in seconds. */
  time: number
  isHost: boolean
  /** Where the host is, for the marker a guest sees on the same bar. */
  hostPct: number | null
  hostName: string
  /** A host seek; the caller clamps and announces it as a jump. */
  onSeek: (target: number) => void
  /** The host's sprite sheet, and a counter that rises as its tiles arrive. */
  sheet: SpriteSheet | null
  version: number
  /** §28.82: the first hover or drag, which is what starts building the sheet. */
  onInteract?: () => void
}

/**
 * §28.81: the timeline. It used to take a click only, so the host could pick a
 * spot but not drag to one. Pointer capture makes it a slider: press, drag and
 * release seeks once, and a plain click is the same gesture without movement.
 *
 * While the pointer is over the bar or dragging it, a preview shows the time
 * and, once the sprite sheet has that frame, the picture at that spot. The
 * sheet is built on the host only (see `lib/sprite.ts`).
 *
 * §28.85: a hover does not move the red fill or thumb — they stay on the
 * playing position. Hovering shows a translucent ghost at the pointer instead;
 * the red slider follows the pointer only from press to release.
 */
export function Timeline({ duration, time, isHost, hostPct, hostName, onSeek, sheet, version, onInteract }: Props) {
  const bar = useRef<HTMLDivElement>(null)
  const dragging = useRef(false)
  const asked = useRef(false)
  const interact = () => {
    if (asked.current) return
    asked.current = true
    onInteract?.()
  }
  /** Fraction under the pointer: hover for a mouse, or the drag position. */
  const [hoverAt, setHoverAt] = useState<number | null>(null)
  /** Fraction while the pointer is held down; null when not dragging. */
  const [dragAt, setDragAt] = useState<number | null>(null)
  const [bubbleLeft, setBubbleLeft] = useState(0)
  const preview = useRef<HTMLCanvasElement>(null)

  const usable = isHost && Number.isFinite(duration) && duration > 0

  const fractionAt = (clientX: number) => {
    const rect = bar.current?.getBoundingClientRect()
    if (!rect || rect.width <= 0) return 0
    return Math.min(1, Math.max(0, (clientX - rect.left) / rect.width))
  }
  const targetAt = (fraction: number) => Math.max(0, Math.min(fraction * duration, duration - 0.25))

  /** Follow the pointer and keep the preview box inside the bar's ends. */
  const track = (clientX: number) => {
    const rect = bar.current?.getBoundingClientRect()
    const fraction = fractionAt(clientX)
    setHoverAt(fraction)
    if (rect) {
      const half = SPRITE_TILE_W / 2
      setBubbleLeft(Math.min(Math.max(rect.width - half, half), Math.max(half, fraction * rect.width)))
    }
  }

  const down = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!usable) return
    if (event.pointerType === 'mouse' && event.button !== 0) return
    interact()
    event.preventDefault()
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
      // A pointer already gone cannot be captured; the drag still works.
    }
    dragging.current = true
    setDragAt(fractionAt(event.clientX))
    track(event.clientX)
  }
  const move = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!usable) return
    // A touch has no hover: only a held finger shows the preview.
    if (dragging.current || event.pointerType !== 'touch') {
      interact()
      if (dragging.current) setDragAt(fractionAt(event.clientX))
      track(event.clientX)
    }
  }
  const up = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging.current || !usable) return
    dragging.current = false
    const fraction = fractionAt(event.clientX)
    setHoverAt(null)
    setDragAt(null)
    onSeek(targetAt(fraction))
  }
  const cancel = () => {
    dragging.current = false
    setHoverAt(null)
    setDragAt(null)
  }

  const active = usable ? hoverAt : null
  // §28.85: the red fill and thumb follow the playhead, and the pointer only
  // while a press is held. A hover gets its own translucent ghost instead.
  const playedPct = duration > 0 ? Math.min(100, Math.max(0, (time / duration) * 100)) : 0
  const shownPct = usable && dragAt !== null ? dragAt * 100 : playedPct
  const ghostPct = usable && hoverAt !== null && dragAt === null ? hoverAt * 100 : null
  const ariaTime = usable && dragAt !== null ? targetAt(dragAt) : time
  const previewTime = active !== null ? targetAt(active) : 0
  const tile =
    active !== null && sheet && duration > 0
      ? Math.min(SPRITE_TILES - 1, Math.max(0, Math.floor((active * duration) / sheet.interval)))
      : -1
  const hasTile = tile >= 0 && sheet !== null && tile < sheet.ready

  // Draw the one tile for the hovered time. Reading from `sheet.canvas` into
  // the small preview canvas works even when the video is cross-origin; the
  // sheet itself is never read back.
  useEffect(() => {
    const canvas = preview.current
    if (!canvas || !hasTile || !sheet || tile < 0) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const sx = (tile % SPRITE_COLS) * SPRITE_TILE_W
    const sy = Math.floor(tile / SPRITE_COLS) * SPRITE_TILE_H
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(sheet.canvas, sx, sy, SPRITE_TILE_W, SPRITE_TILE_H, 0, 0, canvas.width, canvas.height)
  }, [hasTile, sheet, tile, version])

  return (
    <div
      ref={bar}
      role={usable ? 'slider' : undefined}
      tabIndex={usable ? 0 : undefined}
      aria-label={usable ? 'Movie timeline' : undefined}
      aria-valuemin={usable ? 0 : undefined}
      aria-valuemax={usable ? Math.round(duration) : undefined}
      aria-valuenow={usable ? Math.round(ariaTime) : undefined}
      aria-valuetext={usable ? formatTime(ariaTime) : undefined}
      className={`group relative h-6 min-w-0 flex-1 touch-none select-none ${usable ? 'cursor-pointer' : ''}`}
      onKeyDown={(event) => {
        if (!usable) return
        const step = event.shiftKey ? 30 : 5
        let next: number | null = null
        if (event.key === 'ArrowRight') next = Math.max(0, Math.min(duration - 0.25, time + step))
        else if (event.key === 'ArrowLeft') next = Math.max(0, time - step)
        else if (event.key === 'Home') next = 0
        else if (event.key === 'End') next = Math.max(0, duration - 0.25)
        if (next === null) return
        // §28.105: the timeline is a real slider: arrows, Shift+arrows, Home and
        // End move it here, and do not also reach the window's seek shortcut.
        event.preventDefault()
        event.stopPropagation()
        onSeek(next)
      }}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={cancel}
      onPointerLeave={() => {
        if (!dragging.current) setHoverAt(null)
      }}
    >
      {active !== null && (
        <div
          className="pointer-events-none absolute bottom-6 z-30 -translate-x-1/2 overflow-hidden rounded-md border bg-background"
          style={{ left: bubbleLeft }}
        >
          {hasTile ? (
            <canvas
              ref={preview}
              width={SPRITE_TILE_W}
              height={SPRITE_TILE_H}
              className="block h-[90px] w-[160px]"
            />
          ) : (
            <div className="grid h-[90px] w-[160px] place-items-center px-2 text-center text-[10px] text-muted-foreground">
              Preview loading…
            </div>
          )}
          <p className="border-t px-1.5 py-0.5 text-center font-mono text-[10px] text-foreground">
            {formatTime(previewTime)}
          </p>
        </div>
      )}
      <div className="absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-border" />
      {ghostPct !== null && (
        <div
          className="pointer-events-none absolute left-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-butter/40"
          style={{ width: `${ghostPct}%` }}
        />
      )}
      <div
        className="pointer-events-none absolute left-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-butter"
        style={{ width: `${shownPct}%` }}
      />
      <div
        className={`pointer-events-none absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-primary transition-opacity ${
          active !== null ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
        }`}
        style={{ left: `${shownPct}%` }}
      />
      {ghostPct !== null && (
        <div
          className="pointer-events-none absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-primary/40"
          style={{ left: `${ghostPct}%` }}
        />
      )}
      {hostPct !== null && (
        <div className="pointer-events-none absolute -top-2 flex -translate-x-1/2 flex-col items-center" style={{ left: `${hostPct}%` }}>
          <span className="font-mono text-[9px] text-muted-foreground">{(hostName || 'H').slice(0, 1)}</span>
          <span className="h-3 w-0.5 bg-ok" />
        </div>
      )}
    </div>
  )
}
