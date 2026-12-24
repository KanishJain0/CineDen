import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronDown, ChevronUp, Headphones, Mic, MicOff, Settings, Video, VideoOff, Volume2, VolumeX } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Seat } from './Shell'
import { DevicePicker, type Devices } from './DevicePicker'
import { attachStream } from '@/lib/stream'

/** A seat in the column that is not this tab's: a name, a picture, a voice. */
export type SeatOther = {
  id: string
  name: string
  stream: MediaStream | null
  talking: boolean
  /** §28.72: that person's microphone is open, as the room was told. */
  micOn: boolean
  /** §28.72: that person's camera is sending, as the room was told. */
  cameraOn: boolean
  /** §14.2: this tab has silenced that person's voice. */
  muted: boolean
  /** §14.2: silence or restore that person's voice on this device only. */
  onMute: () => void
}

/** This tab's own seat: the one that carries the camera, mic and device controls. */
export type SeatSelf = {
  name: string
  stream: MediaStream | null
  cameraOn: boolean
  /**
   * §28.69: the microphone toggle is open, so this tab is sending. It starts
   * closed and only the click opens it (§14.1: never open by default).
   */
  micOn: boolean
  talking: boolean
  /** Why the camera is not offered, if it is not. Shown on the button. */
  cameraNote: string | null
  micNote: string | null
  onCamera: () => void
  /** `true` opens the microphone, `false` closes it. */
  onMic: (open: boolean) => void
}

type Props = {
  self: SeatSelf
  others: SeatOther[]
  devices: Devices
  onDevices: (next: Devices) => void
}

/**
 * §28.68: the seats under the chat. Each one is the same tile — a picture or a
 * name on a quiet surface, a ring while that person is talking — and the tab's
 * own tile adds the camera and microphone buttons and the device settings.
 *
 * A tile collapses to one thin row, because two video previews in a 320 px
 * column is most of the column: the name stays, and so does the talking ring,
 * which is the one thing a collapsed tile still has to say.
 *
 * §28.72: a person whose camera is off gets a thin row, not an empty 16:9 box.
 * Empty boxes are what made a full room look broken, and the row has the room
 * for the marks that matter — the microphone and the camera of that person —
 * which a picture-sized placeholder only covered.
 */
export function SeatPanel({ self, others, devices, onDevices }: Props) {
  /**
   * §28.99: on a phone the seats are a compact one-row strip of thumbnails
   * that scrolls sideways, so a live camera can never fill the whole chat
   * sheet and hide the messages. On a wider screen the seats stay the
   * one-column list they were.
   */
  return (
    <div className="flex items-stretch gap-2 overflow-x-auto md:grid md:grid-cols-1 md:overflow-visible">
      <SeatCard
        name={`${self.name} (you)`}
        stream={self.stream}
        talking={self.talking}
        micOpen={self.micOn}
        controls={
          <>
            <Button
              variant="quiet"
              size="icon"
              className={`h-9 w-full rounded-none ${self.cameraNote && !self.cameraOn ? 'opacity-50' : ''}`}
              aria-label={self.cameraOn ? 'Turn the camera off' : 'Turn the camera on'}
              aria-pressed={self.cameraOn}
              title={self.cameraNote ?? (self.cameraOn ? 'Turn the camera off' : 'Turn the camera on')}
              onClick={self.onCamera}
            >
              {self.cameraOn ? <Video /> : <VideoOff />}
            </Button>
            <Button
              variant={self.micOn ? 'hero' : 'quiet'}
              size="icon"
              className="h-9 w-full rounded-none"
              aria-label={self.micOn ? 'Turn the microphone off' : 'Turn the microphone on'}
              aria-pressed={self.micOn}
              title={self.micNote ?? (self.micOn ? 'Microphone on' : 'Microphone off')}
              onClick={() => self.onMic(!self.micOn)}
            >
              {self.micOn ? <Mic /> : <MicOff />}
            </Button>
            <Popover>
              <PopoverTrigger asChild>
                <Button variant="quiet" size="icon" className="h-9 w-full rounded-none" aria-label="Device settings" title="Devices">
                  <Settings />
                </Button>
              </PopoverTrigger>
              <PopoverContent className="cinema-theme w-64 rounded-lg" align="end">
                <p className="mb-3 text-sm font-medium">Devices</p>
                <DevicePicker value={devices} onChange={onDevices} />
              </PopoverContent>
            </Popover>
          </>
        }
      />
      {others.map((one) => (
        <SeatCard
          key={one.id}
          name={one.name}
          stream={one.cameraOn ? one.stream : null}
          talking={one.talking}
          micOn={one.micOn}
          cameraOn={one.cameraOn}
          muted={one.muted}
          onMute={one.onMute}
        />
      ))}
    </div>
  )
}

