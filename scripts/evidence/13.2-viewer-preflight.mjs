/**
 * §13.2's viewer-side pre-flight: the viewer measures its own download path
 * from the host's probe traffic and shows the same refusal or slow-link panel
 * as the host.
 *
 * Modes:
 *   slow    — the host's data channel queue is emulated at 0.6 Mbit/s (the same
 *             stand-in as 16-preflight-slow.mjs), so the probe crosses at that
 *             pace and both ends judge it slow. The viewer must show the slow
 *             panel without a Start anyway button; when the host chooses Start
 *             anyway, the viewer's panel clears and the movie plays.
 *   refused — both pages are forced onto the relay with a 20 MB allowance (the
 *             same stand-in as 15-preflight.mjs). The viewer must show the
 *             relay refusal panel too, and never receive the file.
 *
 * Usage:
 *   npm run dev            # http://127.0.0.1:5173
 *   npm run room           # the room service
 *   companion/bin/cineden-companion.exe -site http://127.0.0.1:5173 "Test Files/…mp4" > companion.log
 *   CINEDEN_PAIR=<port>.<token> node scripts/evidence/13.2-viewer-preflight.mjs slow
 *   CINEDEN_PAIR=<port>.<token> node scripts/evidence/13.2-viewer-preflight.mjs refused
 */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SITE, pairValue, sleep, window } from './cdp.mjs'

const MODE = process.argv[2] ?? 'slow'
const MBPS = 0.6
const RATE = (MBPS * 1e6) / 8
const CAP = 20_000_000

const SLOW = `(() => {
  const RATE = ${RATE}
  const proto = RTCDataChannel.prototype
  const realBuffered = Object.getOwnPropertyDescriptor(proto, 'bufferedAmount').get
  if (proto.__cinedenSlow) return 'patched'
  proto.__cinedenSlow = true
  const sent = new WeakMap()
  const since = new WeakMap()
  const realSend = proto.send
  proto.send = function (data) {
    const size = data?.byteLength ?? data?.size ?? 0
    sent.set(this, (sent.get(this) ?? 0) + size)
    if (!since.has(this)) since.set(this, performance.now())
    return realSend.call(this, data)
  }
  Object.defineProperty(proto, 'bufferedAmount', {
    configurable: true,
    get() {
      if (window.__cinedenPreflight) return realBuffered.call(this)
      const total = sent.get(this)
      if (total === undefined) return realBuffered.call(this)
      const seconds = (performance.now() - since.get(this)) / 1000
      return Math.max(0, total - RATE * seconds)
    },
  })
  return 'slow'
})()`
const FORCE = `window.__cinedenForceRelay = true; window.__cinedenRelayCap = ${CAP}; 'forced'`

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

const hostPreflight = (win) => win.evaluate('window.__cinedenPreflight ?? null')
const viewerPreflight = (win) => win.evaluate('window.__cinedenViewerPreflight ?? null')
const stateText = (win) => win.evaluate('document.body.innerText.replace(/\\s+/g, " ")')
const hasButton = (win, text) =>
  win.evaluate(`[...document.querySelectorAll('button')].some((b) => b.textContent.trim().startsWith(${JSON.stringify(text)}))`)
const videoState = (win) =>
  win.evaluate('(() => { const v = document.querySelector("video"); return v ? { paused: v.paused, at: v.currentTime, src: v.getAttribute("src") } : null })()')

