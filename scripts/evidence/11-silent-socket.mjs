/**
 * A room socket that goes silent without closing (PLAN §28.19).
 *
 * `10-reconnect.mjs` kills the room service, which closes every socket: the
 * browser sees a FIN and the transport reacts to it. The case that had no
 * watchdog is the other one — a network that vanishes, or a middlebox that
 * drops the flow, leaves the TCP socket open and silent, with nothing to
 * report. Nothing in the page can tell that from a room where nobody is
 * talking, so the transport asks: `ping` every 4 s while idle, `pong` from the
 * room itself, and `unreachable` when 12 s pass with no frame at all.
 *
 * To produce that silence honestly, the pages are pointed at a TCP proxy in
 * front of the room service. Holding the proxy pauses both directions of the
 * open connections without closing them — the server writes nothing back, no
 * FIN is delivered, and the client's socket stays `OPEN`. Releasing it lets the
 * traffic through again.
 *
 * It owns 8787 (the proxy) and 8788 (the service), so stop `npm run room` first:
 *   npm run dev
 *   companion/bin/cineden-companion.exe -site http://127.0.0.1:5173 "Test Files/…mp4"
 *   CINEDEN_PAIR=<port>.<token> node scripts/evidence/11-silent-socket.mjs
 */

import { execFileSync, spawn } from 'node:child_process'
import net from 'node:net'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SITE, pairValue, sleep, window } from './cdp.mjs'

/** Where the pages look for the room service (fixed by the dev build). */
const PORT = 8787
/** Where the service actually listens: behind the proxy. */
const UPSTREAM = 8788
const ROOT = process.cwd()

let failures = 0
let checks = 0

function check(label, ok, detail = '') {
  checks += 1
  if (ok) {
    console.log(`pass  ${label}${detail ? ` — ${detail}` : ''}`)
    return
  }
  failures += 1
  console.log(`FAIL  ${label}${detail ? ` — ${detail}` : ''}`)
}

const seconds = (value) => `${(value / 1000).toFixed(1)}s`

async function listening(port) {
  try {
    await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(1500) })
    return true
  } catch {
    return false
  }
}

async function waitFor(predicate, timeoutMs, stepMs = 200) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (await predicate()) return Date.now() - started
    await sleep(stepMs)
  }
  return null
}

let service = null
let proxyServer = null

async function startService() {
  const wrangler = join(ROOT, 'node_modules', '.bin', process.platform === 'win32' ? 'wrangler.cmd' : 'wrangler')
  service = spawn(
    wrangler,
    ['dev', '--config', 'wrangler.jsonc', '--ip', '127.0.0.1', '--port', String(UPSTREAM)],
    { cwd: join(ROOT, 'workers', 'room'), shell: process.platform === 'win32', stdio: ['ignore', 'pipe', 'pipe'] },
  )
  service.stdout.on('data', () => undefined)
  service.stderr.on('data', () => undefined)
  const up = await waitFor(() => listening(UPSTREAM), 60_000, 400)
  if (up === null) throw new Error('the room service never answered on 8788')
  return up
}

async function stopService() {
  if (!service) return
  const pid = service.pid
  if (process.platform === 'win32') {
    // wrangler respawns a child killed on its own; the whole tree has to go.
    execFileSync('taskkill', ['/F', '/T', '/PID', String(pid)], { stdio: 'ignore' })
  } else {
    service.kill('SIGTERM')
  }
  service = null
  await waitFor(async () => !(await listening(UPSTREAM)), 20_000, 200)
}

/**
 * The silence itself: a plain TCP relay that can stop forwarding without
 * closing anything. `hold` pauses both directions of every connection that is
 * already open, so the bytes stay buffered in the proxy and the sockets stay
 * established on both ends — the shape of a network that disappeared.
 */
const pairs = new Set()
let holding = false

