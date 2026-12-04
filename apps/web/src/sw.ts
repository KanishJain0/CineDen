/**
 * PLAN §10.5 — the viewer's <video> requests /media/<id>; this worker answers it
 * with a 206 built from chunks the page fetched over the WebRTC data channel.
 *
 * Self-contained on purpose: it must build to one file with no imports, or the
 * browser would need to fetch extra chunks before the worker can start.
 *
 * No flow control here: the page only ever answers one MEDIA_WINDOW (8 MiB) per
 * request, so the stream's queue is bounded by the window, not by the file.
 */

type SwClient = {
  postMessage(message: unknown, transfer: Transferable[]): void
}

type SwScope = {
  addEventListener(type: string, handler: (event: any) => void): void
  skipWaiting(): void
  clients: {
    get(id: string): Promise<SwClient | null>
    matchAll(options?: { type?: string }): Promise<SwClient[]>
    claim(): Promise<void>
  }
}

type OpenMeta = { t: 'start'; start: number; end: number; size: number; mime?: string } | { t: 'start-error'; message: string }

const sw = self as unknown as SwScope
/**
 * §28.45: a backgrounded tab's tasks and timers are throttled, and a phone can
 * sleep for a minute. These waits are the element's, not a verdict on the file,
 * so they are long enough that a pause does not turn a range into an error.
 */
const OPEN_TIMEOUT_MS = 30_000
const STALL_TIMEOUT_MS = 60_000

sw.addEventListener('install', () => sw.skipWaiting())
sw.addEventListener('activate', (event) => {
  if (event.waitUntil) event.waitUntil(sw.clients.claim())
})

sw.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url)
  if (url.origin !== location.origin) return
  if (!url.pathname.startsWith('/media/')) return
  event.respondWith(serve(event))
})

async function serve(event: any): Promise<Response> {
  const client = event.clientId ? await sw.clients.get(event.clientId) : (await sw.clients.matchAll({ type: 'window' }))[0]
  if (!client) return new Response('no page is controlling this worker', { status: 503 })

  const channel = new MessageChannel()
  const meta = await new Promise<OpenMeta>((resolve) => {
    const timer = setTimeout(
      () => resolve({ t: 'start-error', message: `the page did not answer in ${OPEN_TIMEOUT_MS / 1000}s` }),
      OPEN_TIMEOUT_MS,
    )
    channel.port1.onmessage = (message) => {
      const data = message.data as OpenMeta
      if (data && data.t === 'start') {
        clearTimeout(timer)
        resolve(data)
      } else if (data && data.t === 'start-error') {
        clearTimeout(timer)
        resolve(data)
      }
    }
    client.postMessage({ type: 'sw:open', range: event.request.headers.get('range') }, [channel.port2])
  })

  if (meta.t !== 'start') {
    return new Response(meta.message, { status: 503, headers: { 'Cache-Control': 'no-store' } })
  }

  const { start, end, size } = meta
  let controller: ReadableStreamDefaultController<Uint8Array> | null = null
  let stall: ReturnType<typeof setTimeout> | null = null

  const clearStall = () => {
    if (stall !== null) clearTimeout(stall)
    stall = null
  }

  const body = new ReadableStream<Uint8Array>({
    start(streamController) {
      controller = streamController
    },
    cancel() {
      clearStall()
      channel.port1.postMessage({ t: 'cancel' })
    },
  })

  const armStall = () => {
    clearStall()
    stall = setTimeout(() => {
      controller?.error(new Error(`range stalled for ${STALL_TIMEOUT_MS / 1000}s`))
    }, STALL_TIMEOUT_MS)
  }
  armStall()

  channel.port1.onmessage = (message) => {
    const data = message.data as { t: string; data?: ArrayBuffer; message?: string }
    if (data.t === 'chunk' && data.data) {
      armStall()
      controller?.enqueue(new Uint8Array(data.data))
    } else if (data.t === 'end') {
      clearStall()
      controller?.close()
    } else if (data.t === 'error') {
      clearStall()
      controller?.error(new Error(data.message ?? 'range failed'))
    }
  }

  return new Response(body, {
    status: 206,
    headers: {
      'Content-Type': meta.mime || 'application/octet-stream',
      'Content-Length': String(end - start + 1),
      'Content-Range': `bytes ${start}-${end}/${size}`,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store',
    },
  })
}
