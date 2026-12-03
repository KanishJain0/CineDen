import { fileURLToPath, URL } from 'node:url'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

/**
 * In the build, `src/sw.ts` is emitted as `/sw.js` (see rollupOptions below), so
 * its scope can cover `/media/<id>` (PLAN §10.5). `vite dev` has no such file:
 * a worker served from `/src/sw.ts` may only claim scope `/src/`, which would
 * never intercept a media URL. This middleware serves the same module at `/sw.js`
 * with `Service-Worker-Allowed: /`, so dev and build register the identical URL.
 */
function serviceWorkerAtRoot(): Plugin {
  return {
    name: 'cineden-sw-at-root',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/sw.js', (request, response, next) => {
        void (async () => {
          try {
            const result = await server.transformRequest('/src/sw.ts')
            if (!result) throw new Error('sw.ts did not transform')
            response.setHeader('Content-Type', 'text/javascript')
            response.setHeader('Service-Worker-Allowed', '/')
            response.setHeader('Cache-Control', 'no-store')
            response.end(result.code)
          } catch (error) {
            next(error as Error)
          }
        })()
      })
    },
  }
}

/**
 * A build with no `VITE_ROOM_ORIGIN` used to finish, and finish silently (§28.34).
 * `roomServiceOrigin()` then falls back to `location.origin`: on the deployed site that is
 * the assets-only site Worker, which answers `/ws` with 404, so the joining device sits in
 * no room and nothing on screen says why — the failure looks like a bad network and costs
 * an evening. Vite inlines this value at build time, so it is a property of the bundle and
 * cannot be corrected afterwards by a deploy.
 *
 * Two checks, because there are two ways to lose it: not set (or not https, which an https
 * page cannot connect to), and set but dropped before it reached a chunk — a refactor that
 * stops reading the variable, or a define that folds the literal away.
 */
function roomOrigin(): Plugin {
  let origin = ''

  const howTo = [
    '  Git Bash : VITE_ROOM_ORIGIN=https://cineden-room.cineden.workers.dev npm run build',
    '  cmd.exe  : set "VITE_ROOM_ORIGIN=https://cineden-room.cineden.workers.dev" && npm run build',
  ].join('\n')

  return {
    name: 'cineden-room-origin',
    apply: 'build',
    configResolved(config) {
      origin = (config.env.VITE_ROOM_ORIGIN ?? '').trim().replace(/\/+$/, '')

      if (!origin) {
        throw new Error(
          [
            'VITE_ROOM_ORIGIN is not set, and this build would not work off this machine.',
            '',
            'Without it `src/room/bus.ts` falls back to `location.origin`, so a deployed tab',
            'sends `/ws` to whichever Worker serves the page — the assets-only site Worker,',
            'which answers 404 to a socket. The joining phone then sits in no room, and the',
            'page says nothing about why (PLAN §28.34).',
            '',
            'The build has stopped instead. Build with the room service:',
            howTo,
          ].join('\n'),
        )
      }

      let parsed: URL
      try {
        parsed = new URL(origin)
      } catch {
        throw new Error(`VITE_ROOM_ORIGIN is not a URL: ${origin}\n\n  expected ${howTo.trim()}`)
      }

      if (parsed.protocol !== 'https:') {
        throw new Error(
          [
            `VITE_ROOM_ORIGIN must be an https origin, and it is ${origin}.`,
            '',
            'An https page cannot open a socket to an http origin (mixed content), and the',
            'deployment the phone joins is https (PLAN §28.34). This is also why an http LAN',
            'address is not a substitute: `crypto.randomUUID()` is exposed only in a secure',
            'context, so the app throws while loading there.',
          ].join('\n'),
        )
      }
    },
    generateBundle(_options, bundle) {
      const reached = Object.values(bundle).some(
        (file) => file.type === 'chunk' && file.code.includes(origin),
      )
      if (reached) return

      const chunks = Object.values(bundle)
        .filter((file) => file.type === 'chunk')
        .map((file) => file.fileName)
      throw new Error(
        [
          `The build finished, but no emitted chunk contains ${origin}, so the address was`,
          'dropped between the environment and the bundle.',
          '',
          `  chunks: ${chunks.join(', ')}`,
          '',
          'A deployed tab would fall back to `location.origin` and join nothing (PLAN §28.34).',
          'Check that `roomServiceOrigin()` in `src/room/bus.ts` still reads',
          '`import.meta.env.VITE_ROOM_ORIGIN`.',
        ].join('\n'),
      )
    },
  }
}

export default defineConfig({
  plugins: [react(), tailwindcss(), serviceWorkerAtRoot(), roomOrigin()],
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  build: {
    target: 'es2022',
    rollupOptions: {
      input: {
        index: 'index.html',
        spike1: 'spike1.html',
        spike2: 'spike2.html',
        sw: 'src/sw.ts',
      },
      output: {
        entryFileNames: (chunk) => (chunk.name === 'sw' ? 'sw.js' : 'assets/[name]-[hash].js'),
      },
    },
  },
})
