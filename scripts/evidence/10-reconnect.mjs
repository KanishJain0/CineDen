/**
 * A dropped room socket, and the room coming back (PLAN §28.19).
 *
 * A host and a viewer are in a lobby over the room socket. The script then stops
 * the room service under them, and checks three things a person would care
 * about: the pages say the service is unreachable rather than that the room
 * ended, the sockets keep retrying, and when the service returns both pages are
 * back in the same room — same tab, same chat state — with a movie and chat
 * working again over the new socket.
 *
 * It owns the room service, so nothing else may be listening on 8787:
 *   npm run dev
 *   companion/bin/cineden-companion.exe -site http://127.0.0.1:5173 "Test Files/…mp4"
 *   CINEDEN_PAIR=<port>.<token> node scripts/evidence/10-reconnect.mjs
 *
 * `CINEDEN_PAIR` is the `pair=` value the companion prints, or let
 * `CINEDEN_COMPANION_LOG` point at the log that printed it.
 */

import { execFileSync, spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SITE, pairValue, sleep, window } from './cdp.mjs'

const PORT = 8787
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

async function listening() {
  try {
    await fetch(`http://127.0.0.1:${PORT}/`, { signal: AbortSignal.timeout(1500) })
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

async function startService() {
  service = spawn(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'room'], {
    cwd: ROOT,
    shell: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  service.stdout.on('data', () => undefined)
  service.stderr.on('data', () => undefined)
  const up = await waitFor(listening, 60_000, 400)
  if (up === null) throw new Error('the room service never answered on 8787')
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
  const down = await waitFor(async () => !(await listening()), 20_000, 200)
  if (down === null) throw new Error('the room service did not stop')
}

async function main() {
  const pair = await pairValue()
  if (await listening()) {
    throw new Error('something already answers on 8787: stop `npm run room` first, this script runs its own')
  }

  const profileRoot = await mkdtemp(join(tmpdir(), 'cineden-reconnect-'))
  const windows = []
  const startedAt = await startService()
  console.log(`service  started in ${seconds(startedAt)}\n`)

  try {
    const host = await window('host', 9222, `${SITE}/new#pair=${pair}`, 0, profileRoot)
    windows.push(host)

    await host.until('!!document.querySelector(\'input[placeholder="Your name"]\')', 20_000)
    await host.setField('input[placeholder="Your name"]', 'Alex')
    await host.click('Continue')
    await host.until('document.body.innerText.includes("Connected · serving")', 25_000)
    await host.click('Create room')
    const code = await host.until('location.pathname.startsWith("/room/") && location.pathname.split("/").pop()', 10_000)
    check('the host has a room', typeof code === 'string' && code.length >= 4, `code=${code}`)

    const viewer = await window('viewer', 9223, `${SITE}/join/${code}`, 980, profileRoot)
    windows.push(viewer)
    await viewer.until('!!document.querySelector(\'input[placeholder="Your name"]\')', 20_000)
    await viewer.setField('input[placeholder="Your name"]', 'Sam')
    await viewer.click('Continue')
    const joined = await viewer.until(
      'location.pathname.startsWith("/room/") && location.pathname.endsWith(' + JSON.stringify(code) + ')',
      25_000,
    )
    check('the viewer is seated over the socket', joined === true)
    const hostSawSeat = await host.until('/Sam\\s*\\n\\s*settled in/.test(document.body.innerText)', 15_000)
    check('the host lobby seats the viewer', hostSawSeat === true)

    // A marker that only survives in the same document: if it is still there
    // afterwards, nothing reloaded.
    await host.evaluate('window.__cinedenMarker = performance.timeOrigin')
    await viewer.evaluate('window.__cinedenMarker = performance.timeOrigin')

    const stoppedAt = Date.now()
    await stopService()
    console.log(`\nservice  stopped after ${seconds(Date.now() - stoppedAt)}\n`)

    const viewerSaw = await viewer.until('document.body.innerText.includes("Can\'t reach the room service")', 25_000)
    const viewerWait = Date.now() - stoppedAt
    check('the viewer was told the service is unreachable', viewerSaw === true, `after ${seconds(viewerWait)}`)
    const hostSaw = await host.until('document.body.innerText.includes("Can\'t reach the room service")', 25_000)
    check('the host was told the same thing', hostSaw === true, `after ${seconds(Date.now() - stoppedAt)}`)
    check(
      'neither page called the room ended',
      !(await viewer.text()).includes('That room has ended') && !(await host.text()).includes('That room has ended'),
    )

    const viewerKept = await viewer.evaluate('window.__cinedenMarker ?? null')
    const hostKept = await host.evaluate('window.__cinedenMarker ?? null')
    check('neither window reloaded through the outage', viewerKept !== null && hostKept !== null, `${viewerKept}/${hostKept}`)

    const restartedAt = Date.now()
    await startService()
    console.log(`\nservice  back after ${seconds(Date.now() - restartedAt)}\n`)

    // Same tab, same code: the socket reopens on its own retry, the seat comes
    // back, and the lobby replaces the outage screen without a navigation.
    const back = await viewer.until(
      '(() => { const t = document.body.innerText; return t.includes("Alex") && !t.includes("reach the room service") && !!document.querySelector("button") })()',
      30_000,
    )
    check('the viewer rejoined the same room by itself', back === true, `after ${seconds(Date.now() - restartedAt)}`)
    const seated = await host.until('document.body.innerText.includes("Sam") && !document.body.innerText.includes("reach the room service")', 30_000)
    check('the host sees the viewer back on the sofa', seated === true, `after ${seconds(Date.now() - restartedAt)}`)

    const viewerStill = await viewer.evaluate('window.__cinedenMarker ?? null')
    const hostStill = await host.evaluate('window.__cinedenMarker ?? null')
    check('the room and chat state survived in the same documents', viewerStill === viewerKept && hostStill === hostKept)

    // The socket carries start and signalling, so the movie is the real proof
    // that the transport, not just the lobby, came back.
    const start = await host.click('Start movie')
    check('the host can start the movie on the recovered socket', start === 'clicked', start)
    const viewerPlaying = await viewer.until(
      '(() => { const v = document.querySelector("video"); return v && !v.paused && v.readyState >= 2 && v.currentTime > 0 })()',
      60_000,
    )
    const hostPlaying = await host.evaluate('(() => { const v = document.querySelector("video"); return v && { t: v.currentTime, paused: v.paused, rs: v.readyState } })()')
    const viewerState = await viewer.evaluate('(() => { const v = document.querySelector("video"); return { video: !!v, t: v?.currentTime ?? null, paused: v?.paused ?? null, rs: v?.readyState ?? null, text: document.body.innerText.slice(0, 400) } })()')
    console.log(`\nviewer  ${JSON.stringify(viewerState)}`)
    console.log(`host    ${JSON.stringify(hostPlaying)}\n`)
    check('the viewer plays the movie after the reconnect', viewerPlaying === true)

    // Mid-movie the lobby's outage screen is gone, so the player itself has to
    // say what happened — quietly, and only while it is true.
    const marked = await viewer.evaluate('window.__cinedenMarker')
    await stopService()
    const movieLostAt = Date.now()
    const playerSaid = await viewer.until('document.body.innerText.includes("Room service unreachable")', 25_000)
    check('the player says the room service is unreachable', playerSaid === true, `after ${seconds(Date.now() - movieLostAt)}`)
    const hostPlayerSaid = await host.until('document.body.innerText.includes("Room service unreachable")', 25_000)
    check('the host\'s player says it too', hostPlayerSaid === true)
    const keptPlaying = await viewer.evaluate('(() => { const v = document.querySelector("video"); return !!v && !v.paused && v.readyState >= 2 })()')
    check('the movie keeps playing through the socket outage', keptPlaying === true)
    check(
      'the player did not call the room ended',
      !(await viewer.text()).includes('That room has ended'),
      (await viewer.text()).split('\n').find((row) => row.includes('unreachable')) ?? '',
    )
    check('playback survived the outage in the same document', (await viewer.evaluate('window.__cinedenMarker ?? null')) === marked)

    const movieBackAt = Date.now()
    await startService()
    const indicatorGone = await viewer.until('!document.body.innerText.includes("Room service unreachable")', 30_000)
    check('the indicator disappears on reconnect', indicatorGone === true, `after ${seconds(Date.now() - movieBackAt)}`)
    const hostIndicatorGone = await host.until('!document.body.innerText.includes("Room service unreachable")', 30_000)
    check('and on the host\'s player too', hostIndicatorGone === true)
    const stillPlaying = await viewer.evaluate('(() => { const v = document.querySelector("video"); return !!v && !v.paused && v.currentTime > 0 })()')
    check('the movie is still playing after the reconnect', stillPlaying === true)

    // A line typed in the very instant the socket reopens can be relayed to a
    // room that has not seated the other tab yet; a person cannot type that
    // fast, so give the seat one heartbeat's worth of a moment.
    await sleep(1200)
    const after = `after the drop (${Date.now().toString(36)})`
    const typed = await viewer.setField('textarea[placeholder="Add your commentary…"]', after)
    const sent = await viewer.clickSelector('button[aria-label="Send message"]')
    const heard = await host.until('document.body.innerText.includes(' + JSON.stringify(after) + ')', 10_000)
    check('the viewer can still chat to the host', typed === 'set' && sent === 'clicked' && heard === true, `${typed}/${sent}/${heard}`)

    const reply = `back again (${Date.now().toString(36)})`
    await host.setField('textarea[placeholder="Add your commentary…"]', reply)
    await host.clickSelector('button[aria-label="Send message"]')
    const replyHeard = await viewer.until('document.body.innerText.includes(' + JSON.stringify(reply) + ')', 10_000)
    check('the host can still chat to the viewer', replyHeard === true)

    // One tab offline, through the DevTools protocol. Chrome's offline
    // emulation is applied per request, and a WebSocket that is already open is
    // not a request: it stays open and the room keeps working (measured, below).
    // So the tab is taken offline for real, and the socket is then lost the way
    // it can be lost here — the service goes away underneath it.
    await viewer.send('Network.enable')
    const offlineMarker = await viewer.evaluate('window.__cinedenMarker')
    await viewer.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 })
    const tabBlocked = await viewer.evaluate('fetch("http://127.0.0.1:8787/").then((r) => "status " + r.status).catch(() => "blocked")')
    check('the tab really is offline — its own requests fail', tabBlocked === 'blocked', tabBlocked)

    await stopService()
    const offlineAt = Date.now()
    const tabSaid = await viewer.until('document.body.innerText.includes("Room service unreachable")', 25_000)
    check('the offline tab says the room service is unreachable', tabSaid === true, `after ${seconds(Date.now() - offlineAt)}`)

    await viewer.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 })
    const onlineAt = Date.now()
    const stillDown = await viewer.evaluate('document.body.innerText.includes("Room service unreachable")')
    check('back online is not enough while the service is still down', stillDown === true, `after ${seconds(Date.now() - onlineAt)}`)

    await startService()
    const tabQuiet = await viewer.until('!document.body.innerText.includes("Room service unreachable")', 30_000)
    check('the tab\'s indicator goes once it is online and the service is back', tabQuiet === true, `after ${seconds(Date.now() - onlineAt)}`)
    check('the tab kept its document through offline', (await viewer.evaluate('window.__cinedenMarker ?? null')) === offlineMarker)

    const backChat = `after offline (${Date.now().toString(36)})`
    const backTyped = await viewer.setField('textarea[placeholder="Add your commentary…"]', backChat)
    const backSent = await viewer.clickSelector('button[aria-label="Send message"]')
    const backHeard = await host.until('document.body.innerText.includes(' + JSON.stringify(backChat) + ')', 10_000)
    check('the tab that was offline is back in the room chat', backTyped === 'set' && backSent === 'clicked' && backHeard === true, `${backTyped}/${backSent}/${backHeard}`)

    const viewerTrace = (await viewer.evaluate('window.__cinedenTrace ?? []')) || []
    const hostTrace = (await host.evaluate('window.__cinedenTrace ?? []')) || []
    console.log('\nviewer trace')
    for (const line of viewerTrace.slice(-30)) console.log(`  ${line}`)
    console.log('host trace')
    for (const line of hostTrace.slice(-30)) console.log(`  ${line}`)

    console.log(`\n${checks - failures}/${checks} checks passed`)
  } finally {
    for (const win of windows) await win.close().catch(() => undefined)
    await sleep(500)
    await stopService().catch(() => undefined)
    await rm(profileRoot, { recursive: true, force: true }).catch(() => undefined)
  }

  process.exit(failures === 0 ? 0 : 1)
}

main().catch(async (error) => {
  console.error(error)
  await stopService().catch(() => undefined)
  process.exit(1)
})
