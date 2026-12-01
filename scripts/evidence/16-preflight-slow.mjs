/**
 * §13.5's `slow` verdict: a link that cannot carry the film says so, offers the
 * host **Start anyway**, and starts the movie only when the host chooses it.
 *
 * §28.25 and §28.24 left this path unexercised for two reasons. Nothing made a
 * link slow, and a slow link measured **0 Mbps**, which the panel printed as
 * "0.0" and `judge` read as `unknown` — the movie started, which is precisely
 * the outcome §13 exists to prevent (§28.28).
 *
 * What this run is evidence for is the verdict, the panel and the click. It is
 * not evidence for the probe: the emulated queue drains at the same rate
 * whatever depth the sender chooses, so the harness measured 0.5993 Mbps on the
 * committed probe and 0.5991 on the simpler one §28.28's review restored.
 *
 * No real slow link is available on this machine, so the harness emulates one
 * the way a congested transport behaves: `RTCDataChannel`'s queue is reported as
 * drained at a fixed 0.6 Mbit/s, so the host's probe sees the same
 * `bufferedAmount` a slow link would show it. The emulation stops the moment the
 * app records its verdict, so the movie itself is sent the real way afterwards.
 * This is the same kind of stand-in as `__cinedenForceRelay` (§22.4), and what
 * it proves is the app's arithmetic and its panels, not a measurement of any
 * particular network.
 *
 * Usage:
 *   npm run dev            # http://127.0.0.1:5173
 *   npm run room           # the room service
 *   companion/bin/cineden-companion.exe -site http://127.0.0.1:5173 "Test Files/…mp4"
 *   CINEDEN_PAIR=<port>.<token> node scripts/evidence/16-preflight-slow.mjs
 */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SITE, pairValue, sleep, window } from './cdp.mjs'
import { fmtMbps, judge } from '../../apps/web/src/engine/preflight.ts'

/** 0.6 Mbit/s: a third of this film's 2.22 Mbit/s, so the verdict cannot be `tight`. */
const MBPS = 0.6
const RATE = (MBPS * 1e6) / 8

