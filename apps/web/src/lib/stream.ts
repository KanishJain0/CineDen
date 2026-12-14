/**
 * §28.74: put a camera stream on a video element and keep the picture there.
 *
 * A phone pauses a remote picture when its page is put away — switching apps to
 * look at the other phone is enough — and it does not start it again by itself.
 * The tile then came back as a black rectangle behind a stream that was still
 * live, which looks exactly like a camera that never connected.
 *
 * Three things are needed, and React's props do not do them from a phone:
 *
 * - `muted` is set as a property, because a phone reads the property and a prop
 *   that only reaches the attribute can be missed.
 * - `play()` is called on attach, again when the page comes back, and twice more
 *   while a camera is still opening. A rejection is the phone's autoplay rule
 *   answering; the next call is what succeeds.
 * - the first frame that is actually presented is reported. A stream has a size
 *   before it has a picture, so `videoWidth` is not evidence; a frame callback
 *   is, and `onPicture` is what lets a tile say "Connecting…" instead of
 *   showing the black box that made the owner think the camera had failed.
 */

type FrameCapable = HTMLVideoElement & {
  requestVideoFrameCallback?: (callback: () => void) => number
  cancelVideoFrameCallback?: (handle: number) => void
}

export function attachStream(
  element: HTMLVideoElement,
  stream: MediaStream,
  onPicture: (drawn: boolean) => void = () => undefined,
): () => void {
  const media = element as FrameCapable
  let frame = 0
  onPicture(false)
  element.muted = true
  element.srcObject = stream

  const play = () => {
    void element.play().catch(() => undefined)
  }
  const draw = () => {
    if (!media.requestVideoFrameCallback) {
      // No frame callback: `playing` is the closest thing to a picture here.
      onPicture(!element.paused)
      return
    }
    if (frame) media.cancelVideoFrameCallback?.(frame)
    frame = media.requestVideoFrameCallback(() => onPicture(true))
  }
  const wake = () => {
    if (document.visibilityState !== 'visible') return
    play()
    draw()
  }

  play()
  draw()
  element.addEventListener('loadedmetadata', play)
  document.addEventListener('visibilitychange', wake)
  window.addEventListener('pageshow', wake)
  // §28.74: a camera that was still opening when the tile mounted is a track
  // the element cannot play yet. Three more tries cover that, and no more.
  const timers = [400, 1500, 4000].map((ms) => window.setTimeout(wake, ms))

  return () => {
    for (const timer of timers) window.clearTimeout(timer)
    if (frame) media.cancelVideoFrameCallback?.(frame)
    element.removeEventListener('loadedmetadata', play)
    document.removeEventListener('visibilitychange', wake)
    window.removeEventListener('pageshow', wake)
    element.srcObject = null
  }
}
