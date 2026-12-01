/**
 * Three windows, talking (PLAN §14.1, §28.20).
 *
 * The 09 script proves the movie: one file, two windows, in sync. This one
 * proves the other half of a movie night — push-to-talk over its own connection
 * — without a second machine, a real microphone, or a relay.
 *
 * Chrome is launched with its fake capture device, so `getUserMedia` resolves to
 * a test tone. That is the whole point of the run: it proves audio reaches the
 * other tabs, and it proves the microphone is not opened before anybody asks for
 * it, which no manual check can show.
 *
 * The last third of the run fills the room (§15.3). Two guests make three
 * pairs — host↔guest, host↔guest, guest↔guest — which is where "a connection
 * per pair" (§14.1) stops looking like "everyone talks to the host".
 *
 * Usage:
 *   npm run dev            # http://127.0.0.1:5173
 *   npm run room           # room service on 127.0.0.1:8787
 *   companion/bin/cineden-companion.exe -site http://127.0.0.1:5173 "Test Files/…mp4"
 *   CINEDEN_PAIR=<port>.<token> node scripts/evidence/12-voice.mjs
 */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SITE, pairValue, sleep, window } from './cdp.mjs'

/** A level below this is silence: the fake device's tone is 0.5 or louder. */
const AUDIBLE = 0.01
/** The fake capture device, and no prompt for it (§22.4). */
const FAKE_MIC = ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream']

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

