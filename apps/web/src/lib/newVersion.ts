import { useEffect, useState } from 'react'

/**
 * §21.3: how often an open room looks for a newer site build. One small HTML
 * fetch; the room never reloads itself, it only raises the notice.
 */
export const NEW_VERSION_CHECK_MS = 30_000

/** The entry module URL this document was loaded with. */
function loadedEntry(): string | null {
  const script = document.querySelector<HTMLScriptElement>('script[type="module"][src]')
  return script ? new URL(script.src, location.origin).href : null
}

/**
 * §21.3: the entry module URL in the site's current index.html. A new deploy
 * gives the bundle a new hash in its file name, so a different URL means a
 * newer build is on the server.
 */
export async function fetchEntry(): Promise<string | null> {
  try {
    const response = await fetch('/', { cache: 'no-store' })
    if (!response.ok) return null
    const html = await response.text()
    const doc = new DOMParser().parseFromString(html, 'text/html')
    const src = doc.querySelector('script[type="module"][src]')?.getAttribute('src')
    return src ? new URL(src, location.origin).href : null
  } catch {
    return null
  }
}

/**
 * §21.3: true once a newer site build is on the server while this room is
 * open. It only watches; the room decides when the build is applied, after the
 * room ends and never during playback.
 */
export function useNewVersion(): boolean {
  const [ready, setReady] = useState(false)

  useEffect(() => {
    if (ready) return
    let live = true
    const current = loadedEntry()
    const check = async () => {
      if (!current) return
      const next = await fetchEntry()
      if (live && next && next !== current) setReady(true)
    }
    void check()
    const timer = window.setInterval(() => void check(), NEW_VERSION_CHECK_MS)
    const onVisible = () => {
      if (!document.hidden) void check()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      live = false
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [ready])

  return ready
}
