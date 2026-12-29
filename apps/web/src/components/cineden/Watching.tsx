import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import {
  Play,
  Pause,
  Volume2,
  Maximize,
  MessageSquare,
  ChevronRight,
  Send,
  RefreshCw,
  Film,
  Headphones,
  Mic,
  MicOff,
  RotateCcw,
  RotateCw,
  Video,
  VideoOff,
  SmilePlus,
  Pencil,
  X,
  Info,
} from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Slider } from '@/components/ui/slider'
import { Checkbox } from '@/components/ui/checkbox'
import { Seat, Wordmark } from './Shell'
import { LeaveButton } from './LeaveButton'
import { NewVersionNotice } from './NewVersionNotice'
import { CameraTile } from './CameraTile'
import { SeatPanel, type SeatOther } from './SeatPanel'
import { Timeline } from './Timeline'
import { NO_DEVICES, type Devices } from './DevicePicker'
import { formatSize, formatTime } from '@/lib/format'
import { useSpriteSheet } from '@/lib/sprite'
import { pairing } from '@/lib/pairing'
import { createHost, type Host, type HostStatus } from '@/engine/host'
import { createViewer, type Viewer, type ViewerStatus } from '@/engine/viewer'
import { createVoice, type Voice, type VoiceStatus } from '@/engine/voice'
import { createCamera, type Camera, type CameraQuality, type CameraStatus, type RemoteCamera } from '@/engine/camera'
import { preflightLine, preflightMessage, type Preflight } from '@/engine/preflight'
import { unlockRelay } from '@/engine/ice'
import { HOST_ID } from '@/engine/signal'
import type { ChatMessage, Member, RoomLink } from '@/room/bus'
import type { SessionFile } from '@/lib/session'
import { trace } from '@/lib/trace'

type Props = {
  code: string
  me: string
  /** This tab's room id: `me` is a name, and members carry ids. */
  meId: string
  isHost: boolean
  /** Posts a system line into the room chat, such as "Sam paused at 4:12". */
  notify: (text: string) => void
  /** Where the room had got to, for a host that reloaded mid-movie. */
  startAt: number
  /** A viewer's playhead, kept so a reloaded host can rejoin the movie. */
  reportPosition: (at: number) => void
  /** §28.72: this tab's microphone and camera, said to the room for its seats. */
  reportMedia: (mic: boolean, cam: boolean) => void
  hostName: string
  members: Member[]
  /** Whether the room socket is answering; the movie does not depend on it. */
  link: RoomLink
  file: SessionFile | null
  msgs: ChatMessage[]
  typing: { name: string; until: number } | null
  sendChat: (text: string, at: number) => void
  sendTyping: () => void
  /** §28.49: reactions the room is throwing, and the way to throw one. */
  reactions: { key: string; emoji: string }[]
  sendReaction: (emoji: string) => void
  /** §21.3: a newer site build is waiting; it applies after the room ends. */
  newVersion?: boolean
  onEnd: () => void
  onMovieEnded: () => void
}

/** PLAN §20.2's relay copy (§10.4). */
const RELAY_WARN = 'The relay is at 80% of this session\'s limit. Playback stops at 100%.'
const RELAY_CAP = 'Relay limit reached for this session. Playback stops here rather than running up a bill.'
/** §28.36: the free relay session, for a network that could not connect directly. */
const RELAY_TIME = 'The free relay session is over. The movie stops here rather than spending the allowance.'
const RELAY_SPENT = 'The relay\'s free sessions for this room are used up. If a direct connection cannot be made, a code lifts the limit.'
/** §14.2: 10^(-6/20) — a 6 dB drop is about half the amplitude. */
const DUCK_GAIN = 0.501
/** §14.2: ducking ramps the movie down and back up over this long. */
const DUCK_RAMP_MS = 200

/**
 * §28.49: the row above the chat field. It belongs to this tab and this room —
 * nothing is written down, so a room that ends puts the defaults back.
 * RULES F5 bans emoji as *icons*; these are the message, not the chrome.
 */
const DEFAULT_REACTIONS = ['😂', '❤️', '🔥', '👏', '😮', '🎉']
/** The picker for chat text. Same idea, more of them. */
const CHAT_EMOJI = [
  '😂', '🙂', '😍', '😮', '😢', '😡', '🔥', '❤️',
  '👏', '🎉', '🍿', '👍', '👎', '🤔', '😴', '🤯',
  '😭', '🥲', '😅', '🙃', '🤝', '💀', '👀', '✨',
  '🌙', '🎬', '☕', '🍕', '🚀', '💡', '✅', '❌',
]

/** One emoji on its way up the screen. */
type Float = { key: string; emoji: string; left: number; drift: number; scale: number; tilt: number }

/**
 * PLAN §20.2: an unsupported file says so instead of showing a black screen.
 * Chromium reports the same code for a container it cannot demux and a codec it
 * cannot decode, so the copy covers both and names the next step.
 */
function mediaErrorText(error: MediaError | null, mime = '', rangeFault = false) {
  if (error?.code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED) {
    // §28.75: a range that timed out or failed makes the media element report
    // the same code as an unsupported format. Saying "format" here sent the
    // owner looking at codecs when the connection had failed to deliver bytes.
    if (rangeFault) {
      return 'The connection stopped while reading the movie. Leaving and rejoining picks it up again.'
    }
    // §28.73: every browser on an iPhone runs WebKit, and WebKit has no
    // Matroska reader at all — an .mkv that plays in Chrome on Android cannot
    // play there, whatever the icon says. Naming that case is the only honest
    // answer; the file itself has to be repackaged.
    const apple = isAppleTouch()
    if (apple && /matroska/i.test(mime)) {
      return 'An iPhone cannot read an .mkv movie. Watch it on the PC, or save the file as an MP4.'
    }
    return "This browser can't play this file's format. Try Chrome or Edge, or repackage it."
  }
  if (error?.code === MediaError.MEDIA_ERR_NETWORK) return 'The connection dropped while reading the movie. Leaving and rejoining picks it up again.'
  return 'The movie could not be read. If the file moved, the host needs to choose it again.'
}

/** §28.86: an iPhone or iPad runs WebKit, whatever the browser's name. */
function isAppleTouch() {
  return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
}

/** §28.86: the test switch's per-tab key, so a reload keeps the choice. */
const VOICE_OFF_KEY = 'cineden-test-voice-off'

