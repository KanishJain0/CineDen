/**
 * §8/§9's room service, checked without a browser.
 *
 * `npm run room` first, then `node scripts/evidence/08-room-service.mjs`.
 * It opens four sockets against one room code and asserts what PLAN §8 says
 * the room must do: seat up to three people, refuse the fourth, relay chat and
 * signalling, keep the name on a message the room's rather than the sender's,
 * apply §8.5's rate limits, and give a seat back on `bye`.
 *
 * It needs no account and no deployment: `wrangler dev` runs workerd and the
 * Durable Object locally.
 */

const ORIGIN = process.env.CINEDEN_ROOM ?? 'http://127.0.0.1:8787'
const CODE = `T${Date.now().toString(36).toUpperCase().slice(-5)}`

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

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** One socket, with everything it received kept for assertions. */
function open(role, name, id) {
  const url = `${ORIGIN.replace(/^http/, 'ws')}/ws?code=${CODE}`
  const socket = new WebSocket(url)
  const received = []
  const waiting = new Set()
  socket.addEventListener('message', (event) => {
    try {
      received.push(JSON.parse(event.data))
    } catch {
      received.push({ t: 'unparseable', raw: event.data })
    }
    for (const waiter of [...waiting]) {
      const hit = received.find(waiter.match)
      if (hit) {
        waiting.delete(waiter)
        waiter.resolve(hit)
      }
    }
  })
  const ready = new Promise((resolve, reject) => {
    socket.addEventListener('open', () => resolve())
    socket.addEventListener('error', () => reject(new Error('socket error')))
    socket.addEventListener('close', (event) => reject(new Error(`closed ${event.code}`)))
  })
  return {
    role,
    name,
    id,
    socket,
    received,
    ready,
    send(message) {
      socket.send(JSON.stringify(message))
    },
    hello() {
      this.send({ t: 'hello', id, name, role, file: role === 'host' ? { name: 'movie.mp4', size: 42, mime: 'video/mp4' } : null })
    },
    /** Resolves with the first received frame matching `match`, or null on timeout. */
    async next(match, timeoutMs = 2000) {
      const hit = received.find(match)
      if (hit) return hit
      return new Promise((resolve) => {
        const waiter = { match, resolve }
        waiting.add(waiter)
        setTimeout(() => {
          if (waiting.delete(waiter)) resolve(null)
        }, timeoutMs)
      })
    },
    close() {
      socket.close()
    },
  }
}

const byType = (type, extra = () => true) => (message) => message.t === type && extra(message)

