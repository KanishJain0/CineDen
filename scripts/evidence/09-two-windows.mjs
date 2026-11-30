/**
 * Two visible windows, one movie (PLAN §28.19).
 *
 * The 08 script proves the room service over raw sockets; this one proves the
 * product end to end: a host window on `/new` with the companion app behind it,
 * a viewer window on `/join/CODE`, the room socket seating both, WebRTC carrying
 * the movie from the companion to the viewer, and the two playheads staying
 * together while the movie plays.
 *
 * Usage:
 *   npm run dev            # http://127.0.0.1:5173
 *   npm run room           # room service on 127.0.0.1:8787
 *   companion/bin/cineden-companion.exe -site http://127.0.0.1:5173 "Test Files/…mp4"
 *   CINEDEN_PAIR=<port>.<token> node scripts/evidence/09-two-windows.mjs
 *
 * `CINEDEN_PAIR` is the `pair=` value the companion prints; `CINEDEN_COMPANION_LOG`
 * points at the file it printed it in when the variable is not set. Two real
 * windows are part of the measurement, not a convenience (§28.4), so Chrome is
 * launched twice with separate profiles and side-by-side positions.
 */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SITE, pairValue, sleep, window } from './cdp.mjs'

const WATCH_MS = Number(process.env.CINEDEN_WATCH_MS ?? 20_000)
const SAMPLE_MS = 500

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

const seconds = (value) => (Number.isFinite(value) ? value.toFixed(2) : '—')

