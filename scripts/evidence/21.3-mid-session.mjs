/**
 * §21.3's mid-session rule: when a newer site build exists, a room shows a
 * discreet "New version ready" notice, never reloads during playback, and the
 * new build applies once the room ends (leaving loads the page fresh).
 *
 * Modes:
 *   ready — the page's `/` fetch is patched to answer with a different entry
 *           bundle, which is what a new deploy looks like. Both lobby and
 *           player must show the notice; the window must stay the same
 *           document (a probe global survives) through playback; leaving must
 *           load a fresh document. The room's end screen shows the notice and
 *           its "Back to start" also loads fresh.
 *   none  — no patch, current build only: no notice is shown and leaving stays
 *           a client-side navigation (the probe survives).
 *
 * Usage:
 *   npm run dev            # http://127.0.0.1:5173
 *   npm run room           # the room service
 *   companion/bin/cineden-companion.exe -site http://127.0.0.1:5173 "Test Files/…mp4" > companion.log
 *   CINEDEN_PAIR=<port>.<token> node scripts/evidence/21.3-mid-session.mjs ready
 *   CINEDEN_PAIR=<port>.<token> node scripts/evidence/21.3-mid-session.mjs none
 */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SITE, pairValue, sleep, window } from './cdp.mjs'

const MODE = process.argv[2] ?? 'ready'
const NOTICE = 'New version ready'
/** What a fresh deploy changes: the hash in the entry script's file name. */
const NEW_BUILD = `(() => {
  window.__cinedenProbe = 'old'
  const real = window.fetch
  window.fetch = function (input, init) {
    const url = typeof input === 'string' ? input : (input && input.url) || ''
    if (url === '/' || url === location.origin + '/') {
      const html = '<!doctype html><html><head><script type="module" src="/assets/index-NEWBUILD.js"></script></head><body></body></html>'
      return Promise.resolve(new Response(html, { status: 200, headers: { 'content-type': 'text/html' } }))
    }
    return real.apply(this, arguments)
  }
  return 'patched'
})()`
const PROBE_ONLY = `window.__cinedenProbe = 'old'; 'probe'`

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

const noticeShown = (win) =>
  win.evaluate(`[...document.querySelectorAll('[role="status"]')].some((el) => el.textContent.trim() === ${JSON.stringify(NOTICE)})`)
const probe = (win) => win.evaluate('window.__cinedenProbe ?? null')
const clickLast = (win, text) =>
  win.evaluate(`(() => {
    const all = [...document.querySelectorAll('button')].filter((el) => el.textContent.trim() === ${JSON.stringify(text)})
    if (!all.length) return 'missing'
    all[all.length - 1].click()
    return 'clicked'
  })()`)

async function leaveRoom(win) {
  await win.click('Leave')
  await win.until('[...document.querySelectorAll("button")].filter((el) => el.textContent.trim() === "Leave").length >= 2', 5000)
  return clickLast(win, 'Leave')
}

