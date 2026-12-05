/**
 * A far host seek, and what the viewer does with it (PLAN §28.54).
 *
 * The 09 script measures steady sync and a forced range failure; this one
 * measures the case that was reported: the host clicks the bar a long way
 * ahead, so the viewer is asked to move to a point it has no bytes for. On the
 * old build each 500 ms heartbeat dragged the playhead again while the fresh
 * range was still in flight, so the bytes never arrived and the element
 * reported a network error — the panel that told a guest to leave and rejoin.
 *
 * The mirror of 09's setup (two windows, companion behind the host page) is
 * reused so the measurement is the product path, not a shim.
 *
 * Usage:
 *   npm run dev            # http://127.0.0.1:5173
 *   npm run room           # room service on 127.0.0.1:8787
 *   companion/bin/cineden-companion.exe -site http://127.0.0.1:5173 "Test Files/big-1080p-4gb.mp4" > companion.log 2>&1
 *   node scripts/evidence/28.54-far-seek.mjs
 *
 * Use a long file. A short one can sit entirely in the element's buffer, and a
 * seek inside buffered data would not exercise the correction path at all.
 */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SITE, pairValue, sleep, window } from './cdp.mjs'

const SETTLE_MS = 25_000
const LEGS = [0.55, 0.85, 0.15, 0.7, 0.95]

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

const state = `(() => {
  const v = document.querySelector('video')
  if (!v) return null
  const ranges = []
  for (let i = 0; i < v.buffered.length; i += 1) ranges.push([v.buffered.start(i), v.buffered.end(i)])
  return {
    t: v.currentTime,
    d: v.duration,
    paused: v.paused,
    rs: v.readyState,
    seeking: v.seeking,
    err: v.error && v.error.code,
    ranges,
  }
})()`

/** A real click on the timeline bar, at a fraction of its width. */
const clickBar = (fraction) => `(() => {
  const bar = [...document.querySelectorAll('div')].find(
    (el) => el.className.includes('h-6') && el.className.includes('flex-1') && el.className.includes('cursor-pointer'),
  )
  if (!bar) return 'missing'
  const rect = bar.getBoundingClientRect()
  bar.dispatchEvent(new MouseEvent('click', {
    bubbles: true,
    clientX: rect.left + rect.width * ${fraction},
    clientY: rect.top + rect.height / 2,
  }))
  return 'clicked'
})()`

const traceOf = (win, pattern) =>
  win.evaluate(`(window.__cinedenTrace ?? []).filter((line) => ${pattern}.test(line))`)

