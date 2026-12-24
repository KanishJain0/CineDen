import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp } from 'lucide-react'
import { attachStream } from '@/lib/stream'

type Edge = 'left' | 'right' | 'top' | 'bottom'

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
  /** §28.73: the seat this tile belongs to; its place is remembered under it. */
  seat?: string
}

/**
 * §28.73: where a tile is, held outside React. The seat row re-renders on every
 * heartbeat and every playhead tick, and a remounted tile forgot that it had
 * been put away — so a hidden picture came back out of the edge on its own.
 * The place belongs to the seat, not to the component instance.
 */
type Layout = {
  hidden: boolean
  /** Which edge it was left through, so its tab appears there. */
  edge: Edge
  /** Top-left in the stage, in px; `null` until somebody moves it. */
  x: number | null
  y: number | null
  /** Width in px, so a resize survives a re-render and a remount. */
  width: number
}

const MIN_WIDTH = 96
const MAX_WIDTH = 560
/** Below this share of the tile on the stage, letting go means "put it away". */
const MIN_VISIBLE = 0.5

/** A phone gets a smaller tile than a desktop, before anybody resizes it. */
function startWidth(): number {
  if (typeof window === 'undefined') return 192
  if (window.innerWidth < 640) return 112
  if (window.innerWidth < 768) return 160
  return 192
}

const places = new Map<string, Layout>()

function recall(key: string): Layout {
  const kept = places.get(key)
  return kept ? { ...kept } : { hidden: false, edge: 'right', x: null, y: null, width: startWidth() }
}

