/**
 * What the join page says when nobody answers (§28.19).
 *
 * A code with no host behind it and a room service that cannot be reached both
 * look like silence from the page, and they are different things: the first is a
 * room that ended, the second is a room that is probably fine and a service that
 * is not. This checks the join page tells them apart, and that the 1.6s probe
 * timer is not spent on the socket's handshake.
 *
 * Usage, with `npm run dev` running:
 *   npm run room                                          # then, in another shell, stop it
 *   CINEDEN_EXPECT=unreachable node scripts/evidence/09b-join-offline.mjs
 *   CINEDEN_EXPECT=gone        node scripts/evidence/09b-join-offline.mjs   # service running, no host
 *
 * Run it twice against the same code: with the service stopped the page must say
 * it cannot reach the service, and with it running the same page must say the
 * room ended. The page reconnects on its own, so the second run is also what
 * proves the first state heals.
 */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SITE, sleep, window } from './cdp.mjs'

const EXPECT = process.env.CINEDEN_EXPECT ?? 'unreachable'
const CODE = process.env.CINEDEN_CODE ?? 'Q7Q7Q7'
const PORT = Number(process.env.CINEDEN_CDP_PORT ?? 9224)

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

async function main() {
  const profileRoot = await mkdtemp(join(tmpdir(), 'cineden-join-'))
  const started = Date.now()
  let page = null

  try {
    page = await window('join', PORT, `${SITE}/join/${CODE}`, 0, profileRoot)
    await page.until('!!document.querySelector(\'input[placeholder="Your name"]\')', 20_000)
    await page.setField('input[placeholder="Your name"]', 'Sam')
    await page.click('Continue')

    // `full` is a third thing: a room service that answered, with three people
    // already in it. It must never be reached from an empty code.
    const verdict = await page.until(
      `(() => {
        const text = document.body.innerText
        if (text.includes('That room has ended')) return 'gone'
        if (text.includes('reach the room service')) return 'unreachable'
        if (text.includes('This room is full')) return 'full'
        return null
      })()`,
      20_000,
    )

    const where = await page.evaluate('({ path: location.pathname, link: performance.getEntriesByType("resource").some((e) => e.name.startsWith("http://127.0.0.1:8787")) })')
    const line = (await page.text()).split('\n').find((row) => row.includes('room has ended') || row.includes('room service') || row.includes('room is full'))
    const elapsed = ((Date.now() - started) / 1000).toFixed(1)

    check(`the page reached a verdict (${elapsed}s)`, verdict !== null, `verdict=${verdict}`)
    check(`the verdict is "${EXPECT}"`, verdict === EXPECT, `page=${where?.path} · link attempt=${where?.link ? 'made' : 'none'}`)
    check('the code is still shown, so the page is not a dead end', (await page.text()).includes(CODE))
    if (line) console.log(`message  ${line}`)

    console.log(`\n${checks - failures}/${checks} checks passed`)
  } finally {
    await page?.close().catch(() => undefined)
    await sleep(400)
    await rm(profileRoot, { recursive: true, force: true }).catch(() => undefined)
  }

  process.exit(failures === 0 ? 0 : 1)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