export function Watching({
  code,
  me,
  meId,
  isHost,
  notify,
  startAt,
  reportPosition,
  reportMedia,
  hostName,
  members,
  link,
  file,
  msgs,
  typing,
  sendChat,
  sendTyping,
  reactions,
  sendReaction,
  newVersion = false,
  onEnd,
  onMovieEnded,
}: Props) {
  const video = useRef<HTMLVideoElement>(null)
  /** §28.73: the film and its control bar together; this is what goes fullscreen. */
  const screen = useRef<HTMLDivElement>(null)
  const engine = useRef<Host | Viewer | null>(null)
  const voice = useRef<Voice | null>(null)
  /** §14.2: the movie's duck factor (1 is full volume) and the frame driving its ramp. */
  const duckGain = useRef(1)
  const duckFrame = useRef<number | null>(null)
  const volRef = useRef(80)
  const camera = useRef<Camera | null>(null)
  const chatEnd = useRef<HTMLDivElement>(null)
  /** §28.100: the message scroll area itself, so a new message scrolls only it. */
  const chatScroll = useRef<HTMLDivElement>(null)
  const [playing, setPlaying] = useState(false)
  const [time, setTime] = useState(0)
  const [dur, setDur] = useState(0)
  // §28.72: the movie starts with its sound. A guest who wants silence has
  // the volume control; starting muted made a working movie look broken.
  const [muted, setMuted] = useState(false)
  const [vol, setVol] = useState(80)
  /** §14.2: voices have their own volume, their own mute and their own seats. */
  const [voiceVol, setVoiceVol] = useState(100)
  const [voicesMuted, setVoicesMuted] = useState(false)
  const [duckOn, setDuckOn] = useState(false)
  const [mutedSeats, setMutedSeats] = useState<string[]>([])
  const [chatOpen, setChatOpen] = useState(true)
  /** §28.73: the stage is the fullscreen element, so the film owns the screen. */
  const [nativeTheater, setNativeTheater] = useState(false)
  /**
   * §28.101: on an iPhone the element's own fullscreen player takes the video
   * out of the page and reloads its stream — constant refresh and "waiting for
   * the connection" pauses. The stage is made fullscreen inside the page
   * instead, so the element and its stream stay where they are.
   */
  const [inPageFull, setInPageFull] = useState(false)
  const theater = nativeTheater || inPageFull
  const [unread, setUnread] = useState(0)
  const [draft, setDraft] = useState('')
  /** §28.49: this tab's quick reactions, and whether they are being edited. */
  const [quick, setQuick] = useState<string[]>(DEFAULT_REACTIONS)
  const [editingReactions, setEditingReactions] = useState(false)
  const composer = useRef<HTMLTextAreaElement>(null)
  const [now, setNow] = useState(() => Date.now())
  const [hostStatus, setHostStatus] = useState<HostStatus | null>(null)
  const [viewerStatus, setViewerStatus] = useState<ViewerStatus | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [buffering, setBuffering] = useState(false)
  const [voiceStatus, setVoiceStatus] = useState<VoiceStatus | null>(null)
  const [cameraStatus, setCameraStatus] = useState<CameraStatus | null>(null)
  const [cams, setCams] = useState<RemoteCamera[]>([])
  /** §28.68: the devices this tab's seat tile chose; `''` is the system default. */
  const [devices, setDevices] = useState<Devices>(NO_DEVICES)
  const [idle, setIdle] = useState(false)
  /**
   * §28.69: the microphone toggle, closed at mount so the tile starts the way the
   * sketch does — a slashed microphone over the seat.
   */
  const [micOpen, setMicOpen] = useState(false)
  /**
   * One place opens and closes the microphone, so the tile's toggle, the
   * player's button and the held `V` key cannot disagree about it: §14.1's
   * engine is told the truth and the screen follows what it was told.
   */
  const setMic = useCallback((open: boolean) => {
    setMicOpen(open)
    voice.current?.hold(open)
  }, [])
  /**
   * §14.2: move the movie's duck factor to `target`, a frame at a time. The
   * element's `volume` has no ramp of its own, and a straight jump is a click.
   */
  const rampDuck = useCallback((target: number) => {
    if (duckFrame.current !== null) {
      window.cancelAnimationFrame(duckFrame.current)
      duckFrame.current = null
    }
    const from = duckGain.current
    if (from === target) return
    if (!video.current) {
      duckGain.current = target
      return
    }
    const started = performance.now()
    const step = (now: number) => {
      const t = Math.max(0, Math.min(1, (now - started) / DUCK_RAMP_MS))
      duckGain.current = from + (target - from) * t
      const element = video.current
      if (element) {
        element.volume = Math.min(1, Math.max(0, (volRef.current / 100) * duckGain.current))
      }
      duckFrame.current = t < 1 ? window.requestAnimationFrame(step) : null
    }
    duckFrame.current = window.requestAnimationFrame(step)
  }, [])
  const seen = useRef(msgs.length)
  const shownVoiceError = useRef<string | null>(null)
  const shownRelayWarning = useRef(false)
  // §28.36: the relay was needed for this connection, so the panel explains
  // what that costs and what the alternatives are. `net` is the offer, `code`
  // is the owner's six digits.
  const [relayPrompt, setRelayPrompt] = useState<'net' | 'code' | null>(null)
  const [unlockCode, setUnlockCode] = useState('')
  const [unlockBusy, setUnlockBusy] = useState(false)
  const [unlockNote, setUnlockNote] = useState<string | null>(null)
  const promptedRelay = useRef(false)
  // §13: the host measures before anything plays. `slow` waits for the host's
  // choice, `refused` does not start at all, `done` means the movie is running.
  const [check, setCheck] = useState<'idle' | 'running' | 'slow' | 'refused' | 'done'>('idle')
  const [preflight, setPreflight] = useState<Preflight | null>(null)
  const checked = useRef(false)
  /** §28.77: a phone can read the video element and range state on screen. */
  const [showVideoInfo, setShowVideoInfo] = useState(false)
  const autoInfo = useRef(false)
  /** §28.86: the audio session and remote voice audio, read on the phone. */
  const [phoneInfo, setPhoneInfo] = useState<{
    audioSession: string
    remoteElements: number
    remotePlaying: number
  } | null>(null)
  const [appleTouch] = useState(isAppleTouch)
  const usedMic = useRef(false)
  /**
   * §28.89: bumped after an iPhone or iPad microphone closes, so the voice
   * effect tears down the connection and builds a fresh one.
   */
  const [voiceEpoch, setVoiceEpoch] = useState(0)
  /**
   * §28.86: test-only switch, shown on an iPhone or iPad guest. When it is on,
   * this tab joins no voice at all, so the host never offers voice to it.
   * Kept in this tab's sessionStorage so a reload stays in the same state.
   */
  const [voiceOff, setVoiceOff] = useState(() => {
    if (!isAppleTouch()) return false
    try {
      return window.sessionStorage.getItem(VOICE_OFF_KEY) === '1'
    } catch {
      return false
    }
  })
  const toggleVoiceOff = () => {
    // §28.88: stopping a live test voice channel is not the guest ending a
    // call, so it must not show the sound toast below.
    usedMic.current = false
    const next = !voiceOff
    try {
      if (next) window.sessionStorage.setItem(VOICE_OFF_KEY, '1')
      else window.sessionStorage.removeItem(VOICE_OFF_KEY)
    } catch {
      // A browser that refuses storage keeps the switch for this page only.
    }
    setVoiceOff(next)
  }
  const [videoInfo, setVideoInfo] = useState<{
    width: number
    height: number
    readyState: number
    networkState: number
    paused: boolean
    currentTime: number
    frames: number | null
    error: string | null
    size: string
    position: string
  } | null>(null)

  // §28.81/§28.82: the host's timeline sprite sheet, sampled from the same
  // loopback file the movie is played from. Nothing is read from the file for
  // it until the host first hovers or drags the timeline, so a session that
  // never touches the bar spends nothing on previews.
  const [spriteOn, setSpriteOn] = useState(false)
  const sprite = useSpriteSheet(
    isHost && spriteOn && hostStatus?.ready ? (video.current?.src ?? null) : null,
    dur,
    isHost && spriteOn,
  )

  /**
   * §28.49: a reaction is drawn once, when it arrives, and climbs for three
   * seconds. The list lives in the room hook; this keeps only what is still on
   * screen, so a burst cannot grow the DOM without bound.
   */
  const [floats, setFloats] = useState<Float[]>([])
  const seenReactions = useRef(new Set<string>())
  const floatTimers = useRef<number[]>([])
  useEffect(() => {
    const fresh = reactions.filter((reaction) => !seenReactions.current.has(reaction.key))
    if (fresh.length === 0) return
    for (const reaction of fresh) seenReactions.current.add(reaction.key)
    if (seenReactions.current.size > 400) {
      seenReactions.current = new Set(reactions.map((reaction) => reaction.key))
    }
    // A burst of fifty is drawn as the newest fourteen: the rest would be
    // identical pixels on top of them, at real cost to the movie's frame time.
    const added = fresh.slice(-14).map((reaction) => ({
      ...reaction,
      left: 6 + Math.random() * 84,
      drift: (Math.random() - 0.5) * 56,
      scale: 0.85 + Math.random() * 0.45,
      tilt: (Math.random() - 0.5) * 22,
    }))
    setFloats((current) => [...current, ...added].slice(-48))
    const keys = new Set(added.map((one) => one.key))
    floatTimers.current.push(
      window.setTimeout(() => setFloats((current) => current.filter((one) => !keys.has(one.key))), 3200),
    )
  }, [reactions])
  useEffect(
    () => () => {
      for (const timer of floatTimers.current) window.clearTimeout(timer)
    },
    [],
  )

  // §14.1: voice is its own connection and belongs to the screen, not to the
  // file transport — a host whose companion has gone can still talk. It mounts
  // first, so the host is listening for the viewer's join before it arrives.
  useEffect(() => {
    // §28.86: the test switch keeps an iPhone guest out of voice, so no peer
    // connection carries voice audio to or from it.
    if (appleTouch && !isHost && voiceOff) {
      setVoiceStatus(null)
      return
    }
    const channel = createVoice({ room: code, role: isHost ? 'host' : 'viewer' }, setVoiceStatus)
    voice.current = channel
    return () => {
      channel.stop()
      voice.current = null
    }
  }, [code, isHost, appleTouch, voiceOff, voiceEpoch])

  // §14.3: the camera is its own connection as well, so turning it on or off
  // never renegotiates the movie's channel or the voice one.
  useEffect(() => {
    const channel = createCamera(
      { room: code, role: isHost ? 'host' : 'viewer' },
      setCameraStatus,
      (id, stream) =>
        setCams((current) =>
          stream ? [...current.filter((one) => one.id !== id), { id, stream }] : current.filter((one) => one.id !== id),
        ),
      // §28.66: camera bytes are relay bytes. On the host the budget that stops
      // playback is right here; on a guest the count goes over `ctrl` to it.
      (bytes) => {
        if (isHost) (engine.current as Host | null)?.addRelayBytes(bytes)
        else (engine.current as Viewer | null)?.reportCameraBytes(bytes)
      },
    )
    camera.current = channel
    return () => {
      channel.stop()
      camera.current = null
      setCams([])
    }
  }, [code, isHost])

  // §28.68/§28.71: the devices chosen in the seat tile's settings. A speaker
  // change moves the voices already playing, a microphone change reopens an open
  // microphone at once and otherwise waits for the next open, and a camera change
  // reopens a live track without turning it off first. `code` and `isHost` are
  // here so a rebuilt channel is told the choice again.
  useEffect(() => {
    voice.current?.setInput(devices.mic)
    voice.current?.setOutput(devices.speaker)
  }, [devices.mic, devices.speaker, code, isHost])
  useEffect(() => {
    camera.current?.setDevice(devices.camera)
  }, [devices.camera, code, isHost])

  // §14.2: the voice volume, the master mute and the muted seats live in this
  // tab. They are sent to the voice channel whenever they change, and again
  // when the channel is rebuilt, so a rejoin keeps the same mix.
  useEffect(() => {
    voice.current?.setVolume(voiceVol)
  }, [voiceVol, code, isHost, voiceEpoch])
  useEffect(() => {
    voice.current?.setMuted(voicesMuted)
  }, [voicesMuted, code, isHost, voiceEpoch])
  useEffect(() => {
    for (const id of mutedSeats) voice.current?.setSeatMuted(id, true)
  }, [mutedSeats, code, isHost, voiceEpoch])
  // §14.2: ducking is off until this tab turns it on, and it moves only this
  // tab's movie: the other people still hear the film at full volume.
  useEffect(() => {
    if (!duckOn) return
    const channel = voice.current
    channel?.onSpeech((speaking) => rampDuck(speaking ? DUCK_GAIN : 1))
    return () => {
      channel?.onSpeech(null)
      rampDuck(1)
    }
  }, [duckOn, code, isHost, voiceEpoch, rampDuck])
  useEffect(
    () => () => {
      if (duckFrame.current !== null) window.cancelAnimationFrame(duckFrame.current)
    },
    [],
  )

  useEffect(() => {
    const element = video.current
    if (!element) return
    if (isHost) {
      const { pair } = pairing()
      if (!pair) {
        setError("The companion app isn't running. Open it, then try again.")
        return
      }
      const host = createHost(pair, element, setHostStatus, code)
      engine.current = host
      return () => {
        host.stop()
        engine.current = null
      }
    }
    const viewer = createViewer(element, setViewerStatus, code, me)
    engine.current = viewer
    return () => {
      viewer.stop()
      engine.current = null
    }
  }, [isHost, code, me])

  useEffect(() => {
    // §28.78: keep reading while a guest plays so a silent movie failure opens
    // the details panel by itself; the button is still there to open it by hand.
    if (!showVideoInfo && !playing) return
    const read = () => {
      // §28.86: the phone's audio session and any remote voice audio it plays.
      let sessionType = 'no API'
      try {
        const session = (navigator as Navigator & { audioSession?: { type?: string } }).audioSession
        if (session) sessionType = session.type ?? 'no type'
      } catch {
        sessionType = 'unreadable'
      }
      const remotes = [...document.querySelectorAll<HTMLAudioElement>('audio[data-cineden-voice="true"]')]
      setPhoneInfo({
        audioSession: sessionType,
        remoteElements: remotes.length,
        remotePlaying: remotes.filter((audio) => audio.srcObject !== null && !audio.paused).length,
      })
      const element = video.current as (HTMLVideoElement & { webkitDecodedFrameCount?: number }) | null
      if (!element) {
        setVideoInfo(null)
        return
      }
      const rect = element.getBoundingClientRect()
      const frames = element.webkitDecodedFrameCount ?? null
      const info = {
        width: element.videoWidth,
        height: element.videoHeight,
        readyState: element.readyState,
        networkState: element.networkState,
        paused: element.paused,
        currentTime: Number(element.currentTime.toFixed(1)),
        frames,
        error: element.error ? `${element.error.code}: ${element.error.message}` : null,
        size: `${Math.round(rect.width)}×${Math.round(rect.height)}`,
        position: getComputedStyle(element).position,
      }
      setVideoInfo(info)
      if (isHost || autoInfo.current) return
      const noPicture =
        !element.paused && element.currentTime > 4 && (info.width === 0 || frames === 0)
      if (info.error || noPicture) {
        autoInfo.current = true
        setShowVideoInfo(true)
      }
    }
    read()
    const timer = window.setInterval(read, 500)
    return () => window.clearInterval(timer)
  }, [showVideoInfo, playing, isHost])

  useEffect(() => {
    const element = video.current
    if (!element) return
    volRef.current = vol
    // §14.2: the movie's volume is its own slider times the duck factor.
    element.volume = Math.min(1, Math.max(0, (vol / 100) * duckGain.current))
    element.muted = muted
  }, [vol, muted])

  // The host is the authority (RULES A3): playback starts once the file metadata
  // is in, from the click that created this screen — and after §13's pre-flight
  // has measured the connection, unless the room was already running.
  useEffect(() => {
    if (!isHost || !hostStatus?.ready || checked.current) return
    checked.current = true
    // `isHost` above is what put a Host in this ref.
    const host = engine.current as Host | null
    if (!host) return
    // A host that reloaded mid-movie has nothing to decide: everyone is watching
    // and stopping to re-measure would cost them the scene.
    if (startAt > 0) {
      void host.startPlayback(startAt).catch(() => undefined)
      return
    }
    setCheck('running')
    void host
      .preflight()
      .then((result) => {
        setPreflight(result)
        if (result.verdict === 'relay-short') {
          setCheck('refused')
          // §13.2: each viewer judges its own download path and shows the same
          // refusal panel; the chat line says it for the room's record too.
          notify(`${me} stopped before starting: ${preflightMessage(result)}`)
          return
        }
        if (result.verdict === 'slow') {
          setCheck('slow')
          return
        }
        setCheck('done')
        if (result.verdict !== 'unknown') {
          toast(preflightMessage(result), { description: preflightLine(result) })
        }
        void host.startPlayback(startAt).catch(() => undefined)
      })
      .catch(() => {
        // A probe that breaks is not a reason to refuse the movie: the verdict
        // is advice, and §12.5 still protects the viewer during playback.
        setCheck('done')
        void host.startPlayback(startAt).catch(() => undefined)
      })
  }, [isHost, hostStatus?.ready, startAt])

  // §13.2: the viewer judges its own download path from the host's probe and
  // shows the same refusal or slow-link panel as the host. When the host
  // chooses Start anyway the host's play event clears the viewer's slow panel;
  // the host's bytes are released before that choice, so fileReady is not used.
  useEffect(() => {
    if (isHost) return
    const result = viewerStatus?.preflight
    if (!result) return
    setPreflight(result)
    if (result.verdict === 'relay-short') setCheck('refused')
    else if (result.verdict === 'slow') setCheck('slow')
  }, [isHost, viewerStatus?.preflight])

  useEffect(() => {
    if (isHost) return
    if (check === 'slow' && viewerStatus?.hostPlaying) setCheck('done')
  }, [isHost, check, viewerStatus?.hostPlaying])

  // The room keeps the viewer's last playhead so a host that reloads can pick
  // the movie up where it was instead of starting again from zero.
  useEffect(() => {
    if (isHost) return
    const timer = window.setInterval(() => {
      const element = video.current
      if (element && Number.isFinite(element.currentTime)) reportPosition(element.currentTime)
    }, 2000)
    return () => window.clearInterval(timer)
  }, [isHost, reportPosition])

  const toggle = useCallback(() => {
    if (!isHost) return
    const element = video.current
    if (!element) return
    if (element.paused) {
      // §28.49: a pause was announced and a start was not, so the room heard
      // half the story. The line is written before the element has moved, so it
      // names the playhead the host actually started from.
      const at = element.currentTime
      void engine.current
        ?.startPlayback()
        .then(() => notify(`${me} started playing at ${formatTime(at)}.`))
        .catch(() => undefined)
      return
    }
    engine.current?.pausePlayback()
    notify(`${me} paused at ${formatTime(element.currentTime)}.`)
  }, [isHost, me, notify])

  /** `kind` only decides the wording of the system line, not the seek itself. */
  const seek = useCallback(
    (target: number, kind: 'jump' | 'back' | 'forward' = 'jump') => {
      if (!isHost) {
        toast('Only the host can seek.')
        return
      }
      const element = video.current
      if (!element || !Number.isFinite(element.duration)) return
      const next = Math.max(0, Math.min(target, element.duration - 0.25))
      element.currentTime = next
      notify(kind === 'jump' ? `${me} jumped to ${formatTime(next)}.` : `${me} skipped ${kind} 5 seconds.`)
    },
    [isHost, me, notify],
  )

  /**
   * §28.73: the page used to go fullscreen, and the header and the chat came
   * with it, so the film stayed a strip. Only the stage column goes now.
   * §28.101: an iPhone no longer opens the element's own fullscreen player
   * (`webkitEnterFullscreen`). That player takes the video out of the page,
   * reloads the stream and leaves it buffering again and again. The stage is
   * made fullscreen inside the page instead: the fixed stage covers the
   * viewport and the video keeps its stream. iPad and desktop still use the
   * browser's element fullscreen; a refused request falls back to the same
   * in-page stage.
   */
  const goFullscreen = () => {
    if (document.fullscreenElement) {
      void document.exitFullscreen?.().catch(() => undefined)
      return
    }
    if (inPageFull) {
      setInPageFull(false)
      return
    }
    const target = screen.current
    if (/iPhone|iPod/.test(navigator.userAgent) || !target?.requestFullscreen || document.fullscreenEnabled === false) {
      setInPageFull(true)
      return
    }
    void target
      .requestFullscreen({ navigationUI: 'hide' })
      .catch(() => setInPageFull(true))
  }
  /**
   * §28.99: the chat column sits outside the fullscreen element, so opening
   * the chat from fullscreen leaves fullscreen first. The button that calls
   * this in fullscreen lives in the control bar, so it fades and returns with
   * the bar instead of floating on its own.
   */
  const openChat = () => {
    if (document.fullscreenElement) void document.exitFullscreen?.().catch(() => undefined)
    setInPageFull(false)
    setChatOpen(true)
    setUnread(0)
  }

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target instanceof HTMLElement ? event.target : null
      // §28.105: a text field, a device list, an editable box or a focused slider
      // (the volume slider) keeps its own keys.
      if (target?.closest('textarea,input,select,[contenteditable="true"],[role="slider"]')) return
      const element = video.current
      if (event.code === 'Space') {
        // §28.105: a focused button or link keeps its own Space activation.
        if (target?.closest('button, a, [role="button"], [role="switch"], [role="checkbox"]')) return
        event.preventDefault()
        toggle()
      } else if (event.key === 'ArrowRight') seek((element?.currentTime ?? 0) + (event.shiftKey ? 30 : 5))
      else if (event.key === 'ArrowLeft') seek((element?.currentTime ?? 0) - (event.shiftKey ? 30 : 5))
      else if ((event.key === 'v' || event.key === 'V') && !event.metaKey && !event.ctrlKey && !event.altKey) {
        if (!event.repeat) setMic(true)
      } else if (event.key === 'm' || event.key === 'M') setMuted((current) => !current)
      // §28.102: opening the chat from in-page fullscreen leaves fullscreen, as
      // the bar's own chat button does. A plain toggle left the fixed stage
      // over the chat, so the chat opened out of sight.
      else if (event.key === 'c' || event.key === 'C') {
        if (chatOpen) setChatOpen(false)
        else openChat()
      } else if (event.key === 'f' || event.key === 'F') goFullscreen()
      else if (event.key === 'Escape' && inPageFull) setInPageFull(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [toggle, seek, setMic, chatOpen, inPageFull, goFullscreen, openChat])

  // Letting go of V closes the microphone, and so does losing the window: a tab
  // switched away with the microphone open must not keep sending (§14.1).
  useEffect(() => {
    const release = (event: KeyboardEvent) => {
      if (event.key === 'v' || event.key === 'V') setMic(false)
    }
    const blurred = () => setMic(false)
    window.addEventListener('keyup', release)
    window.addEventListener('blur', blurred)
    return () => {
      window.removeEventListener('keyup', release)
      window.removeEventListener('blur', blurred)
    }
  }, [setMic])

  // §10.4: the 80% notice is said once per session, not on every status tick.
  useEffect(() => {
    const relay = (isHost ? hostStatus?.relay : viewerStatus?.relay) ?? null
    if (!relay?.warned || shownRelayWarning.current) return
    shownRelayWarning.current = true
    toast(RELAY_WARN)
  }, [isHost, hostStatus?.relay, viewerStatus?.relay])

  // §28.36: said once, when the relay first carries this session. ICE tried a
  // direct pair first; this is the moment it gave up and took the paid path.
  useEffect(() => {
    const relay = (isHost ? hostStatus?.relay : viewerStatus?.relay) ?? null
    if (promptedRelay.current || relay?.mode !== 'relayed') return
    promptedRelay.current = true
    setRelayPrompt('net')
  }, [isHost, hostStatus?.relay, viewerStatus?.relay])

  const unlock = async () => {
    setUnlockBusy(true)
    const result = await unlockRelay(unlockCode)
    setUnlockBusy(false)
    if (result === 'ok') {
      setUnlockCode('')
      setUnlockNote(null)
      setRelayPrompt(null)
      toast('Relay unlocked')
      return
    }
    setUnlockNote(
      result === 'wrong'
        ? "That code isn't right. It changes every 30 seconds, so try the current one."
        : result === 'limited'
          ? 'Too many tries from this network. Wait a few minutes, then try again.'
          : "The room service couldn't check that code.",
    )
  }

  // A blocked microphone is said once, not on every status tick.
  useEffect(() => {
    const message = voiceStatus?.state === 'blocked' ? voiceStatus.error : null
    if (!message || shownVoiceError.current === message) return
    shownVoiceError.current = message
    toast(message)
  }, [voiceStatus])

  // A refused microphone puts the toggle back to closed, so the button never
  // claims to be on while the browser is blocking it.
  useEffect(() => {
    if (voiceStatus?.state === 'blocked') setMicOpen(false)
  }, [voiceStatus?.state])

  // §28.87/§28.88/§28.89: on an iPhone or iPad the microphone moves the browser
  // to call audio, and movie sound stays in call quality after the microphone
  // closes. Closing a used microphone rebuilds the voice link: the old
  // connection and its hidden audio elements are closed, the audio session is
  // reset, and a fresh voice connection joins again. No page reload.
  useEffect(() => {
    if (voiceStatus?.state === 'talking') {
      usedMic.current = true
      return
    }
    if (voiceStatus?.state !== 'off' || !usedMic.current) return
    usedMic.current = false
    if (!appleTouch || isHost) return
    setVoiceEpoch((epoch) => epoch + 1)
    toast('Mic off. Voice is reconnecting to restore movie sound.')
  }, [voiceStatus?.state, appleTouch, isHost])

  useEffect(() => {
    if (!playing) {
      setIdle(false)
      return
    }
    let timer = window.setTimeout(() => setIdle(true), 3000)
    const wake = () => {
      setIdle(false)
      window.clearTimeout(timer)
      timer = window.setTimeout(() => setIdle(true), 3000)
    }
    // §28.72/§28.81: a touch, a key press and a fullscreen change are movement
    // too, and the listeners sit on the document in the capture phase so an
    // event that a fullscreen element or a child swallows still brings the
    // controls back. Previously only moving the mouse or pressing a pointer on
    // `window` did, so fullscreen controls could stay hidden.
    const events = ['pointermove', 'pointerdown', 'touchstart', 'mousemove', 'keydown'] as const
    for (const name of events) document.addEventListener(name, wake, { capture: true, passive: true })
    document.addEventListener('fullscreenchange', wake)
    return () => {
      window.clearTimeout(timer)
      for (const name of events) document.removeEventListener(name, wake, { capture: true })
      document.removeEventListener('fullscreenchange', wake)
    }
  }, [playing])

  useEffect(() => {
    const added = msgs.length - seen.current
    if (added > 0 && !chatOpen) setUnread((current) => current + added)
    seen.current = msgs.length
    // §28.100: scroll only the message area. `scrollIntoView` can also move
    // the page outside it, which pushed the film up the screen on a phone.
    const area = chatScroll.current
    if (area) area.scrollTop = area.scrollHeight
  }, [msgs, chatOpen])

  const send = () => {
    const text = draft.trim()
    if (!text) return
    sendChat(text, video.current?.currentTime ?? 0)
    setDraft('')
  }

  /** §28.49: an emoji goes in at the caret, not at the end of what is typed. */
  const insertEmoji = (emoji: string) => {
    const field = composer.current
    const start = field?.selectionStart ?? draft.length
    const end = field?.selectionEnd ?? start
    const next = `${draft.slice(0, start)}${emoji}${draft.slice(end)}`.slice(0, 500)
    setDraft(next)
    const caret = Math.min(start + emoji.length, next.length)
    window.requestAnimationFrame(() => {
      field?.focus()
      field?.setSelectionRange(caret, caret)
    })
  }

  /**
   * §28.49: the row is this tab's, and only this room's. The first code point is
   * taken, so a pasted run of emoji does not become one impossible button, and a
   * duplicate is ignored because the row is keyed by the emoji itself.
   */
  const addQuick = (picked: string) => {
    const first = Array.from(picked)[0]
    if (!first) return
    setQuick((current) => (current.includes(first) || current.length >= 10 ? current : [...current, first]))
  }

  const talking = voiceStatus?.state === 'talking'
  const cameraLive = cameraStatus?.state === 'live'
  // §28.72: the room's seats show each person's microphone and camera, so this
  // tab says what its own are doing — now, and with the heartbeat afterwards.
  useEffect(() => {
    reportMedia(micOpen, cameraLive)
  }, [micOpen, cameraLive, reportMedia])
  // §14.3: 720p when the measured connection has room for it, 360p otherwise.
  // §13.2: the host's pre-flight measures upload, which is what camera quality
  // needs; a viewer's pre-flight measures its download, so it leaves the viewer
  // camera at its default as before.
  const cameraQuality: CameraQuality = isHost && preflight && preflight.headroom >= 3 ? 'wide' : 'small'
  /**
   * §14.3's gate: a camera is 2 Mbps that the movie does not get, so it is only
   * offered when the pre-flight measured room for more than the film. The host
   * is gated on its pre-flight; a viewer's pre-flight measures download, not the
   * upload a camera would spend, so the viewer's camera stays ungated.
   */
  const cameraReason = (() => {
    if (!isHost || !preflight || preflight.verdict === 'unknown') return null
    if (preflight.verdict === 'relay-short') return 'The relay has no allowance to spare for a camera.'
    if (preflight.verdict === 'slow') return 'The connection cannot keep up with the movie, so a camera is off the table.'
    if (preflight.need > 0 && preflight.mbps < preflight.need * 1.3) {
      return `The connection has ${preflight.mbps.toFixed(1)} Mbps and the movie needs about ${(preflight.need * 1.3).toFixed(1)} Mbps to make room for a camera.`
    }
    return null
  })()

  const toggleCamera = () => {
    if (cameraLive) {
      camera.current?.enable(false)
      return
    }
    if (cameraReason) {
      toast(cameraReason)
      return
    }
    camera.current?.enable(true, cameraQuality)
    // §14.3: turning it on re-runs the split, so the host sees the new numbers.
    if (isHost) {
      const host = engine.current as Host | null
      void host
        ?.preflight()
        .then((result) => {
          setPreflight(result)
          toast('Camera on', { description: preflightLine({ ...result, camera: true }) })
        })
        .catch(() => undefined)
    }
  }
  // The browser owns the exit (Esc, a swipe, the system button), so the layout
  // follows it instead of keeping a second idea of "fullscreen".
  useEffect(() => {
    const sync = () => setNativeTheater(document.fullscreenElement === screen.current)
    document.addEventListener('fullscreenchange', sync)
    return () => document.removeEventListener('fullscreenchange', sync)
  }, [])
  /**
   * §17.7 (§28.104): hold a screen wake lock while the movie plays.
   *
   * The lock follows the `<video>` element on this tab, host or viewer: `play`
   * asks for it; `pause`, `ended`, a media error, tab hide and leaving the
   * room release it. The page asks again on the next visible beat if the movie
   * still plays. An unsupported browser or a refusal is silent: the movie plays
   * as before and no text on screen changes.
   */
  useEffect(() => {
    const element = video.current
    if (!element) return
    let sentinel: WakeLockSentinel | null = null
    let pending = false
    let stopped = false
    const release = () => {
      const lock = sentinel
      sentinel = null
      if (!lock || lock.released) return
      trace('wake lock: released')
      void lock.release().catch(() => undefined)
    }
    const hold = () => {
      // §28.104 review: a sentinel the browser has released must not block a
      // new request, even when its `release` event has not run yet.
      if (sentinel?.released) sentinel = null
      if (stopped || pending || sentinel || element.paused || element.ended) return
      if (document.visibilityState !== 'visible') return
      const api = navigator.wakeLock
      if (!api || typeof api.request !== 'function') return
      pending = true
      // The promise chain also catches a browser that throws from `request`.
      void Promise.resolve()
        .then(() => api.request('screen'))
        .then((lock) => {
          pending = false
          if (stopped || element.paused || element.ended || document.visibilityState !== 'visible') {
            void lock.release().catch(() => undefined)
            return
          }
          sentinel = lock
          trace('wake lock: held')
          lock.addEventListener('release', () => {
            if (sentinel !== lock) return
            sentinel = null
            trace('wake lock: released')
          })
        })
        .catch(() => {
          pending = false
          trace('wake lock: refused')
        })
    }
    const onPlay = () => hold()
    const onPause = () => release()
    const onVisible = () => {
      // §28.104 review: release on hide here, not only when the browser drops
      // the lock by itself.
      if (document.visibilityState === 'visible') hold()
      else release()
    }
    element.addEventListener('play', onPlay)
    element.addEventListener('pause', onPause)
    element.addEventListener('ended', onPause)
    element.addEventListener('error', onPause)
    document.addEventListener('visibilitychange', onVisible)
    if (!element.paused) hold()
    return () => {
      stopped = true
      element.removeEventListener('play', onPlay)
      element.removeEventListener('pause', onPause)
      element.removeEventListener('ended', onPause)
      element.removeEventListener('error', onPause)
      document.removeEventListener('visibilitychange', onVisible)
      release()
    }
  }, [])
  const hostUnreachable = isHost && hostStatus && !hostStatus.ready && hostStatus.state === 'companion app not reachable'
  /** §21.4: the pair compared `hello` protocol versions and ended with protocol-mismatch. */
  const protocolMismatch =
    (isHost && hostStatus?.state === 'protocol-mismatch') || (!isHost && viewerStatus?.state === 'protocol-mismatch')
  const relay = (isHost ? hostStatus?.relay : viewerStatus?.relay) ?? null
  const relayStopped = relay?.spent ? (relay.why === 'time' ? RELAY_TIME : RELAY_CAP) : null
  /**
   * §28.49: both ends are told which path the movie is taking. `direct` used to
   * say nothing at all, which left the one question a relayed session makes
   * urgent — "is this the path that costs?" — unanswerable from the screen.
   */
  const relayed = relay?.mode === 'relayed'
  const relayMinutes = relayed && relay && relay.until > 0 ? Math.max(0, Math.ceil((relay.until - now) / 60_000)) : 0
  // The badge counts down by itself; nothing else on this screen needs a clock.
  useEffect(() => {
    if (!relayed || !relay?.until) return
    const timer = window.setInterval(() => setNow(Date.now()), 15_000)
    return () => window.clearInterval(timer)
  }, [relayed, relay?.until])
  /**
   * §28.45: the element stopped reading and the viewer is putting it back
   * together, so the media error under it is not the last word yet.
   */
  const viewerRecovering = !isHost && viewerStatus?.recovering === true
  const blocked =
    (viewerRecovering ? null : error) ??
    relayStopped ??
    (protocolMismatch ? 'One of you needs to refresh the page.' : null) ??
    (hostUnreachable ? "The companion app isn't running. Open it, then try again." : null)

  /** §28.36: the one code box, in the offer and in the stopped panel. */
  const codeEntry = (
    <form
      className="mt-4 flex flex-col items-center gap-2"
      onSubmit={(event) => {
        event.preventDefault()
        if (unlockCode.length === 6 && !unlockBusy) void unlock()
      }}
    >
      <input
        inputMode="numeric"
        autoComplete="one-time-code"
        aria-label="Six-digit code"
        placeholder="000000"
        maxLength={6}
        value={unlockCode}
        onChange={(event) => setUnlockCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
        className="w-32 rounded-md border bg-background px-3 py-2 text-center font-mono text-lg tracking-[0.3em] text-foreground placeholder:text-muted-foreground"
      />
      <Button variant="hero" size="sm" type="submit" disabled={unlockBusy || unlockCode.length !== 6}>
        {unlockBusy ? 'Checking…' : 'Unlock'}
      </Button>
      {unlockNote && <p className="max-w-xs text-xs text-muted-foreground">{unlockNote}</p>}
    </form>
  )

  const hostPct =
    !isHost && dur && viewerStatus && viewerStatus.hostPosition > 0
      ? Math.min(100, (viewerStatus.hostPosition / dur) * 100)
      : null
  const other = members.find((member) => member.id !== meId && member.role !== (isHost ? 'host' : 'viewer'))?.name ?? hostName
  /** §28.56: a camera is labelled with the seat it belongs to, wherever it sits. */
  const camName = (id: string) =>
    id === HOST_ID ? hostName || 'Host' : (members.find((member) => member.id === id)?.name ?? 'Guest')
  /**
   * §28.68: the column's seats. Every other member gets one whether or not their
   * camera is on, because a name is what the talking mark needs — and a member's
   * signalling name is the host's fixed id or its own seat id.
   *
   * §28.72: the seat is drawn from what the room was told (mic and camera), not
   * from whether a stream happens to sit in `cams`. A stream left behind by a
   * phone that reloaded used to be a black tile nobody could get rid of.
   */
  /** §14.2: silence or restore one person's voice on this device only. */
  const toggleSeatMute = (id: string) => {
    const next = !mutedSeats.includes(id)
    voice.current?.setSeatMuted(id, next)
    setMutedSeats((current) => (next ? [...current, id] : current.filter((one) => one !== id)))
  }
  const seats: SeatOther[] = members
    .filter((member) => member.id !== meId)
    .map((member) => {
      const id = member.role === 'host' ? HOST_ID : member.id
      return {
        id,
        name: member.role === 'host' ? hostName || member.name || 'Host' : member.name || 'Guest',
        stream: cams.find((one) => one.id === id)?.stream ?? null,
        talking: (voiceStatus?.talking ?? []).includes(id),
        micOn: member.mic === true,
        cameraOn: member.cam === true,
        muted: mutedSeats.includes(id),
        onMute: () => toggleSeatMute(id),
      }
    })
  /** Only a camera somebody says is on goes over the movie (§28.72). */
  const liveCams = cams.filter((one) => seats.some((seat) => seat.id === one.id && seat.cameraOn))
  // §12.5: the host is the one who has to say who it is holding the movie for.
  // The pre-flight panels own the stage while they are up: a "waiting for" box
  // behind them would say the movie is about to start when it is not.
  const waitOver = check === 'running' || check === 'slow' || check === 'refused'
  /**
   * §28.44: a viewer that joins during the host's pre-flight has the movie's
   * size and type but not its bytes, and a bare 0:00 at that point reads as a
   * broken player. The wait says what it is for, and leaves as soon as the
   * bytes are released.
   */
  const viewerPreparing = !isHost && Boolean(viewerStatus?.size) && !viewerStatus?.fileReady
  const waitingLine = blocked
    ? null
    : isHost && hostStatus?.waitingFor
      ? `Waiting for ${hostStatus.waitingFor}.`
      : viewerRecovering
        ? 'Reconnecting the movie…'
        : buffering
          ? relay?.allowance === 'refused'
            ? RELAY_SPENT
            : 'Waiting for the connection.'
          : viewerPreparing
          ? `Waiting for the host's connection check. The movie is ${formatSize(viewerStatus?.size ?? 0)}.`
          : null

  return (
    <div className="cinema-theme flex h-dvh flex-col bg-background text-foreground">
      <header className="flex min-h-16 shrink-0 flex-wrap items-center gap-2 border-b bg-background px-3 py-2 sm:gap-4 sm:px-6">
        <span className="hidden lg:block">
          <Wordmark />
        </span>
        <Button
          variant="quiet"
          size="sm"
          className="font-mono"
          title="Copy code"
          onClick={() => {
            navigator.clipboard?.writeText(code).catch(() => {})
            toast('Copied')
          }}
        >
          {code}
        </Button>
        <span className="hidden text-xs text-muted-foreground sm:inline">{hostName || me} hosting</span>
        {newVersion && <NewVersionNotice />}
        {/* §13.7: the split in plain numbers, where the host can see it again. */}
        {preflight && preflight.verdict !== 'unknown' && (
          <span className="hidden font-mono text-[10px] text-muted-foreground lg:inline" title="Measured before playback started">
            {preflightLine({ ...preflight, camera: cameraLive })}
          </span>
        )}
        {/* §10.3: a relayed session is announced, because it is the one that
            costs — and §28.49 makes the direct case say so too, so the badge is
            always the answer to "which path is this?". */}
        {relay && relay.mode !== 'unknown' && (
          <span
            className={`flex items-center gap-1.5 rounded-full border px-2 py-0.5 font-mono text-[10px] tracking-wide ${
              relayed ? 'border-butter/60 text-butter' : 'border-border text-muted-foreground'
            }`}
            title={
              relayed
                ? 'These two computers could not connect directly, so the movie is going through a relay server'
                : 'The movie is going straight between the two computers'
            }
          >
            <span className={`size-1.5 rounded-full ${relayed ? 'bg-butter' : 'bg-ok'}`} />
            {relayed ? (relayMinutes > 0 ? `Relayed · ${relayMinutes} min left` : 'Relayed') : 'Direct'}
          </span>
        )}
        {/* §28.70: an open microphone is the one thing on this screen that spends
            something the room can hear, so the header carries it as well as the
            tile — the tile scrolls away, the header does not. */}
        {micOpen && (
          <span
            role="status"
            className="flex items-center gap-1.5 rounded-full border border-butter/60 px-2 py-0.5 font-mono text-[10px] tracking-wide text-butter"
            title="Your microphone is open. Without headphones the room hears the movie echoed back through it."
          >
            <Headphones aria-hidden className="size-3" />
            Headphones needed
          </span>
        )}
        <div className="ml-auto flex items-center gap-2">
          {members.slice(0, 3).map((member) => (
            <span key={member.id} title={member.name}>
              <Seat name={member.name} size="sm" />
            </span>
          ))}
          <div className="mx-1 h-6 w-px bg-border" />
          <LeaveButton onLeave={onEnd} />
        </div>
      </header>

      {/* §28.72: a phone on its side has no height to give a sheet. The chat
          becomes the right-hand column it is on a desktop, so the film keeps
          the width it was rotated for instead of a 67 px strip. */}
      <div className="flex min-h-0 flex-1 flex-col max-md:landscape:flex-row md:flex-row">
        <div
          ref={screen}
          className={`relative flex min-w-0 flex-1 flex-col bg-background ${
            // §28.101: the in-page fullscreen stage covers the whole viewport;
            // `dvh` keeps its bottom bar above the phone's own toolbar.
            inPageFull ? 'fixed inset-0 z-50 h-[100dvh]' : ''
          }`}
        >
          <div
            className={`relative flex min-h-0 flex-1 items-center justify-center overflow-hidden ${
              theater ? 'bg-black' : 'bg-background'
            } ${isHost && !theater ? 'cursor-pointer' : ''}`}
            onClick={
              isHost
                ? (event) => {
                    // §13.5's panels sit inside this area, and clicking the
                    // picture plays or pauses. A click on **Start anyway** is
                    // the host's decision, not a toggle: it started the movie
                    // and this handler paused it in the same click (§28.28).
                    if ((event.target as HTMLElement).closest('button, a, input, textarea')) return
                    // §28.73: in fullscreen a tap is for the controls, which
                    // come back through the same pointer event; the film keeps
                    // playing and the bar's own button is the second tap.
                    if (theater) return
                    toggle()
                  }
                : undefined
            }
          >
            {/* §28.72: the picture fills the stage it is given, to the edges. A
                phone in portrait has very little height for a 16:9 film once the
                header, the chat and the controls have taken theirs; anything
                short of the whole stage made the movie a stamp in the middle. */}
            {/* §28.76: iOS renders an absolutely positioned <video> as a black
                frame while its audio plays. The wrapper is positioned instead. */}
            <div className="absolute inset-0">
              <video
                ref={video}
                playsInline
                className="block size-full bg-background object-contain"
                onPlay={() => {
                  setPlaying(true)
                  // A source that reads again is not the failure any more, so
                  // the panel leaves when the element recovers (§28.45).
                  setError(null)
                }}
                onPause={() => setPlaying(false)}
                onTimeUpdate={(event) => setTime(event.currentTarget.currentTime)}
                onLoadedMetadata={(event) => {
                  // §28.53: a recovered source has its metadata back, so the media
                  // error under it is over even when the host is paused and no
                  // `play` event ever arrives to clear it. The host has no
                  // recovery, so its panel keeps saying what went wrong.
                  if (!isHost) setError(null)
                  setDur(Number.isFinite(event.currentTarget.duration) ? event.currentTarget.duration : 0)
                }}
                onWaiting={() => setBuffering(true)}
                onPlaying={() => setBuffering(false)}
                onCanPlay={() => setBuffering(false)}
                onEnded={() => {
                  if (!isHost) return
                  setPlaying(false)
                  onMovieEnded()
                }}
                onError={(event) => {
                  trace(`media error ${event.currentTarget.error?.code} ${event.currentTarget.error?.message ?? ''}`)
                  setError(mediaErrorText(event.currentTarget.error, viewerStatus?.mime ?? '', viewerStatus?.rangeFault === true))
                }}
              />
            </div>

            {!isHost && viewerStatus?.soundBlocked && (
              <button
                type="button"
                className="absolute bottom-3 left-1/2 z-20 flex -translate-x-1/2 items-center gap-2 rounded-full border bg-card/95 px-3 py-1.5 text-xs shadow-sm"
                onClick={() => {
                  const element = video.current
                  if (!element) return
                  element.muted = false
                  void element.play().catch(() => undefined)
                }}
              >
                <Volume2 aria-hidden className="size-3.5" />
                Tap to hear the movie
              </button>
            )}

            {showVideoInfo && (
              <div
                className="absolute left-2 top-2 z-20 max-w-[calc(100%-1rem)] rounded-md border bg-card/95 p-2 font-mono text-[10px] leading-snug text-foreground shadow-sm"
              >
                {videoInfo ? (
                  <>
                    <p>
                      Video {videoInfo.width}×{videoInfo.height} · box {videoInfo.size} · {videoInfo.position}
                    </p>
                    <p>
                      {videoInfo.paused ? 'paused' : 'playing'} · ready {videoInfo.readyState} · net {videoInfo.networkState} · t{' '}
                      {videoInfo.currentTime}s
                    </p>
                    <p>Frames: {videoInfo.frames ?? 'n/a'} · error: {videoInfo.error ?? 'none'}</p>
                  </>
                ) : (
                  <p>No video element.</p>
                )}
                {phoneInfo && (
                  <>
                    <p>Audio session: {phoneInfo.audioSession}</p>
                    <p>
                      Voice: {voiceStatus?.state ?? 'off'} · {voiceStatus?.connected ?? 0} connected · remote audio{' '}
                      {phoneInfo.remotePlaying} playing / {phoneInfo.remoteElements} element
                      {phoneInfo.remoteElements === 1 ? '' : 's'}
                    </p>
                  </>
                )}
                {appleTouch && !isHost && (
                  <div className="mt-1 border-t pt-1">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={voiceOff}
                      onClick={toggleVoiceOff}
                      className={`rounded border px-1.5 py-0.5 text-[10px] ${
                        voiceOff ? 'bg-butter text-background' : 'bg-card text-foreground'
                      }`}
                    >
                      Voice off (test): {voiceOff ? 'ON' : 'off'}
                    </button>
                  </div>
                )}
                {!isHost && viewerStatus && (
                  <p>
                    Buf {viewerStatus.ahead.toFixed(1)}s · drift {Math.round(viewerStatus.driftNowMs)}ms · rate{' '}
                    {viewerStatus.rateNow.toFixed(2)} · resyncs {viewerStatus.resyncs}
                  </p>
                )}
                {!isHost && viewerStatus && viewerStatus.corrections.length > 0 && (
                  <p className="break-all">
                    Corrections:{' '}
                    {viewerStatus.corrections
                      .slice(-3)
                      .map((one) => `${one.kind} ${one.driftMs}ms (lead ${one.leadMs}ms)`)
                      .join(' | ')}
                  </p>
                )}
                {!isHost && viewerStatus && (
                  <p className="break-all">
                    Ranges: {viewerStatus.rangesRequested} asked / {viewerStatus.ranges} done
                    {viewerStatus.rangeFault ? ' · FAULT' : ''}
                  </p>
                )}
                {!isHost && viewerStatus?.lastError && <p className="break-all">Last: {viewerStatus.lastError}</p>}
                {!isHost && viewerStatus && viewerStatus.rangeErrors.length > 0 && (
                  <p className="break-all">Range errors: {viewerStatus.rangeErrors.slice(-2).join(' | ')}</p>
                )}
                {!isHost && viewerStatus && viewerStatus.rangesSeen.length > 0 && (
                  <p className="break-all">Range lines: {viewerStatus.rangesSeen.slice(-2).join(' | ')}</p>
                )}
              </div>
            )}

            {/* §28.49: reactions climb over the movie for everyone in the room. */}
            <div aria-hidden className="pointer-events-none absolute inset-0 z-10 overflow-hidden">
              {floats.map((float) => (
                <span
                  key={float.key}
                  className="reaction"
                  style={
                    {
                      left: `${float.left}%`,
                      '--drift': `${float.drift}px`,
                      '--scale': float.scale,
                      '--tilt': `${float.tilt}deg`,
                    } as CSSProperties
                  }
                >
                  {float.emoji}
                </span>
              ))}
            </div>

            {/* §28.56: a camera over the movie is a camera covering the movie, so
                with the chat open the tiles live in that column and only fall
                back to the stage when there is no column to sit in.
                §28.98: fullscreen shows the stage column only, so the chat
                column and its previews are out of sight. The tiles go over the
                film there even when the chat is open, or a guest in fullscreen
                could not see the other guests' cameras at all. */}
            {(theater || !chatOpen) &&
              liveCams.map((one, index) => (
                <CameraTile key={one.id} seat={one.id} stream={one.stream} index={index} name={camName(one.id)} />
              ))}

            {link === 'unreachable' && (
              <div
                className="pointer-events-none absolute left-1/2 top-3 z-20 -translate-x-1/2 rounded-full border bg-card/95 px-3 py-1.5 text-xs text-muted-foreground shadow-sm sm:top-5"
              >
                <span className="mr-2 inline-block size-1.5 rounded-full bg-butter align-middle" />
                Room service unreachable, reconnecting…
              </div>
            )}

            {!playing && !blocked && isHost && (
              <span className="pointer-events-none absolute grid size-16 place-items-center rounded-full bg-primary text-primary-foreground">
                <Play className="ml-1 size-7" fill="currentColor" />
              </span>
            )}

            {check === 'running' && (
              <div
                role="status"
                className="pointer-events-none absolute left-1/2 top-1/2 w-64 -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-lg border bg-card text-center text-sm"
              >
                <p className="px-4 py-3">Checking the connection…</p>
                <div className="h-0.5 bg-border">
                  <div className="h-full w-1/3 animate-indeterminate bg-primary" />
                </div>
              </div>
            )}

            {/* §13.5/§13.6: the verdict that stops the movie instead of starting
                one that will not survive it. */}
            {(check === 'slow' || check === 'refused') && preflight && (
              <div className="absolute inset-0 z-20 grid place-items-center bg-background/90 px-6 text-center">
                <div className="max-w-sm">
                  <Film className="mx-auto mb-4 size-8 text-muted-foreground" />
                  <p className="text-sm">{preflightMessage(preflight)}</p>
                  <p className="mt-3 font-mono text-xs text-muted-foreground">{preflightLine(preflight)}</p>
                  <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
                    {check === 'slow' && isHost && (
                      <Button
                        variant="hero"
                        size="sm"
                        onClick={() => {
                          setCheck('done')
                          void engine.current?.startPlayback(startAt).catch(() => undefined)
                        }}
                      >
                        Start anyway
                      </Button>
                    )}
                    <Button variant="secondary" size="sm" onClick={onEnd}>
                      Back to start
                    </Button>
                  </div>
                </div>
              </div>
            )}

            {waitingLine && !waitOver && (
              <div className="absolute left-1/2 top-1/2 w-64 -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-lg border bg-card text-center text-sm">
                <p className="px-4 py-3">{waitingLine}</p>
                <div className="h-0.5 bg-border">
                  <div className="h-full w-1/3 animate-indeterminate bg-primary" />
                </div>
              </div>
            )}

            {/* §28.36: the relay carried this connection, so say what that
                means before the twenty minutes are up rather than after. */}
            {relayPrompt && !blocked && (
              <div className="absolute inset-0 z-20 grid place-items-center bg-background/90 px-6 text-center">
                <div className="max-w-md">
                  <Film className="mx-auto mb-4 size-8 text-muted-foreground" />
                  <p className="text-sm">
                    This network has to use the relay. The two devices could not find each other directly, so the movie is
                    going through the one path that costs.
                  </p>
                  <p className="mt-2 text-xs text-muted-foreground">
                    It is free here for twenty minutes. Switching this device to another Wi-Fi, or to mobile data, and
                    rejoining might play without the relay and without a limit.
                  </p>
                  {relayPrompt === 'code' ? (
                    <>
                      {codeEntry}
                      <Button variant="quiet" size="sm" className="mt-2" onClick={() => setRelayPrompt('net')}>
                        Back
                      </Button>
                    </>
                  ) : (
                    <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
                      <Button variant="hero" size="sm" onClick={() => setRelayPrompt(null)}>
                        Use the relay for 20 minutes
                      </Button>
                      <Button variant="secondary" size="sm" onClick={() => window.location.reload()}>
                        I've switched — rejoin
                      </Button>
                      <Button variant="quiet" size="sm" onClick={() => setRelayPrompt('code')}>
                        I have a code
                      </Button>
                    </div>
                  )}
                </div>
              </div>
            )}

            {blocked && (
              <div className="absolute inset-0 grid place-items-center bg-background/90 px-6 text-center">
                <div className="max-w-sm">
                  <Film className="mx-auto mb-4 size-8 text-muted-foreground" />
                  <p className="text-sm">{blocked}</p>
                  {relay?.why === 'time' && relayPrompt !== 'code' && (
                    <Button variant="hero" size="sm" className="mt-5" onClick={() => setRelayPrompt('code')}>
                      I have a code
                    </Button>
                  )}
                  {relay?.why === 'time' && relayPrompt === 'code' && codeEntry}
                  <Button variant="secondary" size="sm" className="mt-5" onClick={onEnd}>
                    Back to start
                  </Button>
                </div>
              </div>
            )}
          </div>

          <div
            role="toolbar"
            aria-label="Movie controls"
            className={`flex items-center gap-1.5 px-3 transition-opacity duration-200 sm:gap-3 sm:px-6 ${
              theater
                ? 'absolute inset-x-0 bottom-0 z-30 h-20 bg-gradient-to-t from-background/90 via-background/60 to-transparent pt-4'
                : 'h-20 shrink-0 border-t bg-background'
            } ${idle ? 'opacity-0 focus-within:opacity-100' : 'opacity-100'} ${theater && idle ? 'pointer-events-none' : ''}`}
          >
            {isHost ? (
              <div className="flex items-center gap-1">
                <Button
                  variant="quiet"
                  size="icon"
                  className="relative size-8 sm:size-9"
                  title="Back 5 seconds"
                  aria-label="Back 5 seconds"
                  onClick={() => seek((video.current?.currentTime ?? 0) - 5, 'back')}
                >
                  <RotateCcw />
                  <span className="absolute bottom-1.5 right-1 font-mono text-[9px] leading-none">5</span>
                </Button>
                <Button
                  variant="hero"
                  size="icon"
                  className="size-8 rounded-full sm:size-9"
                  onClick={toggle}
                  title="Play / pause"
                  aria-label={playing ? 'Pause' : 'Play'}
                >
                  {playing ? <Pause fill="currentColor" /> : <Play fill="currentColor" />}
                </Button>
                <Button
                  variant="quiet"
                  size="icon"
                  className="relative size-8 sm:size-9"
                  title="Forward 5 seconds"
                  aria-label="Forward 5 seconds"
                  onClick={() => seek((video.current?.currentTime ?? 0) + 5, 'forward')}
                >
                  <RotateCw />
                  <span className="absolute bottom-1.5 right-1 font-mono text-[9px] leading-none">5</span>
                </Button>
              </div>
            ) : (
              <span
                className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground"
                title={`Guests follow ${hostName || 'the host'}`}
                aria-label={`Following ${hostName || 'the host'}`}
              >
                <RefreshCw className="size-4 shrink-0" />
                <span className="hidden sm:inline">Following {hostName || 'the host'}</span>
              </span>
            )}
            <span className="hidden shrink-0 font-mono text-xs text-muted-foreground sm:inline">
              {formatTime(time)} / {formatTime(dur)}
            </span>
            <span className="shrink-0 font-mono text-xs text-muted-foreground sm:hidden">{formatTime(time)}</span>
            <Timeline
              duration={dur}
              time={time}
              isHost={isHost}
              hostPct={hostPct}
              hostName={hostName || ''}
              onSeek={(target) => seek(target)}
              sheet={isHost ? sprite.sheet : null}
              version={sprite.version}
              onInteract={() => setSpriteOn(true)}
            />
            <Popover>
              <PopoverTrigger asChild>
                <Button variant="quiet" size="icon" className="size-8 shrink-0 sm:size-9" aria-label="Volume">
                  <Volume2 />
                </Button>
              </PopoverTrigger>
              <PopoverContent className="cinema-theme w-60 space-y-4 rounded-lg text-foreground">
                <div className="space-y-2">
                  <p className="text-sm">Movie</p>
                  <Slider
                    label="Movie volume"
                    value={[vol]}
                    onValueChange={([value]) => {
                      setVol(value ?? 0)
                      setMuted(false)
                    }}
                    max={100}
                  />
                </div>
                <label className="flex items-center gap-2 text-sm">
                  <Checkbox checked={muted} onCheckedChange={(checked) => setMuted(checked === true)} /> Mute movie
                </label>
                {/* §14.2: the voices have their own slider, master mute and
                    optional ducking, all separate from the movie's sound. */}
                <div className="space-y-2 border-t pt-3">
                  <p className="text-sm">Voices</p>
                  <Slider
                    label="Voice volume"
                    value={[voiceVol]}
                    onValueChange={([value]) => {
                      setVoiceVol(value ?? 0)
                      setVoicesMuted(false)
                    }}
                    max={100}
                  />
                </div>
                <label className="flex items-center gap-2 text-sm">
                  <Checkbox checked={voicesMuted} onCheckedChange={(checked) => setVoicesMuted(checked === true)} /> Mute
                  voices
                </label>
                <label className="flex items-start gap-2 text-sm">
                  <Checkbox
                    className="mt-0.5"
                    checked={duckOn}
                    onCheckedChange={(checked) => setDuckOn(checked === true)}
                  />
                  <span>Duck the movie while someone talks</span>
                </label>
              </PopoverContent>
            </Popover>
            {/* §28.72: the microphone and camera belong to the seat tile while the
                chat is open, and to this bar only once the chat is collapsed and
                the tile is out of reach. The key `V` still holds the microphone
                either way. */}
            {!chatOpen && (
              <>
                <Button
                  variant={talking ? 'hero' : 'quiet'}
                  size="icon"
                  className="size-8 shrink-0 sm:size-9"
                  aria-label={talking ? 'Turn the microphone off' : 'Turn the microphone on'}
                  aria-pressed={talking}
                  title={
                    voiceStatus?.state === 'blocked'
                      ? (voiceStatus.error ?? 'Microphone blocked')
                      : talking
                        ? 'Turn the microphone off'
                        : 'Turn the microphone on'
                  }
                  onClick={() => setMic(!talking)}
                >
                  {voiceStatus?.state === 'blocked' ? <MicOff /> : <Mic />}
                </Button>
                <Button
                  variant={cameraLive ? 'hero' : 'quiet'}
                  size="icon"
                  aria-label={cameraLive ? 'Turn the camera off' : 'Turn the camera on'}
                  aria-pressed={cameraLive}
                  title={cameraReason ?? (cameraStatus?.state === 'blocked' ? (cameraStatus.error ?? 'Camera blocked') : 'Camera')}
                  className={`size-8 shrink-0 sm:size-9 ${cameraReason && !cameraLive ? 'opacity-50' : ''}`}
                  onClick={toggleCamera}
                >
                  {cameraLive ? <Video /> : <VideoOff />}
                </Button>
              </>
            )}
            {/* §28.99: fullscreen hides the chat column and left no way back to
                the chat. This button is in the control bar, so it hides and
                returns with the bar. Opening the chat leaves fullscreen. */}
            {theater && (
              <Button
                variant="quiet"
                size="icon"
                className="relative size-8 shrink-0 sm:size-9"
                aria-label={unread > 0 ? `Open chat, ${unread} unread` : 'Open chat'}
                title="Open chat — leaves full screen"
                onClick={openChat}
              >
                <MessageSquare />
                {unread > 0 && (
                  <span className="absolute -right-0.5 -top-0.5 grid size-4 place-items-center rounded-full bg-primary text-[9px] font-bold text-primary-foreground">
                    {unread}
                  </span>
                )}
              </Button>
            )}
            <Button
              variant="quiet"
              size="icon"
              className="size-8 shrink-0 sm:size-9"
              aria-label={showVideoInfo ? 'Hide video details' : 'Show video details'}
              aria-pressed={showVideoInfo}
              title="Video details"
              onClick={() => setShowVideoInfo((open) => !open)}
            >
              <Info />
            </Button>
            <Button variant="quiet" size="icon" className="size-8 shrink-0 sm:size-9" aria-label="Fullscreen" onClick={goFullscreen}>
              <Maximize />
            </Button>
          </div>
        </div>

        {chatOpen ? (
          <aside
            className={`flex shrink-0 flex-col border-t bg-card max-md:landscape:h-auto max-md:landscape:w-72 max-md:landscape:border-l max-md:landscape:border-t-0 md:h-auto md:w-80 md:border-l md:border-t-0 ${
              // §28.56: a 34 vh sheet has no room for a camera strip as well as the
              // message field, so with a camera live it takes the height it needs.
              seats.length > 0 ? 'h-[46vh]' : 'h-[40vh]'
            }`}
          >
            <div className="flex h-16 shrink-0 items-center justify-between border-b px-5">
              <span className="flex items-center gap-2 font-display text-base font-semibold">
                <MessageSquare className="size-4 text-primary" /> Couch chat
              </span>
              <Button variant="quiet" size="icon" aria-label="Collapse chat" onClick={() => setChatOpen(false)}>
                <ChevronRight />
              </Button>
            </div>

            {/* §28.100: the camera previews sit in the chat column, outside the
                message scroll area, so they stay in one place while messages
                come in. §28.99: on a phone they are one compact row of
                thumbnails (64 px pictures), so the messages keep the space. */}
            <div className="z-10 shrink-0 border-b bg-card px-5 py-3">
              <SeatPanel
                self={{
                  name: me,
                  stream: camera.current?.local() ?? null,
                  cameraOn: cameraLive,
                  micOn: talking,
                  talking,
                  cameraNote: cameraReason,
                  micNote: voiceStatus?.state === 'blocked' ? (voiceStatus.error ?? 'Microphone blocked') : null,
                  onCamera: toggleCamera,
                  onMic: setMic,
                }}
                others={seats}
                devices={devices}
                onDevices={setDevices}
              />
            </div>
            <div
              ref={chatScroll}
              role="region"
              aria-label="Chat messages"
              tabIndex={0}
              className="flex-1 space-y-5 overflow-y-auto px-5 py-5"
            >
              {msgs.length === 0 && <p className="text-sm text-muted-foreground">No messages yet.</p>}
              {msgs.map((message, index) => {
                if (message.notice) {
                  return (
                    <p key={message.id} className="text-xs text-muted-foreground">
                      {message.text}
                    </p>
                  )
                }
                const previous = msgs[index - 1]
                const grouped =
                  previous !== undefined &&
                  !previous.notice &&
                  previous.from === message.from &&
                  Math.abs(previous.at - message.at) < 60
                return (
                  <div key={message.id} className="animate-rise">
                    {!grouped && (
                      <div className="flex items-baseline gap-2">
                        <span className={`text-sm font-semibold ${message.from === me ? 'text-mint' : ''}`}>{message.from}</span>
                        <button
                          className="font-mono text-xs text-muted-foreground hover:text-foreground"
                          onClick={() => seek(message.at)}
                        >
                          {formatTime(message.at)}
                        </button>
                      </div>
                    )}
                    <p className="whitespace-pre-wrap break-words text-sm">{message.text}</p>
                  </div>
                )
              })}
              <div ref={chatEnd} />
            </div>
            <div className="h-6 px-4 text-xs text-muted-foreground" role="status" aria-live="polite">
              {typing && typing.until > Date.now() ? `${typing.name} is typing...` : ''}
            </div>
            {/* §28.49: one tap throws an emoji on everyone's screen. The pencil
                makes the row yours; it resets with the room. */}
            <div className="border-t px-4 py-2">
              {/* §28.55: the picker sits *above* the row while editing. Its panel opens
                  upward, and a row underneath the trigger would be the one thing it
                  covered — the row is where a picked emoji lands, so it has to stay
                  visible while the panel is open. */}
              {editingReactions && (
                <div className="mb-1 flex flex-wrap items-center gap-2">
                  {/* §28.49: the row is filled from the picker, not typed into:
                      an emoji is not something a plain field can be asked for. */}
                  <Popover>
                    <PopoverTrigger asChild>
                      <Button variant="secondary" size="sm" aria-label="Pick an emoji to add to your reactions">
                        <SmilePlus className="size-4" />
                        Pick an emoji
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent className="cinema-theme w-64 rounded-lg" align="start">
                      <div className="grid grid-cols-8 gap-1">
                        {CHAT_EMOJI.map((emoji) => (
                          <button
                            key={emoji}
                            type="button"
                            onClick={() => addQuick(emoji)}
                            disabled={quick.includes(emoji)}
                            className="grid size-7 place-items-center rounded text-lg leading-none hover:bg-accent disabled:opacity-30"
                            aria-label={`Add ${emoji} to your reactions`}
                          >
                            {emoji}
                          </button>
                        ))}
                      </div>
                    </PopoverContent>
                  </Popover>
                  <Button variant="link" size="sm" type="button" onClick={() => setQuick(DEFAULT_REACTIONS)}>
                    Reset
                  </Button>
                </div>
              )}
              <div className="flex flex-wrap items-center gap-0.5">
                {quick.map((emoji) => (
                  <span key={emoji} className="relative">
                    <button
                      type="button"
                      onClick={() => sendReaction(emoji)}
                      className="grid size-8 place-items-center rounded-md text-lg leading-none transition-colors hover:bg-accent"
                      aria-label={`Send ${emoji} to everyone`}
                    >
                      {emoji}
                    </button>
                    {editingReactions && (
                      <button
                        type="button"
                        onClick={() => setQuick((current) => current.filter((one) => one !== emoji))}
                        className="absolute -right-1 -top-1 grid size-4 place-items-center rounded-full bg-secondary text-secondary-foreground"
                        aria-label={`Remove ${emoji}`}
                      >
                        <X className="size-2.5" />
                      </button>
                    )}
                  </span>
                ))}
                <Button
                  variant="quiet"
                  size="icon"
                  className="ml-auto size-8"
                  aria-label={editingReactions ? 'Done editing reactions' : 'Choose your reactions'}
                  aria-pressed={editingReactions}
                  title="Choose your reactions"
                  onClick={() => setEditingReactions((current) => !current)}
                >
                  <Pencil className="size-3.5" />
                </Button>
              </div>
            </div>
            <div className="px-3 pb-3 pt-2">
              <div className="flex items-end gap-2">
                <textarea
                  ref={composer}
                  rows={1}
                  maxLength={500}
                  value={draft}
                  onChange={(event) => {
                    setDraft(event.target.value)
                    if (event.target.value.trim()) sendTyping()
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && !event.shiftKey) {
                      event.preventDefault()
                      send()
                    }
                  }}
                  placeholder="Add your commentary…"
                  aria-label="Message the room"
                  className="field-sizing-content max-h-20 min-w-0 flex-1 resize-none rounded-md border bg-background px-3 py-2.5 text-sm placeholder:text-muted-foreground"
                />
                <Popover>
                  <PopoverTrigger asChild>
                    <Button variant="quiet" size="icon" className="h-10 w-10" aria-label="Add an emoji to your message">
                      <SmilePlus />
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent className="cinema-theme w-64 rounded-lg" align="end">
                    <div className="grid grid-cols-8 gap-1">
                      {CHAT_EMOJI.map((emoji) => (
                        <button
                          key={emoji}
                          type="button"
                          onClick={() => insertEmoji(emoji)}
                          className="grid size-7 place-items-center rounded text-lg leading-none hover:bg-accent"
                          aria-label={`Insert ${emoji}`}
                        >
                          {emoji}
                        </button>
                      ))}
                    </div>
                  </PopoverContent>
                </Popover>
                <Button variant="hero" size="icon" className="h-10 w-10" aria-label="Send message" disabled={!draft.trim()} onClick={send}>
                  <Send />
                </Button>
              </div>
              <div className="mt-1 flex justify-between text-[11px] text-muted-foreground">
                <span />
                {draft.length >= 460 && <span className="font-mono">{draft.length}/500</span>}
              </div>
            </div>
          </aside>
        ) : (
          <Button
            variant="quiet"
            onClick={openChat}
            aria-label={unread > 0 ? `Open chat, ${unread} unread` : 'Open chat'}
            className="absolute bottom-24 right-4 z-20 flex size-12 items-center justify-center rounded-full border bg-card md:static md:h-auto md:w-10 md:rounded-none md:border-y-0 md:border-r-0"
          >
            <MessageSquare className="size-4" />
            {unread > 0 && (
              <span className="absolute right-0 top-0 grid size-5 place-items-center rounded-full bg-primary text-[10px] font-bold text-primary-foreground md:static md:ml-1">
                {unread}
              </span>
            )}
          </Button>
        )}
      </div>
      {/* §17.6 (§28.105): one polite live region for buffering, waiting and sync notices. */}
      <p className="sr-only" role="status" aria-live="polite">
        {link === 'unreachable' ? 'Room service unreachable, reconnecting. ' : ''}
        {blocked ? `${blocked} ` : waitingLine ? `${waitingLine} ` : playing ? 'Playing. ' : 'Paused. '}
        {talking ? 'Talking. ' : ''}
        {file ? `${file.name}. ` : ''}
        {other ? `In sync with ${other}.` : ''}
      </p>
    </div>
  )
}
