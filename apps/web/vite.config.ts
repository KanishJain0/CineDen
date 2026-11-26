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

export default defineConfig({
  plugins: [react(), tailwindcss(), serviceWorkerAtRoot()],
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
