/**
 * §21.4's compatibility contract: the site declares MIN_APP_PROTOCOL and an old
 * companion gets `app-outdated`; two peers that disagree on the protocol version
 * end their pair with `protocol-mismatch`.
 *
 * Modes:
 *   outdated — a stand-in companion on loopback answers /health with protocol 0.
 *              /new and a reloaded host's room page must show app-outdated with
 *              the releases link, and Create room must stay disabled.
 *   viewer   — the viewer's outgoing `hello` is given protocol 999; the real
 *              host must end that pair and show "One of you needs to refresh
 *              the page."
 *   host     — the host's outgoing `hello` is given protocol 999; the real
 *              viewer must end that pair and show the same sentence.
 *   match    — no patch: both sides carry protocol 1, so neither may show the
 *              sentence and the viewer must receive the movie.
 *   multi    — one matching viewer is watching, then a second viewer with a
 *              different protocol joins. The host must drop only that pair:
 *              the host and the matching viewer keep playing and show no
 *              mismatch sentence, and the bad viewer never reaches the movie.
 *
 * Usage:
 *   npm run dev            # http://127.0.0.1:5173
 *   npm run room           # for the two mismatch modes
 *   companion/bin/cineden-companion.exe -site http://127.0.0.1:5173 "Test Files/…mp4" > companion.log
 *   node scripts/evidence/21.4-compat.mjs outdated
 *   CINEDEN_PAIR=<port>.<token> node scripts/evidence/21.4-compat.mjs viewer
 *   CINEDEN_PAIR=<port>.<token> node scripts/evidence/21.4-compat.mjs host
 *   CINEDEN_PAIR=<port>.<token> node scripts/evidence/21.4-compat.mjs multi
 */

import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SITE, pairValue, sleep, window } from './cdp.mjs'

const MODE = process.argv[2] ?? 'outdated'
const COPY = 'One of you needs to refresh the page.'
const OUTDATED = 'Your companion app is out of date. Update it to continue.'
const RELEASES = 'https://github.com/KanishJain0/CineDen/releases'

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

/** A stand-in for an old companion: /health says protocol 0, /stat answers. */
function oldCompanion(token) {
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      const headers = {
        'Access-Control-Allow-Origin': SITE,
        'Access-Control-Allow-Headers': 'range, content-type',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Private-Network': 'true',
        'Cache-Control': 'no-store',
        'Content-Type': 'application/json',
      }
      if (req.method === 'OPTIONS') {
        res.writeHead(204, headers)
        res.end()
        return
      }
      if (req.url === '/health') {
        res.writeHead(200, headers)
        res.end(JSON.stringify({ ok: true, version: '0.0.0-old', protocol: 0, platform: 'windows/amd64' }))
        return
      }
      if (req.url === `/s/${token}/stat`) {
        res.writeHead(200, headers)
        res.end(JSON.stringify({ name: 'old.mp4', size: 4096, mime: 'video/mp4' }))
        return
      }
      res.writeHead(404, headers)
      res.end('{}')
    })
    server.listen(0, '127.0.0.1', () => resolve(server))
  })
}

/** Gives every outgoing ctrl `hello` another protocol version (§21.4 test patch). */
const PATCH = `(() => {
  const proto = RTCDataChannel.prototype
  if (proto.__cinedenProtocolPatch) return 'patched'
  proto.__cinedenProtocolPatch = true
  const realSend = proto.send
  proto.send = function (data) {
    if (typeof data === 'string' && data.includes('"t":"hello"')) {
      data = data.replace(/"protocol":\\d+/, '"protocol":999')
    }
    return realSend.call(this, data)
  }
  return 'patched'
})()`

const hasCopy = (win, sentence) =>
  win.evaluate(`document.body.innerText.includes(${JSON.stringify(sentence)})`)

/**
 * Records every RTCPeerConnection the page opens and marks the movie pair: the
 * one that carries data channels. Voice and camera seat pairs are separate and
 * are not part of §21.4's movie contract.
 */
