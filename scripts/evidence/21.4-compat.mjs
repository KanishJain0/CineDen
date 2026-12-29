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
 *
 * Usage:
 *   npm run dev            # http://127.0.0.1:5173
 *   npm run room           # for the two mismatch modes
 *   companion/bin/cineden-companion.exe -site http://127.0.0.1:5173 "Test Files/…mp4" > companion.log
 *   node scripts/evidence/21.4-compat.mjs outdated
 *   CINEDEN_PAIR=<port>.<token> node scripts/evidence/21.4-compat.mjs viewer
 *   CINEDEN_PAIR=<port>.<token> node scripts/evidence/21.4-compat.mjs host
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

async function main() {
  if (MODE === 'outdated') await outdatedRun()
  else if (MODE === 'viewer' || MODE === 'host') await mismatchRun(MODE)
  else if (MODE === 'match') await mismatchRun('none')
  else throw new Error(`unknown mode ${MODE}: use outdated, viewer, host or match`)
  console.log(`\n${checks - failures}/${checks} checks passed`)
  process.exit(failures === 0 ? 0 : 1)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
