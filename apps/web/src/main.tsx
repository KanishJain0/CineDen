import '@fontsource-variable/dm-sans'
import '@fontsource-variable/bricolage-grotesque'
import '@fontsource-variable/jetbrains-mono'
import './styles.css'
import { useLayoutEffect, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { RouterProvider } from '@tanstack/react-router'
import { router } from './router'
import { browserSupport } from './lib/platform'

const root = createRoot(document.getElementById('root')!)
const support = browserSupport()

/**
 * §28.26's line, and §28.28's fix for where it sat: it measures itself into
 * `--untested-bar`, and `styles.css` shortens every full-height screen by that
 * much. A fixed line over the bottom of the page covered the player's controls
 * and the chat field at phone widths, which is the one place it cannot be.
 */
function UntestedNotice() {
  const ref = useRef<HTMLParagraphElement>(null)
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    const documentRoot = document.documentElement
    const measure = () => documentRoot.style.setProperty('--untested-bar', `${element.offsetHeight}px`)
    // Both, in this order: the class turns the shortening on and the variable
    // says how much, and a screen must never be shortened before it knows by
    // how much.
    documentRoot.classList.add('untested-browser')
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => {
      observer.disconnect()
      documentRoot.classList.remove('untested-browser')
      documentRoot.style.removeProperty('--untested-bar')
    }
  }, [])
  return (
    <p
      ref={ref}
      role="status"
      className="pointer-events-none fixed inset-x-0 bottom-0 z-50 bg-card/95 px-4 pb-[max(0.375rem,env(safe-area-inset-bottom))] pt-1.5 text-center font-mono text-[10px] leading-tight text-muted-foreground"
    >
      iPhone and iPad aren't tested yet — the movie may not play. A Windows PC in Chrome, Edge or Firefox is the
      supported seat.
    </p>
  )
}

// §20.4 `safari`: said on the first paint, so an iPhone is told why rather
// than watching a page sit there and do nothing.
if (support === 'blocked') {
  root.render(
    <div className="grid min-h-dvh place-items-center bg-background px-6 text-center text-foreground">
      <p className="max-w-sm animate-rise text-sm">
        Safari isn't supported yet.
        <span className="mt-2 block text-muted-foreground">
          Open CineDen on a Windows PC in Chrome, Edge or Firefox.
        </span>
      </p>
    </div>,
  )
} else {
  root.render(
    <>
      <RouterProvider router={router} />
      {/* §28.26: an iOS browser that is not Safari is still WebKit, so it is
          let in and told the truth instead of being turned away. It sits over
          the bottom of the page, and §28.28 has every screen stop above it so
          no control ever sits underneath. */}
      {support === 'untested' && <UntestedNotice />}
    </>
  )
}