function startProxy() {
  proxyServer = net.createServer((client) => {
    const upstream = net.connect(UPSTREAM, '127.0.0.1')
    const pair = { client, upstream, beforeHold: false }
    pairs.add(pair)
    const finish = () => {
      pairs.delete(pair)
      client.destroy()
      upstream.destroy()
    }
    client.on('error', finish)
    upstream.on('error', finish)
    client.on('close', finish)
    upstream.on('close', finish)
    client.pipe(upstream)
    upstream.pipe(client)
    if (holding) {
      client.pause()
      upstream.pause()
    }
  })
  return new Promise((resolve) => proxyServer.listen(PORT, '127.0.0.1', () => resolve()))
}

function hold() {
  holding = true
  for (const pair of pairs) {
    pair.beforeHold = true
    pair.client.pause()
    pair.upstream.pause()
  }
}

/**
 * Let the room back in. The sockets that were open when the silence began are
 * abandoned: the page already closed them when the watchdog fired, and the
 * frames queued behind them (that close, a few `hello` heartbeats) are stale
 * enough that delivering them after the new seat exists would only confuse the
 * room. Of the connections opened while held, only the newest is kept — that is
 * the socket the page is still waiting on.
 */
function release() {
  holding = false
  const fresh = [...pairs].filter((pair) => !pair.beforeHold)
  const keep = fresh.at(-1) ?? null
  for (const pair of [...pairs]) {
    if (pair === keep) {
      pair.client.resume()
      pair.upstream.resume()
      continue
    }
    pairs.delete(pair)
    pair.client.destroy()
    pair.upstream.destroy()
  }
}