const EDGE_TAB: Record<Edge, { className: string; icon: ReactNode }> = {
  left: {
    className: 'left-0 rounded-r-md border-l-0 py-3 pl-1 pr-1.5',
    icon: <ChevronRight className="size-4" />,
  },
  right: {
    className: 'right-0 rounded-l-md border-r-0 py-3 pl-1.5 pr-1',
    icon: <ChevronLeft className="size-4" />,
  },
  top: {
    className: 'top-0 rounded-b-md border-t-0 px-3 pb-1 pt-1.5',
    icon: <ChevronDown className="size-4" />,
  },
  bottom: {
    className: 'bottom-0 rounded-t-md border-b-0 px-3 pt-1 pb-1.5',
    icon: <ChevronUp className="size-4" />,
  },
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
 * off an edge puts it away — the edge keeps one thin tab per hidden tile, and
 * the tab brings that picture back.
 *
 * §28.73: the tile is only put away when most of it was left outside the stage,
 * on any of the four edges, and not before. Pinching resizes it on a touch
 * screen, and the corner grip does the same with a mouse.
 */
export function CameraTile({ stream, name, index, inline = false, seat }: Props) {
  const box = useRef<HTMLDivElement>(null)
  const media = useRef<HTMLVideoElement>(null)
  const key = seat ?? name
  const [layout, setLayout] = useState<Layout>(() => recall(key))
  /** Every finger on the tile, so a second one can pinch instead of drag. */
  const points = useRef(new Map<number, { x: number; y: number }>())
  const drag = useRef<{ dx: number; dy: number } | null>(null)
  const pinch = useRef<{ distance: number; width: number } | null>(null)
  const resize = useRef<{ startX: number; width: number } | null>(null)
  /** §28.74: whether a frame has been drawn, which a black box cannot say. */
  const [drawn, setDrawn] = useState(false)

  useEffect(() => {
    places.set(key, layout)
  }, [key, layout])

  useEffect(() => {
    const element = media.current
    if (!element) return
    // §28.74: attaching, resuming after the page comes back, and reporting the
    // first drawn frame all live in one place, because two copies of it had
    // already drifted (this tile and the seat column's preview).
    return attachStream(element, stream, setDrawn)
  }, [stream])

  // A tile placed on a wide stage must not be off a narrow one after a resize.
  useEffect(() => {
    if (inline || layout.x === null) return
    const element = box.current
    const stage = bounds()
    if (!element || !stage) return
    const rect = element.getBoundingClientRect()
    const x = Math.min(Math.max(0, rect.left - stage.left), Math.max(0, stage.width - rect.width))
    const y = Math.min(Math.max(0, rect.top - stage.top), Math.max(0, stage.height - rect.height))
    // A tile resized on a wide stage must still fit a phone turned upright.
    const width = Math.min(layout.width, Math.round(stage.width))
    if (x !== layout.x || y !== layout.y || width !== layout.width) setLayout((current) => ({ ...current, x, y, width }))
    // Mount only: after that the drag owns the place.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /** The distance between the two fingers, in px, or null unless there are two. */
  function twoFingers(): number | null {
    const [a, b] = [...points.current.values()]
    if (!a || !b) return null
    return Math.max(1, Math.hypot(a.x - b.x, a.y - b.y))
  }

  /** The stage a tile is positioned in, which is what "off the screen" means. */
  function bounds() {
    return (box.current?.offsetParent as HTMLElement | null)?.getBoundingClientRect() ?? null
  }

  const down = (event: React.PointerEvent<HTMLDivElement>) => {
    const element = box.current
    const stage = bounds()
    if (!element || !stage) return
    const rect = element.getBoundingClientRect()
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
      // A pointer that is already gone cannot be captured; the drag still works.
    }
    points.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
    if (points.current.size === 2) {
      const span = twoFingers()
      drag.current = null
      pinch.current = span ? { distance: span, width: rect.width } : null
      return
    }
    drag.current = { dx: event.clientX - rect.left, dy: event.clientY - rect.top }
  }

  const move = (event: React.PointerEvent<HTMLDivElement>) => {
    if (points.current.has(event.pointerId)) {
      points.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
    }
    const stage = bounds()
    if (!stage) return
    const held = pinch.current
    const span = twoFingers()
    if (held && span && points.current.size >= 2) {
      const width = Math.round(
        Math.min(MAX_WIDTH, Math.min(stage.width, Math.max(MIN_WIDTH, held.width * (span / held.distance)))),
      )
      setLayout((current) => ({ ...current, width }))
      return
    }
    const grab = drag.current
    if (!grab) return
    // §28.73: the tile follows the finger anywhere, edges included. It is put
    // away on release only when most of it was left outside the stage.
    setLayout((current) => ({
      ...current,
      x: event.clientX - stage.left - grab.dx,
      y: event.clientY - stage.top - grab.dy,
    }))
  }

  /** Puts the tile away if it was left off the stage, and back inside if not. */
  function settle() {
    const element = box.current
    const stage = bounds()
    if (!element || !stage) return
    const rect = element.getBoundingClientRect()
    const across = Math.max(0, Math.min(rect.right, stage.right) - Math.max(rect.left, stage.left))
    const height = Math.max(0, Math.min(rect.bottom, stage.bottom) - Math.max(rect.top, stage.top))
    const area = rect.width * rect.height
    const cx = rect.left + rect.width / 2
    const cy = rect.top + rect.height / 2
    const edge: Edge | null =
      cx < stage.left ? 'left' : cx > stage.right ? 'right' : cy < stage.top ? 'top' : cy > stage.bottom ? 'bottom' : null
    if (edge || (area > 0 && across * height < area * MIN_VISIBLE)) {
      const out: Edge = edge ?? (cx < stage.left + stage.width / 2 ? 'left' : 'right')
      setLayout((current) => ({ ...current, hidden: true, edge: out }))
      return
    }
    const x = Math.min(Math.max(0, rect.left - stage.left), Math.max(0, stage.width - rect.width))
    const y = Math.min(Math.max(0, rect.top - stage.top), Math.max(0, stage.height - rect.height))
    setLayout((current) => ({ ...current, x, y }))
  }

  const up = (event: React.PointerEvent<HTMLDivElement>) => {
    points.current.delete(event.pointerId)
    if (pinch.current) {
      if (points.current.size >= 2) return
      pinch.current = null
      drag.current = null
      if (points.current.size > 0) return
      settle()
      return
    }
    // A second finger may still be down: the drag is over, not the gesture.
    if (points.current.size > 0) return
    drag.current = null
    settle()
  }

  /** §28.73: the corner grip, for a mouse. It resizes without moving the tile. */
  const gripDown = (event: React.PointerEvent<HTMLButtonElement>) => {
    event.stopPropagation()
    event.preventDefault()
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
      // See above: a grip drag does not need the capture to arrive.
    }
    resize.current = { startX: event.clientX, width: box.current?.getBoundingClientRect().width ?? layout.width }
  }

  const gripMove = (event: React.PointerEvent<HTMLButtonElement>) => {
    const held = resize.current
    const stage = bounds()
    if (!held || !stage) return
    event.stopPropagation()
    const width = Math.round(
      Math.min(MAX_WIDTH, Math.min(stage.width, Math.max(MIN_WIDTH, held.width + (event.clientX - held.startX)))),
    )
    setLayout((current) => ({ ...current, width }))
  }

  const gripUp = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (resize.current) event.stopPropagation()
    resize.current = null
  }

  /** §28.105: arrow keys move the tile like a drag does, and keep it inside the stage. */
  const nudge = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const key = event.key
    if (inline || (key !== 'ArrowLeft' && key !== 'ArrowRight' && key !== 'ArrowUp' && key !== 'ArrowDown')) return
    event.preventDefault()
    event.stopPropagation()
    const element = box.current
    const stage = bounds()
    if (!element || !stage) return
    const rect = element.getBoundingClientRect()
    const step = event.shiftKey ? 64 : 16
    const dx = key === 'ArrowLeft' ? -step : key === 'ArrowRight' ? step : 0
    const dy = key === 'ArrowUp' ? -step : key === 'ArrowDown' ? step : 0
    setLayout((current) => {
      const fromX = current.x ?? rect.left - stage.left
      const fromY = current.y ?? rect.top - stage.top
      const x = Math.round(Math.min(Math.max(0, fromX + dx), Math.max(0, stage.width - rect.width)))
      const y = Math.round(Math.min(Math.max(0, fromY + dy), Math.max(0, stage.height - rect.height)))
      return { ...current, x, y }
    })
  }

  if (layout.hidden && !inline) {
    const tab = EDGE_TAB[layout.edge]
    return (
      <button
        type="button"
        onClick={() => setLayout((current) => ({ ...current, hidden: false, x: null, y: null }))}
        aria-label={`Show ${name}'s camera`}
        title={`Show ${name}'s camera`}
        style={
          layout.edge === 'left' || layout.edge === 'right'
            ? { top: `calc(50% + ${index * 3.25}rem)`, transform: 'translateY(-50%)' }
            : { left: `calc(50% + ${index * 6.5}rem)`, transform: 'translateX(-50%)' }
        }
        className={`absolute z-20 flex items-center gap-1 border border-line bg-secondary/85 text-secondary-foreground shadow-sm ${tab.className}`}
      >
        {tab.icon}
        <span className="max-w-16 truncate text-[10px]">{name}</span>
      </button>
    )
  }

  return (
    <div
      ref={box}
      role="group"
      aria-label={inline ? `${name}'s camera` : `${name}'s camera. Use the arrow keys to move it.`}
      tabIndex={inline ? undefined : 0}
      onKeyDown={nudge}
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
          : layout.x !== null
            ? { left: layout.x, top: layout.y ?? 0, right: 'auto', bottom: 'auto', width: layout.width }
            : // §28.72: clear of the round Open chat button that floats at this
              // corner while the chat is folded, so neither hides the other.
              { right: 12 + index * 16, bottom: 84 + index * 16, width: layout.width }
      }
      className={
        inline
          ? 'relative w-full overflow-hidden rounded-md border border-line bg-surface'
          : 'absolute z-10 touch-none overflow-hidden rounded-md border border-line bg-surface shadow-sm'
      }
    >
      <video ref={media} autoPlay playsInline muted className="aspect-video w-full object-cover" />
      {/* §28.74: a stream that has not drawn a frame yet is not a working
          camera, and it must not look like one. */}
      {!drawn && (
        <span className="pointer-events-none absolute inset-0 grid place-items-center bg-surface text-[10px] text-muted-foreground">
          Connecting…
        </span>
      )}
      <span className="absolute inset-x-0 bottom-0 truncate bg-background/70 px-1.5 py-0.5 text-[10px] text-foreground">
        {name}
      </span>
      {!inline && (
        <button
          type="button"
          aria-label={`Resize ${name}'s camera`}
          title="Drag or use arrow keys to resize"
          onPointerDown={gripDown}
          onPointerMove={gripMove}
          onPointerUp={gripUp}
          onPointerCancel={gripUp}
          // §28.105: a real button, so the resize is reachable by keyboard.
          onKeyDown={(event) => {
            const key = event.key
            if (key !== 'ArrowLeft' && key !== 'ArrowRight' && key !== 'ArrowUp' && key !== 'ArrowDown') return
            event.preventDefault()
            event.stopPropagation()
            const smaller = key === 'ArrowLeft' || key === 'ArrowDown'
            const step = event.shiftKey ? 64 : 16
            const stage = bounds()
            const cap = stage ? Math.min(MAX_WIDTH, Math.round(stage.width)) : MAX_WIDTH
            setLayout((current) => ({
              ...current,
              width: Math.round(Math.min(cap, Math.max(MIN_WIDTH, current.width + (smaller ? -step : step)))),
            }))
          }}
          // §28.105: inset enough that the 2px ring and 2px offset stay inside the tile.
          className="absolute bottom-5 right-1.5 z-10 grid size-4 cursor-nwse-resize touch-none place-items-center text-foreground"
        >
          <span aria-hidden className="size-2.5 border-b-2 border-r-2 border-current" />
        </button>
      )}
    </div>
  )
}