async function main() {
  const pair = await pairValue()
  const profileRoot = await mkdtemp(join(tmpdir(), 'cineden-farseek-'))
  const windows = []

  try {
    const host = await window('host', 9232, `${SITE}/new#pair=${pair}`, 0, profileRoot)
    windows.push(host)
    await host.until(`!!document.querySelector('input[placeholder="Your name"]')`)
    await host.setField('input[placeholder="Your name"]', 'Alex')
    await host.click('Continue')
    const connected = await host.until('document.body.innerText.includes("Connected · serving")', 30_000)
    check('the companion serves the long file', connected === true)
    await host.click('Create room')
    const code = await host.until('location.pathname.split("/").pop()', 15_000)
    check('the host is in a room', typeof code === 'string' && code.length >= 4, `code=${code}`)

    const viewer = await window('viewer', 9233, `${SITE}/join/${code}`, 980, profileRoot)
    windows.push(viewer)
    await viewer.until(`!!document.querySelector('input[placeholder="Your name"]')`, 20_000)
    await viewer.setField('input[placeholder="Your name"]', 'Sam')
    await viewer.click('Continue')
    const joined = await viewer.until(
      `location.pathname.startsWith('/room/') && location.pathname.endsWith(${JSON.stringify(code)})`,
      25_000,
    )
    check('the viewer joins the room', joined === true)

    // The start control is only for a room whose guest has settled in, so the
    // seat has to be read back before the click means anything (§28.19 does the
    // same wait; without it the click lands on a disabled button and the page
    // never grows a video element).
    const seated = await host.until('document.body.innerText.includes("Sam")', 20_000)
    check('the host sees the guest seated', seated === true)
    const startClick = await host.click('Start movie')
    check('the host can start the movie', startClick === 'clicked', String(startClick))
    let hostVideo = await host.until('!!document.querySelector("video")', 30_000)
    if (!hostVideo) {
      // A preflight that refuses offers its own way forward.
      const anyway = await host.click('Start anyway')
      if (anyway === 'clicked') hostVideo = await host.until('!!document.querySelector("video")', 30_000)
    }
    if (!hostVideo) {
      const shown = (await host.text()).replace(/\s+/g, ' ').slice(0, 400)
      console.log(`host page instead of a movie: ${shown}`)
    }
    const hostPlaying = await host.until('(() => { const v = document.querySelector("video"); return v && !v.paused && v.readyState >= 2 && v.currentTime > 0 })()', 60_000)
    check('the host plays its own file', hostPlaying === true)
    const viewerPlaying = await viewer.until('(() => { const v = document.querySelector("video"); return v && !v.paused && v.readyState >= 2 && v.currentTime > 0 })()', 90_000)
    check('the viewer plays over the socket', viewerPlaying === true)

    // A baseline before anything is asked of it, so a later failure is the
    // seek's and not the session's.
    await sleep(6000)
    const before = await viewer.evaluate(state)
    const atStart = await host.evaluate(state)
    console.log(`\nbaseline  host ${atStart?.t.toFixed(1)}s of ${atStart?.d.toFixed(0)}s, viewer ${before?.t.toFixed(1)}s, drift ${((before?.t ?? 0) - (atStart?.t ?? 0)).toFixed(2)}s`)
    // Not `!paused`: the host's §12.5 pause for a dry viewer is a legitimate
    // stop, and a single sample can land inside one.
    check(
      'the viewer is with the host before the jumps',
      before && before.err === null && before.rs >= 2 && Math.abs((before.t ?? 0) - (atStart?.t ?? 0)) < 2,
      `readyState ${before?.rs}, paused ${before?.paused}, ${((before?.t ?? 0) - (atStart?.t ?? 0)).toFixed(2)}s apart`,
    )

    for (const [index, fraction] of LEGS.entries()) {
      const leg = index + 1
      const armedAt = await viewer.evaluate('(window.__cinedenTrace ?? []).length')
      const clicked = await host.evaluate(clickBar(fraction))
      const aimed = await host.until(
        `(() => { const v = document.querySelector('video'); return v && v.currentTime >= ${(fraction - 0.02).toFixed(2)} * v.duration })()`,
        10_000,
      )
      check(`jump ${leg}: the host's bar moves to ${Math.round(fraction * 100)}%`, clicked === 'clicked' && aimed === true)

      // The host keeps playing after its own jump, so the viewer has to be
      // judged against the host's moving playhead, not against the fixed place
      // the bar was clicked. Two samples in a row, so a single lucky read does
      // not pass for a catch-up.
      const settleStarted = Date.now()
      let settled = null
      let close = 0
      while (Date.now() - settleStarted < SETTLE_MS) {
        const [nowHost, nowViewer] = await Promise.all([host.evaluate(state), viewer.evaluate(state)])
        const gap = nowViewer && nowHost ? Math.abs(nowViewer.t - nowHost.t) : Infinity
        const ok = nowViewer && nowHost && !nowViewer.paused && !nowViewer.seeking && nowViewer.err === null && gap < 1.5
        close = ok ? close + 1 : 0
        if (close >= 2) {
          settled = { gap, ms: Date.now() - settleStarted }
          break
        }
        await sleep(200)
      }
      const after = await viewer.evaluate(state)
      const panel = await viewer.text()
      const added = await viewer.evaluate(`(window.__cinedenTrace ?? []).slice(${armedAt})`)
      const errors = (added ?? []).filter((line) => /media error/i.test(line))
      const catchUps = (added ?? []).filter((line) => /catch-up seek/i.test(line))
      const refusals = (added ?? []).filter((line) => /too many concurrent ranges|rangeErr/i.test(line))
      const rejoined = /Leaving and rejoining|rejoining picks it up/.test(panel)

      console.log(
        `jump ${leg}  ${Math.round(fraction * 100)}%  viewer ${after?.t.toFixed(1)}s / ${after?.d.toFixed(0)}s  ` +
          `readyState ${after?.rs}  error ${after?.err ?? 'none'}  ` +
          `mediaError ${errors.length}  catchUp ${catchUps.length}  refusals ${refusals.length}`,
      )
      if (catchUps.length > 0) console.log(`          ${catchUps.join(' | ')}`)
      if (errors.length > 0) console.log(`          ${errors.join(' | ')}`)
      if (refusals.length > 0) console.log(`          ${refusals.join(' | ')}`)

      check(
        `jump ${leg}: the viewer reaches the host's new place`,
        settled !== null,
        settled ? `${settled.gap.toFixed(2)}s off after ${(settled.ms / 1000).toFixed(1)}s` : `viewer at ${after?.t.toFixed(1)}s`,
      )
      check(`jump ${leg}: the viewer keeps a playable element`, after?.err === null || after?.err === undefined, `error ${after?.err ?? 'none'}`)
      check(`jump ${leg}: the viewer is not told to rejoin`, rejoined === false)
      check(`jump ${leg}: no media error on the way`, errors.length === 0, errors[0] ?? 'none')

      // Let it play a moment so the next jump starts from a live picture.
      await sleep(1500)
    }

    const all = await traceOf(viewer, '/media error|catch-up seek|too many concurrent|rangeErr/')
    const final = await viewer.evaluate(state)
    const finalHost = await host.evaluate(state)
    console.log(`\nviewer trace  ${all.length} relevant line(s)`)
    for (const line of all) console.log(`          ${line}`)
    console.log(`viewer final  ${final?.t.toFixed(1)}s of ${final?.d.toFixed(0)}s, readyState ${final?.rs}, error ${final?.err ?? 'none'}, buffered runs ${final?.ranges.length}`)
    console.log(`host   final  ${finalHost?.t.toFixed(1)}s`)

    check('no media error across every jump', (all ?? []).every((line) => !/media error/i.test(line)))
    check('no range was refused across every jump', (all ?? []).every((line) => !/too many concurrent|rangeErr/i.test(line)))
    check(
      'the viewer is still with the host at the end',
      !!final && final.err === null && final.rs >= 2 && Math.abs(final.t - (finalHost?.t ?? 0)) < 1.5,
      `readyState ${final?.rs}, paused ${final?.paused}, ${Math.abs((final?.t ?? 0) - (finalHost?.t ?? 0)).toFixed(2)}s apart`,
    )

    console.log(`\n${checks - failures}/${checks} checks passed`)
    if (failures > 0) process.exitCode = 1
  } finally {
    for (const win of windows) await win.close().catch(() => undefined)
    await sleep(500)
    await rm(profileRoot, { recursive: true, force: true }).catch(() => undefined)
  }
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
