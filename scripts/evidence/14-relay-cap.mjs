/**
 * The relay's 6 GB actually stops (§10.3, §10.4, §22.4).
 *
 * A real relayed session would have to move 6 GB to reach its cap — hours of a
 * 2.2 Mbit/s film through a relay that, from this machine, carried it at closer
 * to 0.7 Mbit/s. This run does what §22.4 asks of a harness: it forces the same
 * path (`iceTransportPolicy: 'relay'`, so nothing but the relay can connect) and
 * lowers the cap once the movie is playing, to the bytes already counted plus
 * 1.5 MB, so the two events §10.4 names — the 80% warning and the 100% stop —
 * both happen inside a few minutes of real playback.
 *
 * The cap is lowered *relative* to the running count on purpose: the relay's
 * throughput varied by more than an order of magnitude between runs, and an
 * absolute cap either stopped the movie during its first prefetch (before the
 * viewer ever played) or was never reached at all.
 *
 * Usage:
 *   npm run dev            # http://127.0.0.1:5173
 *   npm run room           # the room service, with TURN configured
 *   companion/bin/cineden-companion.exe -site http://127.0.0.1:5173 "Test Files/…mp4"
 *   CINEDEN_PAIR=<port>.<token> node scripts/evidence/14-relay-cap.mjs
 */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SITE, pairValue, sleep, window } from './cdp.mjs'

/** §10.4's number, which the page must be running with before the run lowers it. */
const PRODUCT_CAP = 6_000_000_000
/** How much relayed traffic to allow once the movie is playing: 1.2 MB warns. */
const STEP = 1_500_000
/** Both pages are put on the relay before the room mounts. */
const FORCE = "window.__cinedenForceRelay = true; 'forced'"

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

const relay = (win) => win.evaluate('window.__cinedenRelay ?? null')
const paused = (win) => win.evaluate('document.querySelector("video")?.paused ?? null')

