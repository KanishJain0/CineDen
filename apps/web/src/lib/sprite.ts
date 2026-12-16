import { useEffect, useState } from 'react'

/**
 * §28.81: the host's timeline sprite sheet.
 *
 * A grid of small frames sampled across the movie, drawn by a detached <video>
 * that reads the same loopback file the host plays, onto one canvas. The
 * timeline shows the tile for the hovered or dragged time.
 *
 * It lives on the host only: the host has the file and the host is the one who
 * can seek (RULES A3, A7, D5). Nothing is read back from the canvas (no
 * `toDataURL`, no `getImageData`), so it adds no fingerprinting surface
 * (RULES C6). The grid is a fixed size whatever the movie's length — TILES
 * frames of TILE_W × TILE_H, about 5.8 MB — so memory stays bounded (RULES D6).
 */
export const SPRITE_TILE_W = 160
export const SPRITE_TILE_H = 90
export const SPRITE_COLS = 10
export const SPRITE_ROWS = 10
export const SPRITE_TILES = SPRITE_COLS * SPRITE_ROWS

export type SpriteSheet = {
  /** One canvas holding the whole grid; only ever drawn from, never read. */
  canvas: HTMLCanvasElement
  /** Seconds between neighbouring tiles: duration / SPRITE_TILES. */
  interval: number
  /** How many tiles, from the first, have been drawn so far. */
  ready: number
}

/** A seek that never lands must not stall the rest of the sheet. */
const SEEK_TIMEOUT_MS = 8000

/** Resolves once the detached video has metadata, or has refused the file. */
function opened(video: HTMLVideoElement): Promise<boolean> {
  if (video.readyState >= 1) return Promise.resolve(true)
  return new Promise((resolve) => {
    let settled = false
    const finish = (ok: boolean) => {
      if (settled) return
      settled = true
      window.clearTimeout(timer)
      video.removeEventListener('loadedmetadata', onLoaded)
      video.removeEventListener('error', onError)
      resolve(ok)
    }
    const onLoaded = () => finish(true)
    const onError = () => finish(false)
    const timer = window.setTimeout(() => finish(false), SEEK_TIMEOUT_MS)
    video.addEventListener('loadedmetadata', onLoaded)
    video.addEventListener('error', onError)
  })
}

/** Waits for one seek to land, then a drawing task, so the new frame is ready. */
function seekTo(video: HTMLVideoElement, time: number): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false
    const finish = (ok: boolean) => {
      if (settled) return
      settled = true
      window.clearTimeout(timer)
      video.removeEventListener('seeked', onSeeked)
      video.removeEventListener('error', onError)
      resolve(ok)
    }
    const onSeeked = () => window.requestAnimationFrame(() => finish(true))
    const onError = () => finish(false)
    const timer = window.setTimeout(() => finish(false), SEEK_TIMEOUT_MS)
    video.addEventListener('seeked', onSeeked)
    video.addEventListener('error', onError)
    try {
      video.currentTime = time
    } catch {
      finish(false)
    }
  })
}

/**
 * Builds the sheet for `src` while `enabled`. `sheet` is null until it can be
 * built; `version` rises as tiles arrive so an open preview can refresh.
 */
export function useSpriteSheet(
  src: string | null,
  duration: number,
  enabled: boolean,
): { sheet: SpriteSheet | null; version: number } {
  const [sheet, setSheet] = useState<SpriteSheet | null>(null)
  const [version, setVersion] = useState(0)

  useEffect(() => {
    if (!enabled || !src || !Number.isFinite(duration) || duration <= 0) {
      setSheet(null)
      return
    }
    let stopped = false
    const canvas = document.createElement('canvas')
    canvas.width = SPRITE_COLS * SPRITE_TILE_W
    canvas.height = SPRITE_ROWS * SPRITE_TILE_H
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const next: SpriteSheet = { canvas, interval: duration / SPRITE_TILES, ready: 0 }
    setSheet(next)

    const video = document.createElement('video')
    video.muted = true
    video.playsInline = true
    video.preload = 'auto'
    video.setAttribute('aria-hidden', 'true')
    video.style.cssText = 'position:fixed;left:-9999px;top:0;width:2px;height:2px;opacity:0;pointer-events:none'
    const waiting = opened(video)
    video.src = src
    document.body.appendChild(video)
    video.load()

    const cleanup = () => {
      video.removeAttribute('src')
      video.load()
      video.remove()
    }

    void (async () => {
      const ready = await waiting
      if (!ready || stopped) {
        cleanup()
        return
      }
      for (let i = 0; i < SPRITE_TILES && !stopped; i += 1) {
        const at = Math.min(Math.max(0, duration - 0.05), (i / SPRITE_TILES) * duration)
        const reached = await seekTo(video, at)
        if (stopped) break
        if (!reached) continue
        const x = (i % SPRITE_COLS) * SPRITE_TILE_W
        const y = Math.floor(i / SPRITE_COLS) * SPRITE_TILE_H
        ctx.fillStyle = '#000'
        ctx.fillRect(x, y, SPRITE_TILE_W, SPRITE_TILE_H)
        try {
          ctx.drawImage(video, x, y, SPRITE_TILE_W, SPRITE_TILE_H)
        } catch {
          // A frame that cannot be drawn stays dark; carry on with the rest.
        }
        next.ready = i + 1
        // Refresh an open preview every few tiles, not on every one, so the
        // player screen does not re-render a hundred times while it builds.
        if (next.ready % 5 === 0 || next.ready === SPRITE_TILES) setVersion((value) => value + 1)
      }
      cleanup()
    })()

    return () => {
      stopped = true
      cleanup()
    }
  }, [src, duration, enabled])

  return { sheet, version }
}
