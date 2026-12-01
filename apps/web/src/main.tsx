import '@fontsource-variable/dm-sans'
import '@fontsource-variable/bricolage-grotesque'
import '@fontsource-variable/jetbrains-mono'
import './styles.css'
import { createRoot } from 'react-dom/client'
import { RouterProvider } from '@tanstack/react-router'
import { router } from './router'
import { browserSupport } from './lib/platform'

const root = createRoot(document.getElementById('root')!)
const support = browserSupport()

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
          the bottom of the page so no screen has to make room for it; nothing
          below it is a target the app needs. */}
      {support === 'untested' && (
        <p
          role="status"
          className="pointer-events-none fixed inset-x-0 bottom-0 z-50 bg-card/95 px-4 pb-[max(0.375rem,env(safe-area-inset-bottom))] pt-1.5 text-center font-mono text-[10px] leading-tight text-muted-foreground"
        >
          iPhone and iPad aren't tested yet — the movie may not play. A Windows PC in Chrome, Edge or Firefox is the
          supported seat.
        </p>
      )}
    </>
  )
}