async function main() {
  const pair = await pairValue()
  const profileRoot = await mkdtemp(join(tmpdir(), 'cineden-relaycap-'))
  const windows = []

  try {
    const host = await window('host', 9222, `${SITE}/new#pair=${pair}`, 0, profileRoot, [], FORCE)
    windows.push(host)
    check('the harness forces the relay on the host', (await host.evaluate(FORCE)) === 'forced')

    await host.until('!!document.querySelector(\'input[placeholder="Your name"]\')', 20_000)
    await host.setField('input[placeholder="Your name"]', 'Alex')
    await host.click('Continue')
    check('the companion app is reached from the host page', (await host.until('document.body.innerText.includes("Connected · serving")', 25_000)) === true)
    // The pairing screen hands over to the lobby with a full load; the init
    // script covers that, and this covers anything that came before it.
    check('the harness still holds the flags after the hand-over', (await host.evaluate(FORCE)) === 'forced')
    await host.click('Create room')
    const code = await host.until('location.pathname.startsWith("/room/") && location.pathname.split("/").pop()', 10_000)
    check('the room is created', typeof code === 'string' && code.length >= 4, `code=${code}`)

    const viewer = await window('viewer', 9223, `${SITE}/join/${code}`, 980, profileRoot, [], FORCE)
    windows.push(viewer)
    await viewer.until('!!document.querySelector(\'input[placeholder="Your name"]\')', 20_000)
    check('the harness forces the relay on the viewer', (await viewer.evaluate(FORCE)) === 'forced')
    await viewer.setField('input[placeholder="Your name"]', 'Sam')
    await viewer.click('Continue')
    check('the viewer is let into the room', (await viewer.until('location.pathname.includes("/room/")', 25_000)) === true)
    await host.until('/Sam\\s*\\n\\s*settled in/.test(document.body.innerText)', 15_000)

    check('the host can start the movie', (await host.click('Start movie')) === 'clicked')
    check(
      'the viewer is playing the movie over the relay',
      (await viewer.until('(() => { const v = document.querySelector("video"); return v && !v.paused && v.readyState >= 2 && v.currentTime > 0 })()', 90_000)) === true,
    )

    // §10.3: the session says it is relayed, on both ends and on screen.
    check('the host detects a relayed session', (await host.until('window.__cinedenRelay?.mode === "relayed"', 30_000)) === true, JSON.stringify(await relay(host)))
    check('the viewer detects a relayed session', (await viewer.until('window.__cinedenRelay?.mode === "relayed"', 30_000)) === true, JSON.stringify(await relay(viewer)))
    check('the relayed session is announced', (await host.until('/Relayed/.test(document.body.innerText)', 10_000)) === true)

    // The cap the product ships with, before the harness touches it.
    const caps = [await relay(host), await relay(viewer)]
    check('both ends run with the 6 GB cap', caps.every((each) => each?.limit === PRODUCT_CAP), caps.map((each) => each?.limit).join('/'))

    // §10.4: bytes accrue as the movie plays.
    const counted = await host.until('(window.__cinedenRelay?.bytes ?? 0) > 1000000', 60_000)
    check('relayed bytes are counted', counted === true, `bytes=${(await relay(host))?.bytes}`)
    // The viewer drains a buffered window before asking for the next one, so the
    // count moves in steps of a few MB; this waits for one, not for a sample.
    const upTo = (await relay(host))?.bytes ?? 0
    const moving = await host.until(`(window.__cinedenRelay?.bytes ?? 0) > ${upTo + 500_000}`, 120_000)
    check('the count keeps up with playback', moving === true, `${upTo} → ${(await relay(host))?.bytes}`)

    // §10.4's two thresholds, measured from here: 1.2 MB warns, 1.5 MB stops.
    // Only the host's cap is lowered: the host owns the session's budget (A3),
    // and the viewer must learn the stop from it, not from a second opinion.
    const hostBase = (await relay(host))?.bytes ?? 0
    await host.evaluate(`window.__cinedenRelayCap = ${hostBase + STEP}; 'set'`)

    const warned = await host.until('window.__cinedenRelay?.warned === true', 240_000)
    const atWarn = await relay(host)
    check('the 80% threshold fires', warned === true, `bytes=${atWarn?.bytes} of ${atWarn?.limit}`)
    check('the warning is shown once', (await host.until('/80% of this session/.test(document.body.innerText)', 10_000)) === true)
    // The warning is a notice, not a stop: the stop copy is not on screen when
    // the warning arrives. (Whether the element happens to be paused for §12.5's
    // buffer wait at this instant says nothing about the cap.)
    //
    // A media window is several MB and this cap is 1.5 MB, so a single poll can
    // carry the count past 80% and 100% together — observed in one of the runs.
    // At the product's 6 GB a window is 0.13% of the cap, so there the two lines
    // are minutes apart; here the coincidence is a property of the test cap, and
    // the assertion accepts it only when the count really is past the cap.
    const coincided = atWarn?.spent === true
    check(
      'the warning is a notice, not the stop',
      coincided
        ? (atWarn?.bytes ?? 0) >= (atWarn?.limit ?? 0)
        : (await host.evaluate('/Relay limit reached/.test(document.body.innerText)')) === false,
      coincided ? 'one poll crossed both lines (test cap is under one media window)' : 'the warning came first',
    )

    const spent = await host.until('window.__cinedenRelay?.spent === true', 240_000)
    const atCap = await relay(host)
    check('the cap stops the session', spent === true, `bytes=${atCap?.bytes} of ${atCap?.limit}`)
    check('the host stopped playing', (await host.until('document.querySelector("video")?.paused === true', 10_000)) === true)
    check(
      'the reason is shown on the host',
      (await host.until('/Relay limit reached for this session/.test(document.body.innerText)', 10_000)) === true,
    )
    check('the viewer is not left playing', (await viewer.until('document.querySelector("video")?.paused === true', 15_000)) === true)
    check(
      'the viewer is told why',
      (await viewer.until('/Relay limit reached/.test(document.body.innerText)', 20_000)) === true,
    )
    // The viewer's own budget was never lowered — its mirror still holds the
    // 6 GB cap — so the stop it shows can only have come from the host.
    check(
      'the viewer learned it from the host, not from its own cap',
      (await viewer.evaluate('window.__cinedenRelay?.limit')) === PRODUCT_CAP &&
        (await viewer.evaluate('window.__cinedenRelay?.spent')) === false,
    )

    console.log(`\nrelay: ${JSON.stringify(await relay(host))}`)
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
