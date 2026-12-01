/**
 * §13.6's refusal: a relayed session with too little allowance left must not
 * start the movie at all.
 *
 * §28.24 left this path unexercised because nothing lowered the relay's cap
 * before the pre-flight ran. This run does two things §22.4 already allows:
 * `__cinedenForceRelay` puts both pages on `iceTransportPolicy: 'relay'` so the
 * session is relayed and nothing else, and `__cinedenRelayCap` lowers the
 * allowance before either page mounts. 20 MB against this film's 2.2 Mbit/s is
 * about a minute of playback, so §13.6's thirty-minute rule refuses it.
 *
 * What it asserts is the refusal itself: the verdict in the page, the sentence
 * on screen, no **Start anyway**, and — after ten more seconds of waiting — a
 * `<video>` that never played and a viewer that never even got the file.
 *
 * Usage:
 *   npm run dev            # http://127.0.0.1:5173
 *   npm run room           # the room service, with TURN configured
 *   companion/bin/cineden-companion.exe -site http://127.0.0.1:5173 "Test Files/…mp4"
 *   CINEDEN_PAIR=<port>.<token> node scripts/evidence/15-preflight.mjs
 */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SITE, pairValue, sleep, window } from './cdp.mjs'

/** Well under the 475 MB this film would need for §13.6's thirty minutes. */
const CAP = 20_000_000
/** §13.6's rule, repeated here so the assertion is not the app agreeing with itself. */
const MINIMUM_SECONDS = 30 * 60
/** Both pages are put on the relay, with the small allowance, before they mount. */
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

const preflight = (win) => win.evaluate('window.__cinedenPreflight ?? null')
const relay = (win) => win.evaluate('window.__cinedenRelay ?? null')
const video = (win) =>
  win.evaluate('(() => { const v = document.querySelector("video"); return v ? { paused: v.paused, at: v.currentTime, src: v.getAttribute("src") } : null })()')

async function main() {
  const pair = await pairValue()
  const profileRoot = await mkdtemp(join(tmpdir(), 'cineden-preflight-'))
  const windows = []

  try {
    const host = await window('host', 9224, `${SITE}/new#pair=${pair}`, 0, profileRoot, [], FORCE)
    windows.push(host)
    check('the harness forces the relay on the host', (await host.evaluate(FORCE)) === 'forced')

    await host.until('!!document.querySelector(\'input[placeholder="Your name"]\')', 20_000)
    await host.setField('input[placeholder="Your name"]', 'Alex')
    await host.click('Continue')
    check('the companion app is reached from the host page', (await host.until('document.body.innerText.includes("Connected · serving")', 25_000)) === true)
    check('the harness still holds the flags after the hand-over', (await host.evaluate(FORCE)) === 'forced')
    await host.click('Create room')
    const code = await host.until('location.pathname.startsWith("/room/") && location.pathname.split("/").pop()', 10_000)
    check('the room is created', typeof code === 'string' && code.length >= 4, `code=${code}`)

    const viewer = await window('viewer', 9225, `${SITE}/join/${code}`, 980, profileRoot, [], FORCE)
    windows.push(viewer)
    await viewer.until('!!document.querySelector(\'input[placeholder="Your name"]\')', 20_000)
    check('the harness forces the relay on the viewer', (await viewer.evaluate(FORCE)) === 'forced')
    await viewer.setField('input[placeholder="Your name"]', 'Sam')
    await viewer.click('Continue')
    check('the viewer is let into the room', (await viewer.until('location.pathname.includes("/room/")', 25_000)) === true)
    await host.until('/Sam\\s*\\n\\s*settled in/.test(document.body.innerText)', 15_000)

    check('the host can start the movie', (await host.click('Start movie')) === 'clicked')

    // The budget lives on the player screen, which mounts with the room's
    // start, so its caps are read here rather than in the lobby. The limit is
    // the harness's, and §13.6's verdict can only have come from a relay.
    check(
      'the host runs with the harness allowance',
      (await host.until(`window.__cinedenRelay?.limit === ${CAP}`, 30_000)) === true,
      JSON.stringify(await relay(host)),
    )
    check('the session is relayed', (await host.until('window.__cinedenRelay?.mode === "relayed"', 60_000)) === true, JSON.stringify(await relay(host)))

    const judged = await host.until('window.__cinedenPreflight ?? null', 120_000)
    const result = await preflight(host)
    check('the pre-flight reaches a verdict', Boolean(judged), JSON.stringify(result))
    check("§13.6 refuses the file", result?.verdict === 'relay-short', `verdict=${result?.verdict}`)
    check(
      'the projection is under §13.6\'s thirty minutes',
      typeof result?.relaySeconds === 'number' && result.relaySeconds < MINIMUM_SECONDS,
      `${Math.round(result?.relaySeconds ?? -1)} s left of ${MINIMUM_SECONDS} s`,
    )

    const panel = await host.until('/Playback stops at that limit/.test(document.body.innerText)', 15_000)
    check('the refusal is on screen', panel === true)
    const minutes = Math.max(1, Math.floor((result?.relaySeconds ?? 0) / 60))
    check(
      'the sentence counts the minutes it has left',
      (await host.evaluate(`/The relay has about ${minutes} minute/.test(document.body.innerText)`)) === true,
      `${minutes} minute${minutes === 1 ? '' : 's'}`,
    )
    check(
      'no Start anyway is offered',
      (await host.evaluate('[...document.querySelectorAll("button")].some((b) => b.textContent.trim().startsWith("Start anyway"))')) === false,
    )

    // The point of the refusal: nothing starts, and nothing starts late either.
    // The host's element is allowed a non-zero `currentTime` — reading its
    // duration can settle it a second in — so the assertion is that the clock
    // does not move and the element stays paused, not that it sits at zero.
    const now = await video(host)
    check('the host is not playing', now?.paused === true, JSON.stringify(now))
    const viewerNow = await video(viewer)
    check('the viewer never received the file', !viewerNow?.src, JSON.stringify(viewerNow))

    await sleep(10_000)
    const later = await video(host)
    check(
      'ten seconds later the host still has not played',
      later?.paused === true && Math.abs((later?.at ?? 0) - (now?.at ?? 0)) < 0.1,
      `${JSON.stringify(now)} → ${JSON.stringify(later)}`,
    )
    const viewerLater = await video(viewer)
    check('ten seconds later the viewer still has no file', !viewerLater?.src && viewerLater?.paused === true, JSON.stringify(viewerLater))
    check('the panel is still the refusal', (await host.evaluate('/Playback stops at that limit/.test(document.body.innerText)')) === true)
    // §13.2's viewer half is unbuilt, so the refusal has to reach the guests
    // some other way: it goes into the room as a system line.
    const viewerText = await viewer.text()
    check(
      'the viewer is told why the movie did not start',
      /stopped before starting/.test(viewerText ?? '') && /won't start/.test(viewerText ?? ''),
      (viewerText ?? '').replace(/\s+/g, ' '),
    )

    console.log(`\npreflight: ${JSON.stringify(await preflight(host))}`)
    console.log(`relay: ${JSON.stringify(await relay(host))}`)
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