/**
 * The emulated queue: bytes sent so far minus what 0.6 Mbit/s would have carried
 * by now. Every channel shares one rate, which is what a slow link does.
 */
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
      // Past the pre-flight the emulation is over: the movie crosses the real
      // path, or this run would be measuring its own stand-in.
      if (window.__cinedenPreflight) return realBuffered.call(this)
      const total = sent.get(this)
      if (total === undefined) return realBuffered.call(this)
      const seconds = (performance.now() - since.get(this)) / 1000
      return Math.max(0, total - RATE * seconds)
    },
  })
  return 'slow'
})()`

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

const preflight = (win) => win.evaluate('window.__cinedenPreflight ?? null')
const relay = (win) => win.evaluate('window.__cinedenRelay ?? null')
const video = (win) =>
  win.evaluate('(() => { const v = document.querySelector("video"); return v ? { paused: v.paused, at: v.currentTime, src: v.getAttribute("src") } : null })()')
const state = (win) =>
  win.evaluate('(() => { const v = document.querySelector("video"); return v ? { paused: v.paused, at: v.currentTime, readyState: v.readyState, networkState: v.networkState, muted: v.muted, error: v.error ? { code: v.error.code, message: v.error.message } : null } : null })()')

async function main() {
  const pair = await pairValue()
  const profileRoot = await mkdtemp(join(tmpdir(), 'cineden-slow-'))
  const windows = []

  try {
    // The two decisions §28.28 changed, asserted against the shipped module and
    // not against the panel that happens to be on screen.
    check(
      'a measured zero with a viewer is slow, not unknown',
      judge({ mbps: 0, bitrate: 2.22, viewers: 1, relay: { mode: 'direct', bytes: 0, limit: 0 } }).verdict === 'slow',
    )
    check(
      'a probe with no channel is still unknown',
      judge({ mbps: 0, bitrate: 2.22, viewers: 0, relay: { mode: 'direct', bytes: 0, limit: 0 } }).verdict === 'unknown',
    )
    check('0.048 Mbps is not printed as 0.0', fmtMbps(0.048) === '0.05', fmtMbps(0.048))

    const host = await window('host', 9226, `${SITE}/new#pair=${pair}`, 0, profileRoot, [], SLOW)
    windows.push(host)
    await host.until('!!document.querySelector(\'input[placeholder="Your name"]\')', 20_000)
    check('the harness puts the host on the slow path', (await host.evaluate(SLOW)) === 'slow')
    await host.setField('input[placeholder="Your name"]', 'Alex')
    await host.click('Continue')
    check('the companion app is reached from the host page', (await host.until('document.body.innerText.includes("Connected · serving")', 25_000)) === true)
    await host.click('Create room')
    const code = await host.until('location.pathname.startsWith("/room/") && location.pathname.split("/").pop()', 10_000)
    check('the room is created', typeof code === 'string' && code.length >= 4, `code=${code}`)

    const viewer = await window('viewer', 9227, `${SITE}/join/${code}`, 980, profileRoot)
    windows.push(viewer)
    await viewer.until('!!document.querySelector(\'input[placeholder="Your name"]\')', 20_000)
    await viewer.setField('input[placeholder="Your name"]', 'Sam')
    await viewer.click('Continue')
    check('the viewer is let into the room', (await viewer.until('location.pathname.includes("/room/")', 25_000)) === true)
    await host.until('/Sam\\s*\\n\\s*settled in/.test(document.body.innerText)', 15_000)

    check('the host can start the movie', (await host.click('Start movie')) === 'clicked')

    const judged = await host.until('window.__cinedenPreflight ?? null', 120_000)
    const result = await preflight(host)
    check('the pre-flight reaches a verdict', Boolean(judged), JSON.stringify(result))
    check('the link is judged by its rate, not a relay allowance', (await relay(host))?.mode === 'direct', JSON.stringify(await relay(host)))
    check('§13.5 calls it slow', result?.verdict === 'slow', `verdict=${result?.verdict}`)
    check(
      'the probe measured a real low number',
      typeof result?.mbps === 'number' && result.mbps > 0.1 && result.mbps < 1.5,
      `${result?.mbps?.toFixed(3)} Mbps measured against the ${MBPS} Mbps emulated link`,
    )
    check(
      'the film needs more than the link gives',
      typeof result?.headroom === 'number' && result.headroom < 0,
      `${fmtMbps(result?.headroom ?? 0)} Mbps headroom for ${fmtMbps(result?.need ?? 0)} Mbps`,
    )

    check('the verdict is on screen', (await host.until('/Playback will keep stopping/.test(document.body.innerText)', 15_000)) === true)
    check(
      'the sentence names the rate it measured',
      (await host.evaluate(`/The connection is giving ${Number(result?.mbps ?? 0).toFixed(1)}/.test(document.body.innerText)`)) === true,
      `giving ${Number(result?.mbps ?? 0).toFixed(1)}`,
    )
    check(
      'Start anyway is offered',
      (await host.evaluate('[...document.querySelectorAll("button")].some((b) => b.textContent.trim().startsWith("Start anyway"))')) === true,
    )

    // Nothing starts behind the panel: the host's element may settle a second in
    // while reading its duration, so the assertion is a clock that does not move.
    const before = await video(host)
    check('the host has not started playing', before?.paused === true, JSON.stringify(before))
    await sleep(5000)
    const still = await video(host)
    check(
      'five seconds later it still has not played',
      still?.paused === true && Math.abs((still?.at ?? 0) - (before?.at ?? 0)) < 0.1,
      `${JSON.stringify(before)} → ${JSON.stringify(still)}`,
    )
    check('the panel is still waiting for the host', (await host.evaluate('/Playback will keep stopping/.test(document.body.innerText)')) === true)
    check('no refusal is claimed for a slow link', (await host.evaluate('/Playback stops at that limit/.test(document.body.innerText)')) === false)

    check('the host chooses to start anyway', (await host.click('Start anyway')) === 'clicked')
    check(
      'the movie plays for the host',
      (await host.until('(() => { const v = document.querySelector("video"); return !!v && !v.paused && v.currentTime > 1 })()', 20_000)) === true,
      `${JSON.stringify(await state(host))} | ${(await host.text() ?? '').replace(/\s+/g, ' ').slice(0, 300)}`,
    )
    check('the panel is gone', (await host.evaluate('/Playback will keep stopping/.test(document.body.innerText)')) === false)
    check(
      'the viewer has the file and follows',
      (await viewer.until('(() => { const v = document.querySelector("video"); return !!v && !!v.getAttribute("src") && !v.paused })()', 30_000)) === true,
      `${JSON.stringify(await state(viewer))} | ${JSON.stringify(await video(host))}`,
    )

    console.log(`\npreflight: ${JSON.stringify(await preflight(host))}`)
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