async function main() {
  const pair = await pairValue()
  const profileRoot = await mkdtemp(join(tmpdir(), 'cineden-viewer-preflight-'))
  const windows = []

  try {
    const initHost = MODE === 'slow' ? SLOW : FORCE
    const initViewer = MODE === 'slow' ? null : FORCE
    const host = await window('host', 9245, `${SITE}/new#pair=${pair}`, 0, profileRoot, [], initHost)
    windows.push(host)
    await host.until('!!document.querySelector(\'input[placeholder="Your name"]\')', 20_000)
    if (MODE === 'slow') check('the harness puts the host on the slow path', (await host.evaluate(SLOW)) === 'slow')
    if (MODE === 'refused') check('the harness forces the relay on the host', (await host.evaluate(FORCE)) === 'forced')
    await host.setField('input[placeholder="Your name"]', 'Alex')
    await host.click('Continue')
    check('the companion app is reached from the host page', (await host.until('document.body.innerText.includes("Connected · serving")', 25_000)) === true)
    await host.click('Create room')
    const code = await host.until('location.pathname.startsWith("/room/") && location.pathname.split("/").pop()', 10_000)
    check('the room is created', typeof code === 'string' && code.length >= 4, `code=${code}`)

    const viewer = await window('viewer', 9246, `${SITE}/join/${code}`, 980, profileRoot, [], initViewer)
    windows.push(viewer)
    await viewer.until('!!document.querySelector(\'input[placeholder="Your name"]\')', 20_000)
    if (MODE === 'refused') check('the harness forces the relay on the viewer', (await viewer.evaluate(FORCE)) === 'forced')
    await viewer.setField('input[placeholder="Your name"]', 'Sam')
    await viewer.click('Continue')
    check('the viewer is let into the room', (await viewer.until('location.pathname.includes("/room/")', 25_000)) === true)
    await host.until('/Sam\\s*\\n\\s*settled in/.test(document.body.innerText)', 15_000)

    check('the host can start the movie', (await host.click('Start movie')) === 'clicked')

    const hostSeen = await host.until('window.__cinedenPreflight ?? null', 120_000)
    const hostResult = await hostPreflight(host)
    check('the host pre-flight reaches a verdict', Boolean(hostSeen), JSON.stringify(hostResult))

    const viewerSeen = await viewer.until('window.__cinedenViewerPreflight ?? null', 120_000)
    const viewerResult = await viewerPreflight(viewer)
    check('the viewer pre-flight reaches a verdict', Boolean(viewerSeen), JSON.stringify(viewerResult))

    if (MODE === 'slow') {
      check('the host judges the link slow', hostResult?.verdict === 'slow', `verdict=${hostResult?.verdict}`)
      check('the viewer judges its own download slow', viewerResult?.verdict === 'slow', `verdict=${viewerResult?.verdict}`)
      check(
        'the viewer measured the probe traffic itself',
        typeof viewerResult?.mbps === 'number' && viewerResult.mbps > 0.1 && viewerResult.mbps < 1.5,
        `${viewerResult?.mbps?.toFixed(3)} Mbps against the ${MBPS} Mbps emulated link`,
      )
      check(
        'the viewer judged one stream at the movie bitrate',
        viewerResult?.viewers === 1 && Math.abs((viewerResult?.bitrate ?? 0) - (hostResult?.bitrate ?? -1)) < 0.01,
        `bitrate=${viewerResult?.bitrate} need=${viewerResult?.need}`,
      )

      const viewerPanel = await viewer.until('/Playback will keep stopping/.test(document.body.innerText)', 15_000)
      check('the viewer shows the slow-link panel', viewerPanel === true)
      const viewerText = await stateText(viewer)
      const giving = Number(viewerResult?.mbps ?? 0).toFixed(1)
      check('the viewer panel names the rate it measured', viewerText.includes(`The connection is giving ${giving}`), `giving ${giving}`)
      check('the viewer panel shows its split numbers', /movie 2\.2 Mbps · voice 0\.06 · connection \d/.test(viewerText), viewerText.slice(0, 240))
      check('the viewer is not offered Start anyway', (await hasButton(viewer, 'Start anyway')) === false)
      check('the viewer has Back to start', (await hasButton(viewer, 'Back to start')) === true)
      // The host releases the bytes for a slow verdict (it may still choose
      // Start anyway), so the viewer may already hold the source at 0:00.
      const before = await videoState(viewer)
      check(
        'the viewer is not playing behind the panel',
        before?.paused === true && (before?.at ?? 0) < 0.2,
        JSON.stringify(before),
      )

      check('the host chooses to start anyway', (await host.click('Start anyway')) === 'clicked')
      check(
        'the viewer panel clears when the host starts anyway',
        (await viewer.until('!document.body.innerText.includes("Playback will keep stopping")', 20_000)) === true,
      )
      check(
        'the movie plays for the viewer',
        (await viewer.until('(() => { const v = document.querySelector("video"); return !!v && !!v.getAttribute("src") && !v.paused && v.currentTime > 0.2 })()', 30_000)) === true,
        JSON.stringify(await videoState(viewer)),
      )
    } else {
      check('the host pre-flight refuses the relayed file', hostResult?.verdict === 'relay-short', `verdict=${hostResult?.verdict}`)
      check('the viewer pre-flight refuses the relayed file', viewerResult?.verdict === 'relay-short', `verdict=${viewerResult?.verdict}`)
      check('the host shows the refusal', (await host.until('/Playback stops at that limit/.test(document.body.innerText)', 15_000)) === true)
      check('the viewer shows the refusal panel', (await viewer.until('/Playback stops at that limit/.test(document.body.innerText)', 20_000)) === true)
      const viewerText = await stateText(viewer)
      check('the viewer refusal names the relay limit', /The relay has about \d+ minute/.test(viewerText) && viewerText.includes("won't start"), viewerText.slice(0, 240))
      check('the viewer is not offered Start anyway', (await hasButton(viewer, 'Start anyway')) === false)
      check('the viewer has Back to start', (await hasButton(viewer, 'Back to start')) === true)

      const before = await videoState(viewer)
      check('the viewer never receives the file', !before?.src, JSON.stringify(before))
      await sleep(5000)
      const later = await videoState(viewer)
      check('five seconds later the viewer still has no file', !later?.src && later?.paused === true, JSON.stringify(later))
      check('the viewer refusal panel is still there', (await viewer.evaluate('/Playback stops at that limit/.test(document.body.innerText)')) === true)
    }

    console.log(`\nhost:   ${JSON.stringify(await hostPreflight(host))}`)
    console.log(`viewer: ${JSON.stringify(await viewerPreflight(viewer))}`)
    console.log(`\n${checks - failures}/${checks} checks passed`)
  } finally {
    for (const win of windows) await win.close().catch(() => undefined)
    await sleep(500)
    await rm(profileRoot, { recursive: true, force: true }).catch(() => undefined)
  }

  process.exit(failures === 0 ? 0 : 1)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