type CardProps = {
  name: string
  stream: MediaStream | null
  talking: boolean

  /** §28.70: this tab's microphone is open, so the tile names what that costs. */
  micOpen?: boolean
  /** §28.72: the microphone of the person on this tile is open. */
  micOn?: boolean
  /** §28.72: the camera of the person on this tile is sending. */
  cameraOn?: boolean
  /** §14.2: this tab has silenced that person's voice. */
  muted?: boolean
  /** §14.2: only somebody else's tile carries a voice mute button. */
  onMute?: () => void
  /** Camera, microphone and settings, on this tab's own tile only. */
  controls?: ReactNode
}

function SeatCard({ name, stream, talking, micOpen = false, micOn = false, cameraOn = false, muted = false, onMute, controls }: CardProps) {
  const [collapsed, setCollapsed] = useState(false)
  const label = [
    talking ? `${name}, talking` : name,
    micOpen || micOn ? 'microphone on' : 'microphone off',
    cameraOn ? 'camera on' : null,
    muted ? 'voice muted' : null,
  ]
    .filter(Boolean)
    .join(', ')
  /** §14.2: one button that silences that person's voice for this tab alone. */
  const muteButton = onMute && (
    <Button
      variant="quiet"
      size="icon"
      className="size-6"
      aria-label={muted ? `Unmute ${name}'s voice` : `Mute ${name}'s voice`}
      aria-pressed={muted}
      title={muted ? `Unmute ${name}'s voice` : `Mute ${name}'s voice`}
      onClick={onMute}
    >
      {muted ? <VolumeX className="size-3.5" /> : <Volume2 className="size-3.5" />}
    </Button>
  )

  /**
   * §28.72: the name, the talking ring, the headphones mark and the two marks
   * that say whether this person is muted or sharing a picture. `extra` is the
   * expand button a folded tile needs.
   */
  const line = (extra?: ReactNode) => (
    <div className="flex items-center gap-2 px-2 py-1.5">
      <span className="relative grid shrink-0 place-items-center">
        <Seat name={name} size="sm" />
        {talking && (
          <span aria-hidden className="pointer-events-none absolute -inset-1 rounded-full border-2 border-primary animate-talk-ring" />
        )}
      </span>
      <span className="min-w-0 truncate text-xs">{name}</span>
      {talking && <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-primary animate-talk-dot" />}
      {micOpen && <HeadphonesWarning icon />}
      {/* §28.72: only somebody else's tile needs the marks. This tab's own row has
          the buttons for the same two things right under it. */}
      {!controls && (
        // §28.73: the two marks were drawn at their default 24 px inside a
        // 16 px box, so they overlapped and spilled out of the row. Each one
        // now has its own box and a gap, level with the name.
        <span className="ml-auto flex shrink-0 items-center gap-2 pr-1 text-muted-foreground">
          <TalkMark on={micOn} name={name} kind="microphone" />
          <TalkMark on={cameraOn} name={name} kind="camera" />
          {muteButton}
        </span>
      )}
      {extra}
    </div>
  )

  /**
   * §28.72: a seat with no picture is a row, never an empty 16:9 box. The room
   * used to show a video-sized placeholder for every person whose camera was
   * off, which read as broken players and pushed the real ones off a phone's
   * sheet. This tab's own row keeps the controls underneath.
   */
  if (!stream) {
    return (
      <div
        role="group"
        aria-label={label}
        className={`shrink-0 self-start overflow-hidden rounded-md border bg-background ${
          controls ? 'w-36 md:w-auto' : 'w-auto max-w-48'
        }`}
      >
        {line()}
        {controls && <div className="grid grid-cols-3 divide-x border-t">{controls}</div>}
        {micOpen && (
          <div className="border-t">
            <HeadphonesWarning />
          </div>
        )}
      </div>
    )
  }

  /** §28.68: a folded tile is the same row, with the button that unfolds it. */
  if (collapsed) {
    return (
      <div role="group" aria-label={label} className="w-32 shrink-0 self-start rounded-md border bg-background md:w-auto">
        {line(
          <Button
            variant="quiet"
            size="icon"
            className="size-6 shrink-0"
            aria-label={`Expand ${name}`}
            title="Expand"
            onClick={() => setCollapsed(false)}
          >
            <ChevronUp className="size-3.5" />
          </Button>,
        )}
      </div>
    )
  }

  return (
    <div
      role="group"
      aria-label={label}
      className={`w-32 shrink-0 self-start overflow-hidden rounded-md border bg-background md:w-auto ${
        controls ? 'max-md:w-36' : ''
      }`}
    >
      {/* §28.99: a phone thumbnail is 64 px tall, so even three live cameras
          leave the messages the rest of the chat sheet. */}
      <div className="relative aspect-video w-full max-md:aspect-auto max-md:h-16">
        <Preview stream={stream} />
        <span className="absolute inset-x-0 bottom-0 truncate bg-background/70 px-1.5 py-0.5 text-[10px]">{name}</span>
        <Button
          variant="quiet"
          size="icon"
          className="absolute left-1 top-1 size-6 bg-background/80"
          aria-label={`Collapse ${name}`}
          title="Collapse"
          onClick={() => setCollapsed(true)}
        >
          <ChevronDown className="size-3.5" />
        </Button>
        {/* §28.72: the two marks sit with the picture, on the other side from the
            collapse button, so a glance at the column answers "who is muted?". */}
        {!controls && (
          <span className="absolute right-1 top-1 flex items-center gap-2 rounded-full bg-background/80 px-1.5 py-0.5 text-muted-foreground">
            <TalkMark on={micOn} name={name} kind="microphone" />
            <TalkMark on={cameraOn} name={name} kind="camera" />
            {muteButton}
          </span>
        )}
      </div>
      {controls && <div className="grid grid-cols-3 divide-x border-t">{controls}</div>}
      {micOpen && (
        <div className="border-t">
          <HeadphonesWarning />
        </div>
      )}
    </div>
  )
}

/**
 * §28.72: one mark for one person's microphone or camera. Open says so with the
 * plain icon and the low-contrast colour; closed is the slashed icon, which is
 * the reading the room has to be able to make at a glance.
 */
function TalkMark({ on, name, kind }: { on: boolean; name: string; kind: 'microphone' | 'camera' }) {
  const icon = kind === 'microphone' ? on ? <Mic /> : <MicOff /> : on ? <Video /> : <VideoOff />
  const words = `${name}'s ${kind} is ${on ? 'on' : 'off'}`
  return (
    <span
      title={words}
      aria-label={words}
      role="img"
      className={`grid size-5 place-items-center [&_svg]:size-3.5 ${on ? 'text-foreground' : 'text-muted-foreground'}`}
    >
      {icon}
    </span>
  )
}

/**
 * §28.70: the microphone can be left open now, so an open one says out loud what
 * §14.1 only wrote down — without headphones the room hears the movie playing
 * back into the microphone. `icon` is the collapsed tile's whole version: a thin
 * row has room for the mark and the tooltip, not the sentence.
 */
const HEADPHONES_NOTE = 'Microphone on. Without headphones the room hears the movie echoed back through it.'

function HeadphonesWarning({ icon = false }: { icon?: boolean }) {
  if (icon) {
    return (
      <span title={HEADPHONES_NOTE} className="shrink-0 text-butter">
        <Headphones aria-hidden className="size-3" />
      </span>
    )
  }
  return (
    <p title={HEADPHONES_NOTE} className="flex items-start gap-1.5 px-2 py-1 text-[10px] leading-tight text-butter">
      <Headphones aria-hidden className="mt-px size-3 shrink-0" />
      <span>Headphones, or the room hears the echo.</span>
    </p>
  )
}

/** The tile's picture: the same stream re-attached when it changes, never copied. */
function Preview({ stream }: { stream: MediaStream }) {
  const media = useRef<HTMLVideoElement>(null)
  /** §28.74: a picture that has not been drawn is shown as connecting, not black. */
  const [drawn, setDrawn] = useState(false)
  useEffect(() => {
    const element = media.current
    if (!element) return
    return attachStream(element, stream, setDrawn)
  }, [stream])
  // §28.73: the owner read the mirrored picture as a fault, so the preview is
  // the way the camera sees it, the same as the room sees it.
  return (
    <>
      <video ref={media} autoPlay playsInline muted className="h-full w-full object-cover" />
      {!drawn && (
        <span className="pointer-events-none absolute inset-0 grid place-items-center bg-surface text-[10px] text-muted-foreground">
          Connecting…
        </span>
      )}
    </>
  )
}