async function main() {
  const pair = await pairValue()
  const profileRoot = await mkdtemp(join(tmpdir(), 'cineden-windows-'))
  const windows = []

  try {
    const host = await window('host', 9222, `${SITE}/new#pair=${pair}`, 0, profileRoot)
    windows.push(host)

    // §28.19's flow: name, movie from the companion, room code.
    check('the host page asks for a name', (await host.until('!!document.querySelector(\'input[placeholder="Your name"]\')')) === true)
    await host.setField('input[placeholder="Your name"]', 'Alex')
    check('the name is accepted', (await host.click('Continue')) === 'clicked')
    const connected = await host.until('document.body.innerText.includes("Connected · serving")', 25_000)
    check('the companion app is reached from the host page', connected === true)
    check('the movie is named on the page', /avengers-1080p-h264-8min\.mp4/.test(await host.text()))

    check('the room is created', (await host.click('Create room')) === 'clicked')
    const code = await host.until('location.pathname.startsWith("/room/") && location.pathname.split("/").pop()', 10_000)
    check('the host lands in a room of its own', typeof code === 'string' && code.length >= 4, `code=${code}`)
    check('the host lobby names the movie', /avengers-1080p-h264-8min\.mp4/.test(await host.text()))

    const viewer = await window('viewer', 9223, `${SITE}/join/${code}`, 980, profileRoot)
    windows.push(viewer)
    const asked = await viewer.until('!!document.querySelector(\'input[placeholder="Your name"]\')', 20_000)
    const filled = await viewer.setField('input[placeholder="Your name"]', 'Sam')
    const confirmed = await viewer.click('Continue')
    check('the viewer gives a name', asked === true && filled === 'set' && confirmed === 'clicked', `${filled}/${confirmed}`)
    const joined = await viewer.until(
      'location.pathname.startsWith("/room/") && location.pathname.endsWith(' + JSON.stringify(code) + ')',
      25_000,
    )
    check('the viewer is let into the room', joined === true, await viewer.evaluate('location.pathname'))

    // Both lobbies are the same room: the host sees the guest, the guest sees
    // the host, and both seats came from the room service rather than a tab.
    const hostSawSeat = await host.until('/Sam\\s*\\n\\s*settled in/.test(document.body.innerText)', 15_000)
    check('the host lobby seats the viewer', hostSawSeat === true)
    const viewerHost = await viewer.until('document.body.innerText.includes("Alex")', 15_000)
    check('the viewer lobby names the host', viewerHost === true)

    const start = await host.click('Start movie')
    check('the host can start the movie', start === 'clicked', start)

    const hostPlaying = await host.until(
      '(() => { const v = document.querySelector("video"); return v && !v.paused && v.readyState >= 2 && v.currentTime > 0 })()',
      40_000,
    )
    check('the host is playing its own file', hostPlaying === true)

    const viewerPlaying = await viewer.until(
      '(() => { const v = document.querySelector("video"); return v && !v.paused && v.readyState >= 2 && v.currentTime > 0 })()',
      60_000,
    )
    check('the viewer is playing the movie over the socket', viewerPlaying === true)

    // Two windows, both on screen: the measurement is only worth something if
    // neither is hidden (§28.4).
    const shapes = (
      await Promise.all(
        windows.map((win) =>
          win.evaluate('({ state: document.visibilityState, x: screenX, y: screenY, w: outerWidth, h: outerHeight })'),
        ),
      )
    ).filter(Boolean)
    check(
      'both windows are on screen',
      shapes.length === 2 && shapes.every((shape) => shape.state === 'visible' && shape.w > 300),
      shapes.map((shape) => `${shape.state} ${shape.w}×${shape.h} at ${shape.x},${shape.y}`).join(' | '),
    )
    check(
      'the windows do not overlap',
      shapes.length === 2 && Math.abs(shapes[0].x - shapes[1].x) >= 900,
      shapes.map((shape) => `x=${shape.x}`).join(' '),
    )

    // Same-instant-ish samples: read both playheads, and pair them by the wall
    // clock each read was taken at.
    const samples = []
    const deadline = Date.now() + WATCH_MS
    while (Date.now() < deadline) {
      const at = Date.now()
      const [a, b] = await Promise.all([
        host.evaluate('(() => { const v = document.querySelector("video"); return v && { t: v.currentTime, paused: v.paused, rs: v.readyState } })()'),
        viewer.evaluate('(() => { const v = document.querySelector("video"); return v && { t: v.currentTime, paused: v.paused, rs: v.readyState } })()'),
      ])
      if (a && b) samples.push({ at, host: a, viewer: b })
      await sleep(SAMPLE_MS)
    }

    const playing = samples.filter((sample) => !sample.host.paused && !sample.viewer.paused)
    const drifts = playing.map((sample) => (sample.viewer.t - sample.host.t) * 1000)
    const worst = drifts.reduce((max, value) => Math.max(max, Math.abs(value)), 0)
    const median = drifts.length > 0 ? [...drifts].sort((a, b) => a - b)[Math.floor(drifts.length / 2)] : NaN
    const hostSpan = samples.length > 0 ? samples.at(-1).host.t - samples[0].host.t : 0
    const viewerSpan = samples.length > 0 ? samples.at(-1).viewer.t - samples[0].viewer.t : 0

    console.log(
      `\nsamples  ${samples.length} over ${seconds((samples.at(-1)?.at - samples[0]?.at) / 1000)}s wall clock, ${playing.length} with both playing`,
    )
    console.log(`host     ${seconds(samples[0]?.host.t)} → ${seconds(samples.at(-1)?.host.t)} (${seconds(hostSpan)}s of movie)`)
    console.log(`viewer   ${seconds(samples[0]?.viewer.t)} → ${seconds(samples.at(-1)?.viewer.t)} (${seconds(viewerSpan)}s of movie)`)
    console.log(
      `drift    median ${Number.isFinite(median) ? median.toFixed(0) : '—'} ms, worst ${worst.toFixed(0)} ms (viewer behind host when positive)`,
    )

    check('both playheads move', hostSpan > 5 && viewerSpan > 5, `host ${seconds(hostSpan)}s, viewer ${seconds(viewerSpan)}s`)
    check('the two windows stay in sync (A2, ≤1 s)', worst <= 1000, `worst ${worst.toFixed(0)} ms`)
    check(
      'the viewer is not stalled on a blank screen',
      samples.every((sample) => sample.viewer.rs >= 2),
      `readyState ${samples.at(-1)?.viewer.rs}`,
    )

    // §28.19's range retry, forced: one bulk frame on the host fails mid-movie
    // exactly the way §28.13's drain ceiling did, and the viewer has to pick the
    // range up from the byte it stopped at instead of losing its stream. The
    // fault is injected from the test, not left in the engine.
    const faultAt = await viewer.evaluate('(() => { const v = document.querySelector("video"); return v ? v.currentTime : 0 })()')
    const armed = await host.evaluate(`(() => {
      const send = RTCDataChannel.prototype.send
      window.__cinedenFault = { armed: 1, hit: false }
      RTCDataChannel.prototype.send = function (data) {
        if (this.label === 'bulk' && window.__cinedenFault.armed > 0) {
          window.__cinedenFault.armed -= 1
          window.__cinedenFault.hit = true
          throw new Error('forced range failure (evidence)')
        }
        return send.call(this, data)
      }
      return 'armed'
    })()`)
    check('a bulk frame is made to fail mid-playback', armed === 'armed', String(armed))
    const hostFailed = await host.until('(window.__cinedenTrace ?? []).some((line) => line.includes("forced range failure"))', 15_000)
    check('the host abandons the range instead of hanging on it', hostFailed === true)
    const retried = await viewer.until(
      '(window.__cinedenTrace ?? []).find((line) => /range \\d+ retry 1 from \\d+/.test(line)) ?? null',
      15_000,
    )
    const resumedFrom = typeof retried === 'string' ? Number(/from (\d+)/.exec(retried)?.[1] ?? -1) : -1
    check('the viewer retries the same range from where it stopped', resumedFrom > 0, String(retried ?? 'no retry line'))
    const recovered = await viewer.until(
      `(() => { const v = document.querySelector("video"); return v && v.error === null && v.readyState >= 2 && v.currentTime > ${(faultAt + 2).toFixed(2)} })()`,
      25_000,
    )
    check('the movie plays on through the retry', recovered === true, `was at ${faultAt.toFixed(2)} s`)
    const faultState = await host.evaluate('window.__cinedenFault ?? null')
    check('the fault fires exactly once', faultState?.armed === 0 && faultState?.hit === true, JSON.stringify(faultState))
    const faultTrace = await host.evaluate('(window.__cinedenTrace ?? []).filter((line) => line.includes("forced range failure"))')
    console.log(`\nfault    host: ${faultTrace?.join(' | ') ?? ''}`)
    console.log(`fault    viewer: ${retried ?? ''}\n`)

    // §8.1's chat, over the same socket the movie's signalling rides.
    const message = `two windows, one movie (${Date.now().toString(36)})`
    const typed = await viewer.setField('textarea[placeholder="Add your commentary…"]', message)
    // The send control is an icon button: it has an `aria-label` and no text.
    const sent = await viewer.clickSelector('button[aria-label="Send message"]')
    check('the viewer can send a chat line', typed === 'set' && sent === 'clicked', `${typed}/${sent}`)
    const heard = await host.until('document.body.innerText.includes(' + JSON.stringify(message) + ')', 10_000)
    check('the host hears the viewer over the room socket', heard === true)
    check('the chat line carries the seat name', /Sam/.test(await host.text()))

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