const TRACK = `(() => {
  if (window.__cinedenPcs) return 'tracked'
  const Real = window.RTCPeerConnection
  window.__cinedenPcs = []
  window.RTCPeerConnection = function (...args) {
    const pc = new Real(...args)
    window.__cinedenPcs.push(pc)
    pc.addEventListener('datachannel', () => { pc.__movie = true })
    const realCreate = pc.createDataChannel.bind(pc)
    pc.createDataChannel = (...a) => { pc.__movie = true; return realCreate(...a) }
    return pc
  }
  window.RTCPeerConnection.prototype = Real.prototype
  return 'tracked'
})()`

const moviePcs = (win) =>
  win.evaluate(
    '(window.__cinedenPcs ?? []).filter((pc) => pc.__movie).map((pc, i) => ({ i, state: pc.connectionState }))',
  )

const videoPlaying = (win) =>
  win.evaluate(
    '(() => { const v = document.querySelector("video"); return v && v.src && !v.paused && v.currentTime > 0.5 ? { at: v.currentTime, src: v.src.slice(0, 60) } : null })()',
  )

const videoAny = (win) =>
  win.evaluate(
    '(() => { const v = document.querySelector("video"); return v ? { paused: v.paused, at: v.currentTime, src: v.getAttribute("src"), ready: v.readyState, buffered: v.buffered.length } : null })()',
  )

async function outdatedRun() {
  const token = '0123456789abcdef0123456789abcdef'
  const server = await oldCompanion(token)
  const port = server.address().port
  const pair = `${port}.${token}`
  const profileRoot = await mkdtemp(join(tmpdir(), 'cineden-compat-'))
  const windows = []

  try {
    const page = await window('old-new', 9231, `${SITE}/new#pair=${pair}`, 0, profileRoot)
    windows.push(page)
    await page.until('!!document.querySelector(\'input[placeholder="Your name"]\')', 20_000)
    await page.setField('input[placeholder="Your name"]', 'Alex')
    await page.click('Continue')
    check('the old companion reaches app-outdated on /new', (await page.until(`document.body.innerText.includes(${JSON.stringify(OUTDATED)})`, 15_000)) === true)
    check('no "Connected · serving" is shown', (await page.evaluate('document.body.innerText.includes("Connected · serving")')) === false)
    const link = await page.evaluate(
      `[...document.querySelectorAll('a')].some((a) => a.textContent.trim() === 'Get it' && a.href === ${JSON.stringify(RELEASES)})`,
    )
    check('an update link (Get it to the releases page) is shown', link === true)
    const create = await page.evaluate(
      `(() => { const b = [...document.querySelectorAll('button')].find((el) => el.textContent.trim().startsWith('Create room')); return b ? b.disabled : null })()`,
    )
    check('Create room stays disabled', create === true, `disabled=${create}`)
    const line = (await page.text()).split('\n').find((row) => row.includes('out of date'))
    if (line) console.log(`message  ${line}`)

    // A host that reloads inside a room takes the room page's own health check.
    const room = await window('old-room', 9232, `${SITE}/room/OLD234#pair=${pair}&host=1`, 980, profileRoot)
    windows.push(room)
    await room.until('!!document.querySelector(\'input[placeholder="Your name"]\')', 20_000)
    await room.setField('input[placeholder="Your name"]', 'Alex')
    await room.click('Continue')
    check('the old companion reaches app-outdated on the room page', (await room.until(`document.body.innerText.includes(${JSON.stringify(OUTDATED)})`, 15_000)) === true)
    const roomLink = await room.evaluate(
      `[...document.querySelectorAll('a')].some((a) => a.textContent.trim() === 'Get it' && a.href === ${JSON.stringify(RELEASES)})`,
    )
    check('the room page shows the update link', roomLink === true)
  } finally {
    for (const win of windows) await win.close().catch(() => undefined)
    server.close()
    await sleep(400)
    await rm(profileRoot, { recursive: true, force: true }).catch(() => undefined)
  }
}

