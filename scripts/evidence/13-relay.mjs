/**
 * The relay actually relays (PLAN §10.1, §10.4).
 *
 * Everything else in `scripts/` runs over a direct path: two tabs of one
 * machine, or two machines on one network, find each other with STUN alone. That
 * leaves the TURN server untested — the one component that exists for the pair
 * that cannot see each other — and an unverified relay is exactly the kind of
 * thing that is discovered broken on a bad hotel Wi-Fi at 22:00.
 *
 * This script asks the room service for the same credentials the app uses, then
 * puts two connections in a page with `iceTransportPolicy: 'relay'`, which
 * forbids host and server-reflexive candidates: if they connect, the packets
 * went through TURN and nowhere else. No room, no companion app, no second
 * machine.
 *
 * Usage:
 *   npm run dev            # the site (only for a page to run the trial in)
 *   npm run room           # the room service, with METERED_DOMAIN + METERED_KEY
 *   node scripts/evidence/13-relay.mjs
 *
 * The room service only serves `/turn` to a caller that presents its key (§28.30),
 * so this script sends `CINEDEN_TURN_KEY` when it is set. In development that is
 * the `TURN_KEY` from `workers/room/.dev.vars`:
 *   CINEDEN_TURN_KEY=<the local TURN_KEY> node scripts/evidence/13-relay.mjs
 *
 * Against the deployed service:
 *   CINEDEN_SITE=https://<preview> CINEDEN_ROOM=https://cineden-room.cineden.workers.dev \
 *     CINEDEN_TURN_KEY=<that deployment's TURN_KEY> node scripts/evidence/13-relay.mjs
 */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SITE, window } from './cdp.mjs'

const ROOM = (process.env.CINEDEN_ROOM ?? 'http://127.0.0.1:8787').replace(/\/$/, '')
const KEY = (process.env.CINEDEN_TURN_KEY ?? '').trim()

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

/** The credentials, exactly as a tab receives them. Never printed: they are a TURN secret. */
async function credentials() {
  const query = KEY ? `?key=${encodeURIComponent(KEY)}` : ''
  const response = await fetch(`${ROOM}/turn${query}`, { headers: { accept: 'application/json' } }).catch(
    () => null,
  )
  if (!response) return { state: 'unreachable' }
  if (response.status === 204) return { state: 'unconfigured' }
  if (!response.ok) return { state: 'unavailable', status: response.status }
  const body = await response.json().catch(() => null)
  if (!Array.isArray(body) || body.length === 0) return { state: 'empty' }
  return { state: 'ok', servers: body }
}

/**
 * Runs in the page: two peer connections that may only use relay candidates,
 * wired to each other by hand, plus the statistics that say where the bytes went.
 */
const trial = (servers) => `(async () => {
  const servers = ${JSON.stringify(servers)}
  const a = new RTCPeerConnection({ iceServers: servers, iceTransportPolicy: 'relay' })
  const b = new RTCPeerConnection({ iceServers: servers, iceTransportPolicy: 'relay' })
  const types = { local: new Set(), remote: new Set() }
  a.onicecandidate = (event) => {
    if (!event.candidate) return
    types.local.add(event.candidate.type ?? 'unknown')
    b.addIceCandidate(event.candidate).catch(() => {})
  }
  b.onicecandidate = (event) => {
    if (!event.candidate) return
    types.remote.add(event.candidate.type ?? 'unknown')
    a.addIceCandidate(event.candidate).catch(() => {})
  }
  const channel = a.createDataChannel('probe', { ordered: true })

  await a.setLocalDescription(await a.createOffer())
  await b.setRemoteDescription({ type: 'offer', sdp: a.localDescription.sdp })
  await b.setLocalDescription(await b.createAnswer())
  await a.setRemoteDescription({ type: 'answer', sdp: b.localDescription.sdp })

  // A nominated pair is the connection's agreement; the data channel opening is
  // the proof that frames crossed it, which is what the movie would need.
  const opened = await Promise.race([
    new Promise((resolve) => { channel.onopen = () => resolve('open') }),
    new Promise((resolve) => setTimeout(() => resolve('timeout'), 25_000)),
  ])

  const stats = await a.getStats()
  const pair = [...stats.values()].find(
    (entry) => entry.type === 'candidate-pair' && entry.state === 'succeeded' && entry.nominated,
  )
  const typeOf = (id) => (id && stats.get(id) ? stats.get(id).candidateType ?? 'unknown' : 'unknown')
  a.close()
  b.close()
  return {
    opened,
    local: [...types.local],
    remote: [...types.remote],
    pair: pair ? { local: typeOf(pair.localCandidateId), remote: typeOf(pair.remoteCandidateId) } : null,
  }
})()`

async function main() {
  const relay = await credentials()

  if (relay.state !== 'ok') {
    const why = {
      unconfigured:
        'the room service answered 404 (key did not match) or 204 (no relay or no TURN_KEY): see §28.30',
      unavailable: `the Metered call failed (HTTP ${relay.status})`,
      empty: 'the credential list came back empty',
      unreachable: `nothing answered at ${ROOM}`,
    }[relay.state]
    check('the room service hands out relay credentials', false, why)
    console.log(`\n0/1 checks passed`)
    process.exitCode = 1
    return
  }
  check('the room service hands out relay credentials', true, `${relay.servers.length} entries`)

  const profileRoot = await mkdtemp(join(tmpdir(), 'cineden-relay-'))
  let win = null
  try {
    win = await window('relay', 9224, `${SITE}/`, 0, profileRoot)
    const result = await win.evaluate(trial(relay.servers))
    check(
      'relay-only candidates are gathered on both sides',
      result.local.includes('relay') && result.remote.includes('relay'),
      `local=${result.local.join('/')} remote=${result.remote.join('/')}`,
    )
    check('the relay carried a data channel', result.opened === 'open', `channel=${result.opened}`)
    check(
      'the nominated pair is relay↔relay',
      result.pair !== null && result.pair.local === 'relay' && result.pair.remote === 'relay',
      result.pair ? `${result.pair.local} ↔ ${result.pair.remote}` : 'no nominated pair',
    )
  } finally {
    if (win) await win.close()
    await rm(profileRoot, { recursive: true, force: true }).catch(() => {})
  }

  console.log(`\n${checks - failures}/${checks} checks passed`)
  if (failures > 0) process.exitCode = 1
}

await main()