const bring = (win) => win.evaluate('window.__cinedenVoice ?? null')
const press = (win) => win.evaluate(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'v', bubbles: true })); 'pressed'`)
const release = (win) => win.evaluate(`document.body.dispatchEvent(new KeyboardEvent('keyup', { key: 'v', bubbles: true })); 'released'`)

/** The loudest inbound level seen over a window of time, sampled from the page. */
async function loudest(win, ms) {
  let peak = 0
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    const status = await bring(win)
    if (status && typeof status.inbound === 'number') peak = Math.max(peak, status.inbound)
    await sleep(250)
  }
  return peak
}

const quietest = async (win, ms) => {
  let low = Infinity
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    const status = await bring(win)
    if (status && typeof status.inbound === 'number') low = Math.min(low, status.inbound)
    await sleep(250)
  }
  return Number.isFinite(low) ? low : 0
}

async function main() {
  const pair = await pairValue()
  const profileRoot = await mkdtemp(join(tmpdir(), 'cineden-voice-'))
  const windows = []

  try {
    const host = await window('host', 9222, `${SITE}/new#pair=${pair}`, 0, profileRoot, FAKE_MIC)
    windows.push(host)

    check('the host page asks for a name', (await host.until('!!document.querySelector(\'input[placeholder="Your name"]\')')) === true)
    await host.setField('input[placeholder="Your name"]', 'Alex')
    check('the name is accepted', (await host.click('Continue')) === 'clicked')
    check('the companion app is reached from the host page', (await host.until('document.body.innerText.includes("Connected · serving")', 25_000)) === true)

    check('the room is created', (await host.click('Create room')) === 'clicked')
    const code = await host.until('location.pathname.startsWith("/room/") && location.pathname.split("/").pop()', 10_000)
    check('the host lands in a room of its own', typeof code === 'string' && code.length >= 4, `code=${code}`)

    const viewer = await window('viewer', 9223, `${SITE}/join/${code}`, 980, profileRoot, FAKE_MIC)
    windows.push(viewer)
    const asked = await viewer.until('!!document.querySelector(\'input[placeholder="Your name"]\')', 20_000)
    const filled = await viewer.setField('input[placeholder="Your name"]', 'Sam')
    const confirmed = await viewer.click('Continue')
    check('the viewer gives a name', asked === true && filled === 'set' && confirmed === 'clicked', `${filled}/${confirmed}`)
    const joined = await viewer.until('location.pathname.startsWith("/room/") && location.pathname.endsWith(' + JSON.stringify(code) + ')', 25_000)
    check('the viewer is let into the room', joined === true, await viewer.evaluate('location.pathname'))
    check('the host lobby seats the viewer', (await host.until('/Sam\\s*\\n\\s*settled in/.test(document.body.innerText)', 15_000)) === true)

    const start = await host.click('Start movie')
    check('the host can start the movie', start === 'clicked', start)
    check('the host is playing its own file', (await host.until('(() => { const v = document.querySelector("video"); return v && !v.paused && v.readyState >= 2 && v.currentTime > 0 })()', 40_000)) === true)
    check('the viewer is playing the movie over the socket', (await viewer.until('(() => { const v = document.querySelector("video"); return v && !v.paused && v.readyState >= 2 && v.currentTime > 0 })()', 90_000)) === true)

    // §14.1: no microphone before somebody asks for one. This is the assertion a
    // person cannot make by looking, which is why the run exists.
    const idle = { host: await bring(host), viewer: await bring(viewer) }
    const openedEarly = await Promise.all([
      host.evaluate('(window.__cinedenTrace ?? []).some((line) => line.includes("microphone open"))'),
      viewer.evaluate('(window.__cinedenTrace ?? []).some((line) => line.includes("microphone open"))'),
    ])
    check(
      'no microphone is opened before anyone holds V',
      idle.host?.state === 'off' && idle.viewer?.state === 'off' && openedEarly.every((flag) => flag === false),
      `host ${idle.host?.state}, viewer ${idle.viewer?.state}, opened early ${openedEarly.join('/')}`,
    )

    // Both voice connections up, which the host learned from the viewer's join.
    const voiceUp = await viewer.until('window.__cinedenVoice?.connected >= 1', 25_000)
    check('the viewer has a voice connection to the host', voiceUp === true, JSON.stringify(await bring(viewer)))
    const hostVoiceUp = await host.until('window.__cinedenVoice?.connected >= 1', 15_000)
    check('the host has a voice connection to the viewer', hostVoiceUp === true, JSON.stringify(await bring(host)))

    // Both playheads, so the voice check can prove talking never touched them.
    const hostPosition = await host.evaluate('document.querySelector("video")?.currentTime ?? 0')
    const viewerPosition = await viewer.evaluate('document.querySelector("video")?.currentTime ?? 0')
    const hostWasPlaying = await host.evaluate('document.querySelector("video")?.paused === false')
    const viewerWasPlaying = await viewer.evaluate('document.querySelector("video")?.paused === false')

    // The host holds V: the viewer must hear something it could not hear before.
    check('the host holds V', (await press(host)) === 'pressed')
    const hostTalking = await host.until('window.__cinedenVoice?.state === "talking"', 10_000)
    check('holding V opens the host microphone', hostTalking === true, JSON.stringify(await bring(host)))
    const heard = await viewer.until(`(window.__cinedenVoice?.inbound ?? 0) > ${AUDIBLE}`, 15_000)
    const hostPeak = await loudest(viewer, 2000)
    check('the viewer hears the host', heard === true && hostPeak > AUDIBLE, `inbound peak ${hostPeak}`)
    check('the host reports itself talking', (await bring(host))?.state === 'talking')

    // Releasing closes it: the other side goes quiet again, without a reload.
    check('the host releases V', (await release(host)) === 'released')
    const hostIdle = await host.until('window.__cinedenVoice?.state === "ready"', 5000)
    check('releasing V closes the microphone', hostIdle === true, JSON.stringify(await bring(host)))
    const wentQuiet = await viewer.until(`(window.__cinedenVoice?.inbound ?? 1) <= ${AUDIBLE}`, 10_000)
    const hostFloor = await quietest(viewer, 2500)
    check('the viewer hears silence again', wentQuiet === true && hostFloor <= AUDIBLE, `inbound floor ${hostFloor}`)

    // And the other way round: the guest talks, the host listens.
    check('the viewer holds V', (await press(viewer)) === 'pressed')
    const viewerTalking = await viewer.until('window.__cinedenVoice?.state === "talking"', 10_000)
    check('holding V opens the viewer microphone', viewerTalking === true, JSON.stringify(await bring(viewer)))
    const viewerHeard = await host.until(`(window.__cinedenVoice?.inbound ?? 0) > ${AUDIBLE}`, 15_000)
    const guestPeak = await loudest(host, 2000)
    check('the host hears the viewer', viewerHeard === true && guestPeak > AUDIBLE, `inbound peak ${guestPeak}`)

    // Talking must never touch the movie: voice is a separate connection.
    const hostNow = await host.evaluate('(() => { const v = document.querySelector("video"); return v && { t: v.currentTime, paused: v.paused } })()')
    const viewerNow = await viewer.evaluate('(() => { const v = document.querySelector("video"); return v && { t: v.currentTime, paused: v.paused } })()')
    check(
      'the movie kept playing while both talked',
      hostWasPlaying &&
        viewerWasPlaying &&
        hostNow &&
        viewerNow &&
        !hostNow.paused &&
        !viewerNow.paused &&
        hostNow.t > hostPosition &&
        viewerNow.t > viewerPosition,
      `host ${hostPosition.toFixed(1)} → ${hostNow?.t.toFixed(1)} (${hostNow?.paused ? 'paused' : 'playing'}), viewer ${viewerPosition.toFixed(1)} → ${viewerNow?.t.toFixed(1)} (${viewerNow?.paused ? 'paused' : 'playing'})`,
    )

    check('the viewer releases V', (await release(viewer)) === 'released')
    const guestQuiet = await host.until(`(window.__cinedenVoice?.inbound ?? 1) <= ${AUDIBLE}`, 10_000)
    check('the host hears silence again', guestQuiet === true, JSON.stringify(await bring(host)))

    // A full room: the third seat turns two connections into three, and one of
    // them does not involve the host at all.
    const guest = await window('guest', 9224, `${SITE}/join/${code}`, 1960, profileRoot, FAKE_MIC)
    windows.push(guest)
    const guestAsked = await guest.until('!!document.querySelector(\'input[placeholder="Your name"]\')', 20_000)
    const guestNamed = await guest.setField('input[placeholder="Your name"]', 'Riya')
    const guestIn = await guest.click('Continue')
    check(
      'a third person takes the last seat',
      guestAsked === true && guestNamed === 'set' && guestIn === 'clicked',
      `${guestNamed}/${guestIn}`,
    )
    check('the third person is let into the room', (await guest.until('location.pathname.includes("/room/")', 25_000)) === true)
    check('the host sees three people', (await host.until('/Riya/.test(document.body.innerText)', 20_000)) === true)

    const hostTwo = await host.until('window.__cinedenVoice?.connected >= 2', 40_000)
    check('the host has a voice connection to both guests', hostTwo === true, JSON.stringify(await bring(host)))
    const firstTwo = await viewer.until('window.__cinedenVoice?.connected >= 2', 40_000)
    check(
      'the first guest has a connection to the host and to the other guest',
      firstTwo === true,
      JSON.stringify(await bring(viewer)),
    )
    const thirdTwo = await guest.until('window.__cinedenVoice?.connected >= 2', 40_000)
    check('the third guest has a connection to both others', thirdTwo === true, JSON.stringify(await bring(guest)))

    // A guest speaks: both other seats must hear it, which only the mesh gives.
    check('the third guest holds V', (await press(guest)) === 'pressed')
    const hostHears = await host.until(`(window.__cinedenVoice?.inbound ?? 0) > ${AUDIBLE}`, 15_000)
    const hostPeakFull = await loudest(host, 2000)
    check('the host hears the third guest', hostHears === true && hostPeakFull > AUDIBLE, `inbound peak ${hostPeakFull}`)
    const pairHears = await viewer.until(`(window.__cinedenVoice?.inbound ?? 0) > ${AUDIBLE}`, 15_000)
    const pairPeak = await loudest(viewer, 2000)
    check(
      'the other guest hears the third guest, not only the host',
      pairHears === true && pairPeak > AUDIBLE,
      `inbound peak ${pairPeak}`,
    )
    check('the third guest releases V', (await release(guest)) === 'released')
    const pairQuiet = await viewer.until(`(window.__cinedenVoice?.inbound ?? 1) <= ${AUDIBLE}`, 10_000)
    check('the other guest hears silence again', pairQuiet === true, JSON.stringify(await bring(viewer)))

    const traces = {
      host: (await host.evaluate('(window.__cinedenTrace ?? []).filter((line) => line.includes("voice:"))')) || [],
      viewer: (await viewer.evaluate('(window.__cinedenTrace ?? []).filter((line) => line.includes("voice:"))')) || [],
    }
    console.log(`\nhost trace\n  ${traces.host.slice(-8).join('\n  ')}`)
    console.log(`viewer trace\n  ${traces.viewer.slice(-8).join('\n  ')}\n`)

    console.log(`${checks - failures}/${checks} checks passed`)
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