async function mismatchRun(patchSide) {
  const pair = await pairValue()
  const profileRoot = await mkdtemp(join(tmpdir(), 'cineden-compat-'))
  const windows = []

  try {
    const hostScript = patchSide === 'host' ? PATCH : null
    const viewerScript = patchSide === 'viewer' ? PATCH : null
    const patched = patchSide === 'host' || patchSide === 'viewer'
    const host = await window('host', 9233, `${SITE}/new#pair=${pair}`, 0, profileRoot, [], hostScript)
    windows.push(host)
    await host.until('!!document.querySelector(\'input[placeholder="Your name"]\')', 20_000)
    await host.setField('input[placeholder="Your name"]', 'Alex')
    await host.click('Continue')
    check('the companion app is reached from the host page', (await host.until('document.body.innerText.includes("Connected · serving")', 25_000)) === true)
    if (hostScript) check('the host sends a different protocol in hello', (await host.evaluate(PATCH)) === 'patched')
    await host.click('Create room')
    const code = await host.until('location.pathname.startsWith("/room/") && location.pathname.split("/").pop()', 10_000)
    check('the room is created', typeof code === 'string' && code.length >= 4, `code=${code}`)

    const viewer = await window('viewer', 9234, `${SITE}/join/${code}`, 980, profileRoot, [], viewerScript)
    windows.push(viewer)
    await viewer.until('!!document.querySelector(\'input[placeholder="Your name"]\')', 20_000)
    await viewer.setField('input[placeholder="Your name"]', 'Sam')
    await viewer.click('Continue')
    check('the viewer is let into the room', (await viewer.until('location.pathname.includes("/room/")', 25_000)) === true)
    if (viewerScript) check('the viewer sends a different protocol in hello', (await viewer.evaluate(PATCH)) === 'patched')
    await host.until('/Sam\\s*\\n\\s*settled in/.test(document.body.innerText)', 15_000)
    check('the host can start the movie', (await host.click('Start movie')) === 'clicked')

    if (!patched) {
      // Both sides run protocol 1: the pair must work and the viewer must get
      // the movie's source.
      const gotMovie = await viewer.until('(() => { const v = document.querySelector("video"); return v && v.src.includes("/media/") ? v.src : null })()', 45_000)
      check('matching protocols: the viewer receives the movie', Boolean(gotMovie), String(gotMovie).slice(0, 80))
      check('matching protocols: the host does not show protocol-mismatch', (await hasCopy(host, COPY)) === false)
      check('matching protocols: the viewer does not show protocol-mismatch', (await hasCopy(viewer, COPY)) === false)
    } else {
      const target = patchSide === 'viewer' ? host : viewer
      const sideName = patchSide === 'viewer' ? 'host' : 'viewer'
      check(
        `${sideName} ends the pair with protocol-mismatch`,
        (await target.until(`document.body.innerText.includes(${JSON.stringify(COPY)})`, 40_000)) === true,
        JSON.stringify(await target.text()).slice(0, 200),
      )
      await sleep(4000)
      check(`${sideName} still shows protocol-mismatch four seconds later`, (await hasCopy(target, COPY)) === true)

      // The unpatched side still carries its own real protocol, so it matches and
      // must not show the sentence.
      const other = patchSide === 'viewer' ? viewer : host
      check(
        `the ${patchSide === 'viewer' ? 'viewer' : 'host'} (unpatched) does not show protocol-mismatch`,
        (await hasCopy(other, COPY)) === false,
      )
    }
  } finally {
    for (const win of windows) await win.close().catch(() => undefined)
    await sleep(500)
    await rm(profileRoot, { recursive: true, force: true }).catch(() => undefined)
  }
}

