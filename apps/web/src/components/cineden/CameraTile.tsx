import { useEffect, useRef, useState } from 'react'
import { ChevronLeft } from 'lucide-react'

type Props = {
  stream: MediaStream
  /** The seat's name, for the label and for the screen reader. */
  name: string
  /** Which tile this is, so several do not start exactly on top of each other. */
  index: number
  /**
   * §14.3/§28.56: a tile in the chat's own column instead of over the movie.
   * It has nowhere to be dragged to, so it does not listen for pointers.
   */
  inline?: boolean
}

/**
 * §14.3's tile: a small picture-in-picture that never covers the movie's
 * subtitles area by default (bottom-right, lifted by its index) and can be
 * dragged anywhere inside the stage. Dragging is pointer events, not HTML
 * drag-and-drop: the video has to follow the finger, and a phone has no drag
 * image.
 *
 * §28.56: when the chat is open the camera lives in that column instead, so a
 * preview never sits on the film. There it is an ordinary block: no absolute
 * position, no dragging, and the stage's click-to-pause never sees it.
 *
 * §28.72: with the chat closed a camera sits on the film for as long as
 * somebody else's camera is on, and a guest may want the film. Swiping the tile
 * past the right edge puts it away — the edge keeps one thin tab per hidden
 * tile, and the tab brings that picture back. The tab is the only thing on the
 * stage that still says the camera exists, so a hidden tile is never lost.
 */
export function CameraTile({ stream, name, index, inline = false }: Props) {
  const box = useRef<HTMLDivElement>(null)
  const media = useRef<HTMLVideoElement>(null)
  const grab = useRef<{ dx: number; dy: number } | null>(null)
  const [at, setAt] = useState<{ x: number; y: number } | null>(null)
  const [hidden, setHidden] = useState(false)

  useEffect(() => {
    const element = media.current
    if (!element) return
    element.srcObject = stream
    return () => {
      element.srcObject = null
    }
  }, [stream])

  const down = (event: React.PointerEvent<HTMLDivElement>) => {
    const rect = box.current?.getBoundingClientRect()
    if (!rect) return
    grab.current = { dx: event.clientX - rect.left, dy: event.clientY - rect.top }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  const move = (event: React.PointerEvent<HTMLDivElement>) => {
    const held = grab.current
    const element = box.current
    if (!held || !element) return
    const bounds = (element.offsetParent as HTMLElement | null)?.getBoundingClientRect()
    if (!bounds) return
    // §28.72: the tile may be dragged out of the stage's right edge — that is
    // how it is put away — but never past the other three, where a picture
    // could not be found again.
    const x = Math.min(Math.max(-element.offsetWidth + 24, event.clientX - bounds.left - held.dx), bounds.width - 24)
    const y = Math.min(Math.max(0, event.clientY - bounds.top - held.dy), Math.max(0, bounds.height - element.offsetHeight))
    setAt({ x, y })
  }

  const up = () => {
    const element = box.current
    const bounds = (element?.offsetParent as HTMLElement | null)?.getBoundingClientRect()
    const rect = element?.getBoundingClientRect()
    grab.current = null
    if (!element || !bounds || !rect) return
    // Mostly past the edge: the guest let go of it there, which means "away".
    if (rect.left > bounds.left + bounds.width * 0.6 || rect.right > bounds.right + 8) {
      setHidden(true)
      setAt(null)
    }
  }

  if (hidden && !inline) {
    return (
      <button
        type="button"
        onClick={() => {
          setHidden(false)
          setAt(null)
        }}
        aria-label={`Show ${name}'s camera`}
        title={`Show ${name}'s camera`}
        style={{ top: `calc(50% + ${index * 3.25}rem)` }}
        className="absolute right-0 z-20 flex -translate-y-1/2 items-center gap-1 rounded-l-md border border-r-0 border-line bg-secondary/85 py-3 pl-1.5 pr-1 text-secondary-foreground shadow-sm"
      >
        <ChevronLeft className="size-4" />
        <span className="max-w-16 truncate text-[10px]">{name}</span>
      </button>
    )
  }

  return (
    <div
      ref={box}
      role="group"
      aria-label={`${name}'s camera`}
      onPointerDown={
        inline
          ? undefined
          : (event) => {
              // The stage's click plays or pauses the movie (host); a finger on
              // the tile is dragging a camera, not touching the picture.
              event.stopPropagation()
              down(event)
            }
      }
      onClick={(event) => event.stopPropagation()}
      onPointerMove={inline ? undefined : move}
      onPointerUp={inline ? undefined : up}
      onPointerCancel={inline ? undefined : up}
      style={
        inline
          ? undefined
          : at
            ? { left: at.x, top: at.y, right: 'auto', bottom: 'auto' }
            : // §28.72: clear of the round Open chat button that floats at this
              // corner while the chat is folded, so neither hides the other.
              { right: 12 + index * 16, bottom: 84 + index * 16 }
      }
      className={
        inline
          ? 'relative w-full overflow-hidden rounded-md border border-line bg-surface'
          : 'absolute z-10 w-28 touch-none overflow-hidden rounded-md border border-line bg-surface shadow-sm sm:w-40 md:w-48'
      }
    >
      <video ref={media} autoPlay playsInline muted className="aspect-video w-full object-cover" />
      <span className="absolute inset-x-0 bottom-0 truncate bg-background/70 px-1.5 py-0.5 text-[10px] text-foreground">
        {name}
      </span>
    </div>
  )
}
