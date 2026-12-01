import '@fontsource-variable/dm-sans'
import '@fontsource-variable/bricolage-grotesque'
import '@fontsource-variable/jetbrains-mono'
import './styles.css'
import { createRoot } from 'react-dom/client'
import { RouterProvider } from '@tanstack/react-router'
import { router } from './router'
import { unsupportedBrowser } from './lib/platform'

const root = createRoot(document.getElementById('root')!)

// §20.4 `safari`: said on the first paint, so an iPhone is told why rather
// than watching a page sit there and do nothing.
if (unsupportedBrowser()) {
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
  root.render(<RouterProvider router={router} />)
}