async function main() {
  const pair = await pairValue()
  const profileRoot = await mkdtemp(join(tmpdir(), 'cineden-newversion-'))
  const windows = []

  try {
    const host = await window('host', 9241, `${SITE}/new#pair=${pair}`, 0, profileRoot)
    windows.push(host)
    await host.until('!!document.querySelector(\'input[placeholder="Your name"]\')', 20_000)
    await host.evaluate(MODE === 'ready' ? NEW_BUILD : PROBE_ONLY)
    await host.setField('input[placeholder="Your name"]', 'Alex')
    await host.click('Continue')
    check('the companion app is reached from the host page', (await host.until('document.body.innerText.includes("Connected · serving")', 25_000)) === true)
    await host.click('Create room')
    const code = await host.until('location.pathname.startsWith("/room/") && location.pathname.split("/").pop()', 10_000)
    check('the room is created', typeof code === 'string' && code.length >= 4, `code=${code}`)
    await host.until('document.body.innerText.includes("This is your couch now")', 10_000)

    if (MODE === 'ready') {
      check('the lobby shows the notice on the host', (await host.until(`[...document.querySelectorAll('[role="status"]')].some((el) => el.textContent.trim() === ${JSON.stringify(NOTICE)})`, 10_000)) === true)
    } else {
      await sleep(1500)
      check('the lobby shows no notice on the host', (await noticeShown(host)) === false)
    }

    const viewer = await window('viewer', 9242, `${SITE}/join/${code}`, 980, profileRoot)
    windows.push(viewer)
    await viewer.until('!!document.querySelector(\'input[placeholder="Your name"]\')', 20_000)
    await viewer.evaluate(MODE === 'ready' ? NEW_BUILD : PROBE_ONLY)
    await viewer.setField('input[placeholder="Your name"]', 'Sam')
    await viewer.click('Continue')
    check('the viewer is let into the room', (await viewer.until('location.pathname.includes("/room/")', 25_000)) === true)
    await host.until('/Sam\\s*\\n\\s*settled in/.test(document.body.innerText)', 15_000)

    if (MODE === 'ready') {
      check('the lobby shows the notice on the viewer', (await viewer.until(`[...document.querySelectorAll('[role="status"]')].some((el) => el.textContent.trim() === ${JSON.stringify(NOTICE)})`, 10_000)) === true)
    } else {
      check('the lobby shows no notice on the viewer', (await noticeShown(viewer)) === false)
    }

    check('the host can start the movie', (await host.click('Start movie')) === 'clicked')
    const gotMovie = await viewer.until('(() => { const v = document.querySelector("video"); return v && v.src.includes("/media/") ? v.src : null })()', 45_000)
    check('the viewer receives the movie', Boolean(gotMovie), String(gotMovie).slice(0, 80))
    const playing = await host.until('(() => { const v = document.querySelector("video"); return v && !v.paused && v.currentTime > 0.2 })()', 30_000)
    check('the host video is playing', playing === true)

    if (MODE === 'ready') {
      check('the player shows the notice on the host', (await noticeShown(host)) === true)
      check('the player shows the notice on the viewer', (await noticeShown(viewer)) === true)
    } else {
      check('the player shows no notice on the host', (await noticeShown(host)) === false)
      check('the player shows no notice on the viewer', (await noticeShown(viewer)) === false)
    }

    await sleep(5000)
    check('no reload during playback (host)', (await probe(host)) === 'old')
    check('no reload during playback (viewer)', (await probe(viewer)) === 'old')
    check('the host movie is still playing five seconds later', (await host.evaluate('(() => { const v = document.querySelector("video"); return v && !v.paused ? v.currentTime : null })()')) > 0.2)

    // Host leaves the room: §21.3's "after the room ends" applies the new build.
    check('the host clicks Leave', (await leaveRoom(host)) === 'clicked')
    const hostBack = await host.until('location.pathname === "/"', 15_000)
    check('the host ends at the landing page', hostBack === true, `path=${await host.evaluate('location.pathname').catch(() => "loading")}`)
    if (MODE === 'ready') {
      check('the host page loaded fresh (new build applied), not a client-side move', (await probe(host)) === null)
      check('the fresh landing keeps the pairing fragment', (await host.evaluate('location.hash.includes("pair=")')) === true)
    } else {
      check('the host page stayed the same document (client-side move)', (await probe(host)) === 'old')
    }

    // The viewer's room ends on its own; the notice stays, and Back to start
    // loads the new build.
    const ended = await viewer.until(
      MODE === 'ready'
        ? `document.body.innerText.includes(${JSON.stringify(NOTICE)}) && document.body.innerText.includes('Back to start')`
        : "document.body.innerText.includes('Back to start')",
      20_000,
    )
    check('the viewer arrives on the ended room screen', ended === true)
    if (MODE === 'ready') {
      check('the ended screen shows the notice', (await noticeShown(viewer)) === true)
      await viewer.click('Back to start')
      const viewerBack = await viewer.until('location.pathname === "/"', 15_000)
      check('the viewer ends at the landing page', viewerBack === true)
      check('the viewer page loaded fresh (new build applied)', (await probe(viewer)) === null)
    } else {
      await viewer.click('Back to start')
      const viewerBack = await viewer.until('location.pathname === "/"', 15_000)
      check('the viewer ends at the landing page', viewerBack === true)
      check('the viewer page stayed the same document (client-side move)', (await probe(viewer)) === 'old')
    }
  } finally {
    for (const win of windows) await win.close().catch(() => undefined)
    await sleep(500)
    await rm(profileRoot, { recursive: true, force: true }).catch(() => undefined)
  }

  console.log(`\n${checks - failures}/${checks} checks passed`)
  process.exit(failures === 0 ? 0 : 1)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