async function main() {
  const health = await fetch(`${ORIGIN}/health`).then((response) => response.json())
  check('health answers with the protocol version', health.ok === true && health.protocol === 1, JSON.stringify(health))

  const host = open('host', 'Alex', 'host-1')
  await host.ready
  host.hello()
  const welcome = await host.next(byType('welcome'))
  check('a host is seated and welcomed', welcome?.code === CODE && welcome?.you === 'host-1', JSON.stringify(welcome))

  // A guest that claims to be the host must not take the room from a live one.
  const usurper = open('host', 'Mallory', 'host-2')
  await usurper.ready
  usurper.hello()
  const usurperWelcome = await usurper.next(byType('welcome'), 600)
  check('a second live host cannot take the room', usurperWelcome === null)
  usurper.close()
  check('the welcome lists one member', welcome?.members?.length === 1, `members=${welcome?.members?.length}`)

  const sam = open('viewer', 'Sam', 'viewer-1')
  await sam.ready
  sam.hello()
  const samWelcome = await sam.next(byType('welcome'))
  check('a viewer is seated beside the host', samWelcome?.members?.length === 2, `members=${samWelcome?.members?.length}`)
  const arrival = await host.next(byType('hello', (m) => m.id === 'viewer-1' && m.file === null))
  check('the host hears the viewer arrive', Boolean(arrival))
  // §10.1: the viewer's lobby names the movie from the host's `hello`, which
  // the host repeats on its heartbeat.
  host.hello()
  check(
    'the host’s file reaches a viewer with the hello',
    Boolean(await sam.next(byType('hello', (m) => m.role === 'host' && m.file?.name === 'movie.mp4' && m.file?.size === 42))),
  )

  const kit = open('viewer', 'Kit', 'viewer-2')
  await kit.ready
  kit.hello()
  const kitWelcome = await kit.next(byType('welcome'))
  check('the third seat is given out', kitWelcome?.members?.length === 3, `members=${kitWelcome?.members?.length}`)

  const fourth = open('viewer', 'Nope', 'viewer-3')
  await fourth.ready
  fourth.hello()
  const full = await fourth.next(byType('full'))
  const fourthWelcome = await fourth.next(byType('welcome'), 500)
  check('a fourth person is refused (A6, §15.3)', full?.id === 'viewer-3' && fourthWelcome === null, JSON.stringify(full))

  // §8.2: a name on a message is the seat's, never the sender's claim.
  sam.send({ t: 'chat', id: 'x', from: 'NotSam', at: 12.5, text: 'what did he say', sentAt: 1 })
  const chat = await host.next(byType('chat'))
  check('chat reaches the other seats', chat?.text === 'what did he say' && chat?.at === 12.5, JSON.stringify(chat))
  check('the name on chat is the seat’s, not the claim', chat?.from === 'Sam', `from=${chat?.from}`)

  // §16: typing is relayed with the seat's name, and §8.5 caps it at one per 2s.
  sam.send({ t: 'typing', id: 'x', from: 'NotSam', until: Date.now() + 4000 })
  sam.send({ t: 'typing', id: 'x', from: 'NotSam', until: Date.now() + 4000 })
  await sleep(300)
  const typing = host.received.filter(byType('typing'))
  check('typing is relayed once and not twice (1 per 2s)', typing.length === 1 && typing[0].from === 'Sam', `count=${typing.length}`)

  // §8.5: ten chat messages per ten seconds.
  const before = host.received.filter(byType('chat')).length
  for (let index = 0; index < 15; index += 1) kit.send({ t: 'chat', id: `y${index}`, from: 'Kit', at: 0, text: `flood ${index}`, sentAt: 0 })
  await sleep(400)
  const after = host.received.filter(byType('chat')).length
  check('chat is capped at ten in ten seconds', after - before === 10, `relayed=${after - before}`)

  // §9.2 / §10.1: signalling is relayed verbatim, and only within the room.
  host.send({ t: 'offer', to: 'viewer-1', sdp: 'v=0\r\noffer' })
  const offer = await sam.next(byType('offer'))
  check('an offer is relayed to the room', offer?.sdp === 'v=0\r\noffer' && offer?.to === 'viewer-1', JSON.stringify(offer))
  sam.send({ t: 'ice', from: 'viewer-1', candidate: { candidate: 'candidate:1 1 udp 1 127.0.0.1 5000 typ host' } })
  const ice = await host.next(byType('ice'))
  check('an ICE candidate is relayed to the room', ice?.candidate?.candidate?.startsWith('candidate:1'), JSON.stringify(ice))

  // §9.2: a probe is answered by the room, and the prober is not seated.
  const prober = open('viewer', 'Probe', 'probe-1')
  await prober.ready
  prober.send({ t: 'probe', id: 'probe-1' })
  const here = await prober.next(byType('here'))
  check('a probe is answered with the host', here?.role === 'host' && here?.name === 'Alex', JSON.stringify(here))
  check('a probe is not seated', (await prober.next(byType('welcome'), 400)) === null)

  // An unseated socket must not hear the room: the fourth person above kept a
  // socket open after being refused, and a refused guest reading the chat is a
  // leak, not a membership question.
  host.send({ t: 'chat', id: 'z', from: 'Alex', at: 0, text: 'private', sentAt: 0 })
  await sleep(300)
  check('an unseated socket hears no chat', prober.received.every((message) => message.t !== 'chat') && fourth.received.every((message) => message.t !== 'chat'))

  // A seat given back is a seat free (§8.4, §15.4).
  sam.send({ t: 'bye', id: 'viewer-1', name: 'Sam', role: 'viewer' })
  const left = await host.next(byType('bye', (m) => m.id === 'viewer-1'))
  check('a departure is announced to the room', Boolean(left))

  const late = open('viewer', 'Late', 'viewer-4')
  await late.ready
  late.hello()
  const lateWelcome = await late.next(byType('welcome'))
  check('the freed seat can be taken again', Boolean(lateWelcome), JSON.stringify(lateWelcome?.members?.map((m) => m.name)))

  // A socket that just closes is a departure too, without a `bye`.
  kit.close()
  const kitGone = await host.next(byType('bye', (m) => m.id === 'viewer-2'))
  check('a closed socket gives its seat back', Boolean(kitGone))

  // A heartbeat keeps a seat alive; §8.4 sweeps what stops moving.
  host.hello()
  check('a heartbeat is relayed as presence', Boolean(await late.next(byType('hello', (m) => m.id === 'host-1'))))

  for (const socket of [host, sam, kit, fourth, prober, late]) socket.close()
  await sleep(200)

  // A host that reloads closes its socket first, so the room hands the seat to
  // the new host instead of waiting out the 90s staleness window (§28.15).
  const reload = open('host', 'Alex', 'host-9')
  await reload.ready
  reload.hello()
  const reloadWelcome = await reload.next(byType('welcome'))
  check('a reloaded host takes a room whose host socket closed', reloadWelcome?.you === 'host-9', JSON.stringify(reloadWelcome?.you))
  reload.close()
  await sleep(200)

  // A plain request is not a socket, and a code that is not a code is refused
  // before any object is created.
  const plain = await fetch(`${ORIGIN}/ws?code=ABCDEF`).catch(() => null)
  check('a plain GET on the socket route is refused', plain?.status === 426, `status=${plain?.status}`)

  const badCode = await new Promise((resolve) => {
    const socket = new WebSocket(`${ORIGIN.replace(/^http/, 'ws')}/ws?code=${encodeURIComponent('no good')}`)
    socket.addEventListener('open', () => resolve('accepted'))
    socket.addEventListener('error', () => resolve('refused'))
    socket.addEventListener('close', () => resolve('refused'))
    setTimeout(() => resolve('nothing happened'), 2000)
  })
  check('a malformed room code is refused', badCode === 'refused', badCode)

  console.log(`\n${checks - failures}/${checks} checks passed`)
  process.exit(failures === 0 ? 0 : 1)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