async function multiRun() {
  const pair = await pairValue()
  const profileRoot = await mkdtemp(join(tmpdir(), 'cineden-compat-'))
  const windows = []

  try {
    const host = await window('host', 9235, `${SITE}/new#pair=${pair}`, 0, profileRoot)
    windows.push(host)
    await host.until('!!document.querySelector(\'input[placeholder="Your name"]\')', 20_000)
    check('the harness records the host peer connections', (await host.evaluate(TRACK)) === 'tracked')
    await host.setField('input[placeholder="Your name"]', 'Alex')
    await host.click('Continue')
    check('the companion app is reached from the host page', (await host.until('document.body.innerText.includes("Connected · serving")', 25_000)) === true)
    await host.click('Create room')
    const code = await host.until('location.pathname.startsWith("/room/") && location.pathname.split("/").pop()', 10_000)
    check('the room is created', typeof code === 'string' && code.length >= 4, `code=${code}`)

    const good = await window('viewer-good', 9236, `${SITE}/join/${code}`, 980, profileRoot)
    windows.push(good)
    await good.until('!!document.querySelector(\'input[placeholder="Your name"]\')', 20_000)
    await good.setField('input[placeholder="Your name"]', 'Sam')
    await good.click('Continue')
    check('the matching viewer is let into the room', (await good.until('location.pathname.includes("/room/")', 25_000)) === true)
    await host.until('/Sam\\s*\\n\\s*settled in/.test(document.body.innerText)', 15_000)
    check('the host can start the movie', (await host.click('Start movie')) === 'clicked')

    const hostStarted = await host.until(
      '(() => { const v = document.querySelector("video"); return v && v.src && !v.paused && v.currentTime > 0.5 ? true : null })()',
      60_000,
    )
    check('the host is playing the movie', hostStarted === true)
    const goodStarted = await good.until(
      '(() => { const v = document.querySelector("video"); return v && v.src && !v.paused && v.currentTime > 0.5 ? true : null })()',
      60_000,
    )
    check('the matching viewer is playing the movie', goodStarted === true, JSON.stringify(await good.evaluate('document.body.innerText.replace(/\\s+/g, " ")')).slice(0, 160))

    const beforeAt = Date.now()
    const before = { host: await videoPlaying(host), good: await videoPlaying(good) }
    const goodMovie = (await moviePcs(host)).find((pc) => pc.state !== 'closed')
    check('the matching viewer has the host\'s movie pair', Boolean(goodMovie) && goodMovie.state === 'connected', JSON.stringify(await moviePcs(host)))

    // The bad viewer: its outgoing `hello` carries another protocol version.
    const bad = await window('viewer-bad', 9237, `${SITE}/join/${code}`, 1600, profileRoot, [], PATCH)
    windows.push(bad)
    await bad.until('!!document.querySelector(\'input[placeholder="Your name"]\')', 20_000)
    check('the bad viewer sends a different protocol in hello', (await bad.evaluate(PATCH)) === 'patched')
    await bad.evaluate(TRACK)
    await bad.setField('input[placeholder="Your name"]', 'Pat')
    await bad.click('Continue')
    check('the bad viewer is let into the room', (await bad.until('location.pathname.includes("/room/")', 25_000)) === true)

    // The host opens a pair for the bad viewer, gets its hello and closes that pair.
    let hostDropped = false
    for (let attempt = 0; attempt < 120 && !hostDropped; attempt += 1) {
      const list = await moviePcs(host)
      const open = list.filter((pc) => pc.state !== 'closed')
      hostDropped = list.length >= 2 && list.some((pc) => pc.state === 'closed') && open.length === 1 && open[0].state === 'connected' && open[0].i === goodMovie.i
      if (!hostDropped) await sleep(150)
    }
    check('the host closes the bad viewer pair and keeps the matching viewer pair', hostDropped === true, JSON.stringify(await moviePcs(host)))
    const badGotPair = await bad.until('(window.__cinedenPcs ?? []).filter((pc) => pc.__movie).length || null', 10_000)
    console.log(`info  the bad viewer opened ${badGotPair} movie pair(s) while retrying`)

    // Long enough for the bad viewer's reconnect retries to hit the host again.
    await sleep(6000)
    const elapsed = (Date.now() - beforeAt) / 1000
    const after = { host: await videoPlaying(host), good: await videoPlaying(good) }

    check('the host shows no protocol-mismatch sentence', (await hasCopy(host, COPY)) === false, JSON.stringify(await host.text()).slice(0, 200))
    check('the matching viewer shows no protocol-mismatch sentence', (await hasCopy(good, COPY)) === false, JSON.stringify(await good.text()).slice(0, 200))
    const hostAdvance = before.host && after.host ? after.host.at - before.host.at : 0
    const goodAdvance = before.good && after.good ? after.good.at - before.good.at : 0
    check('the host is still playing', Boolean(before.host && after.host), `advanced ${hostAdvance.toFixed(1)} s in ${elapsed.toFixed(1)} s`)
    check('the matching viewer is still playing', Boolean(before.good && after.good), `advanced ${goodAdvance.toFixed(1)} s in ${elapsed.toFixed(1)} s`)
    check('the host keeps advancing', hostAdvance >= elapsed * 0.6, `advanced ${hostAdvance.toFixed(1)} s in ${elapsed.toFixed(1)} s`)
    check('the matching viewer keeps advancing', goodAdvance >= elapsed * 0.6, `advanced ${goodAdvance.toFixed(1)} s in ${elapsed.toFixed(1)} s`)

    // A retry may be mid-flight; look for the moment between retries.
    let hostMovies = await moviePcs(host)
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const open = hostMovies.filter((pc) => pc.state !== 'closed')
      if (open.length === 1 && open[0].state === 'connected' && open[0].i === goodMovie.i) break
      await sleep(150)
      hostMovies = await moviePcs(host)
    }
    const hostOpen = hostMovies.filter((pc) => pc.state !== 'closed')
    check('the host still has only the matching viewer\'s movie pair open', hostOpen.length === 1 && hostOpen[0].i === goodMovie.i && hostOpen[0].state === 'connected', JSON.stringify(hostMovies))
    check('the host closed the bad viewer\'s movie pairs', hostMovies.some((pc) => pc.state === 'closed'), JSON.stringify(hostMovies))

    let badMovies = await moviePcs(bad)
    for (let attempt = 0; attempt < 40; attempt += 1) {
      if (badMovies.some((pc) => pc.state === 'closed') && badMovies.every((pc) => pc.state !== 'connected')) break
      await sleep(150)
      badMovies = await moviePcs(bad)
    }
    check('the bad viewer\'s movie pairs are all closed', badMovies.length >= 1 && badMovies.every((pc) => pc.state !== 'connected') && badMovies.some((pc) => pc.state === 'closed'), JSON.stringify(badMovies))
    const badVideo = await videoAny(bad)
    check('the bad viewer does not get the movie', Boolean(badVideo) && badVideo.ready < 2 && badVideo.buffered === 0, JSON.stringify(badVideo))
    console.log(`message  bad viewer: ${(await bad.text()).replace(/\\s+/g, ' ').slice(0, 160)}`)
  } finally {
    for (const win of windows) await win.close().catch(() => undefined)
    await sleep(500)
    await rm(profileRoot, { recursive: true, force: true }).catch(() => undefined)
  }
}

async function main() {
  if (MODE === 'outdated') await outdatedRun()
  else if (MODE === 'viewer' || MODE === 'host') await mismatchRun(MODE)
  else if (MODE === 'match') await mismatchRun('none')
  else if (MODE === 'multi') await multiRun()
  else throw new Error(`unknown mode ${MODE}: use outdated, viewer, host, match or multi`)
  console.log(`\n${checks - failures}/${checks} checks passed`)
  process.exit(failures === 0 ? 0 : 1)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