async function main() {
  const pair = await pairValue()
  if (await listening(PORT)) {
    throw new Error('something already answers on 8787: stop `npm run room` first, this script puts a proxy there')
  }

  const profileRoot = await mkdtemp(join(tmpdir(), 'cineden-silent-'))
  const windows = []
  const startedAt = await startService()
  await startProxy()
  console.log(`service  on ${UPSTREAM} in ${seconds(startedAt)}, proxy on ${PORT}\n`)

  try {
    const host = await window('host', 9222, `${SITE}/new#pair=${pair}`, 0, profileRoot)
    windows.push(host)
    await host.until('!!document.querySelector(\'input[placeholder="Your name"]\')', 20_000)
    await host.setField('input[placeholder="Your name"]', 'Alex')
    await host.click('Continue')
    await host.until('document.body.innerText.includes("Connected · serving")', 25_000)
    await host.click('Create room')
    const code = await host.until('location.pathname.startsWith("/room/") && location.pathname.split("/").pop()', 10_000)
    check('the host has a room through the proxy', typeof code === 'string' && code.length >= 4, `code=${code}`)

    const viewer = await window('viewer', 9223, `${SITE}/join/${code}`, 980, profileRoot)
    windows.push(viewer)
    await viewer.until('!!document.querySelector(\'input[placeholder="Your name"]\')', 20_000)
    await viewer.setField('input[placeholder="Your name"]', 'Sam')
    await viewer.click('Continue')
    const joined = await viewer.until(
      'location.pathname.startsWith("/room/") && location.pathname.endsWith(' + JSON.stringify(code) + ')',
      25_000,
    )
    check('the viewer is seated through the proxy', joined === true)
    check('the host lobby seats the viewer', (await host.until('/Sam\\s*\\n\\s*settled in/.test(document.body.innerText)', 15_000)) === true)

    await host.evaluate('window.__cinedenMarker = performance.timeOrigin')
    await viewer.evaluate('window.__cinedenMarker = performance.timeOrigin')

    await host.click('Start movie')
    const playing = await viewer.until(
      '(() => { const v = document.querySelector("video"); return v && !v.paused && v.readyState >= 2 && v.currentTime > 0 })()',
      60_000,
    )
    check('the viewer is playing the movie', playing === true)
    const before = await viewer.evaluate('(() => { const v = document.querySelector("video"); return v && { t: v.currentTime, paused: v.paused } })()')

    hold()
    const heldAt = Date.now()
    const said = await viewer.until('document.body.innerText.includes("Room service unreachable")', 30_000)
    const saidAfter = Date.now() - heldAt
    check('the silent socket is called unreachable', said === true, `after ${seconds(saidAfter)}`)
    // Nothing was closed — the proxy held the connection open — so this can
    // only be the watchdog's own clock, not a close event.
    check('it took the silence window, not a close', saidAfter >= 10_000, `${seconds(saidAfter)} with no FIN delivered`)
    const hostSaid = await host.until('document.body.innerText.includes("Room service unreachable")', 15_000)
    check('the host says the same thing', hostSaid === true)

    const during = await viewer.evaluate('(() => { const v = document.querySelector("video"); return v && { t: v.currentTime, paused: v.paused, error: v.error ? v.error.code : null } })()')
    check(
      'the movie keeps playing through the silence',
      Boolean(during) && !during.paused && during.error === null && during.t > before.t + 8,
      `${before.t.toFixed(1)} s → ${during?.t?.toFixed(1)} s`,
    )
    check(
      'neither page calls the room ended',
      !(await viewer.text()).includes('That room has ended') && !(await host.text()).includes('That room has ended'),
    )
    check(
      'the silence did not reload either document',
      (await viewer.evaluate('window.__cinedenMarker ?? null')) !== null && (await host.evaluate('window.__cinedenMarker ?? null')) !== null,
    )

    const releasedAt = Date.now()
    release()
    const quiet = await viewer.until('!document.body.innerText.includes("Room service unreachable")', 30_000)
    check('the indicator goes once the socket carries again', quiet === true, `after ${seconds(Date.now() - releasedAt)}`)
    const hostQuiet = await host.until('!document.body.innerText.includes("Room service unreachable")', 30_000)
    check('and on the host’s player too', hostQuiet === true)
    const seated = await host.until('document.body.innerText.includes("Sam")', 30_000)
    check('the viewer is seated again after the silence', seated === true, `after ${seconds(Date.now() - releasedAt)}`)
    const marker = await viewer.evaluate('window.__cinedenMarker ?? null')
    check('the recovered tab is the same document', marker !== null)

    // The recovered socket has to carry room traffic, not just presence.
    await sleep(1500)
    const line = `after the silence (${Date.now().toString(36)})`
    await viewer.setField('textarea[placeholder="Add your commentary…"]', line)
    await viewer.clickSelector('button[aria-label="Send message"]')
    check('the viewer can chat again over the recovered socket', (await host.until('document.body.innerText.includes(' + JSON.stringify(line) + ')', 10_000)) === true)
    const reply = `heard you (${Date.now().toString(36)})`
    await host.setField('textarea[placeholder="Add your commentary…"]', reply)
    await host.clickSelector('button[aria-label="Send message"]')
    check('and the host can answer', (await viewer.until('document.body.innerText.includes(' + JSON.stringify(reply) + ')', 10_000)) === true)

    const stillPlaying = await viewer.evaluate('(() => { const v = document.querySelector("video"); return v && !v.paused && v.error === null && v.currentTime > 0 })()')
    check('the movie never stopped', stillPlaying === true)

    const viewerTrace = (await viewer.evaluate('window.__cinedenTrace ?? []')) || []
    const hostTrace = (await host.evaluate('window.__cinedenTrace ?? []')) || []
    console.log('\nviewer trace')
    for (const entry of viewerTrace.slice(-20)) console.log(`  ${entry}`)
    console.log('host trace')
    for (const entry of hostTrace.slice(-20)) console.log(`  ${entry}`)

    console.log(`\n${checks - failures}/${checks} checks passed`)
  } finally {
    for (const win of windows) await win.close().catch(() => undefined)
    await sleep(500)
    release()
    proxyServer?.close()
    proxyServer = null
    pairs.clear()
    await stopService().catch(() => undefined)
    await rm(profileRoot, { recursive: true, force: true }).catch(() => undefined)
  }

  process.exit(failures === 0 ? 0 : 1)
}

main().catch(async (error) => {
  console.error(error)
  release()
  proxyServer?.close()
  await stopService().catch(() => undefined)
  process.exit(1)
})
