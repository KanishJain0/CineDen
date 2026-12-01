/**
 * The two pieces both two-window evidence scripts need: the companion's pairing
 * value, and one Chrome window driven over the DevTools protocol.
 *
 * Playback needs a real, unobstructed window — a hidden tab has its timers and
 * its animations frozen (§28.4) — so every script launches Chrome with its own
 * profile. No synthetic input ever touches the machine: clicks and typing go
 * through `Runtime.evaluate`.
 */

import { spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

export const SITE = (process.env.CINEDEN_SITE ?? 'http://127.0.0.1:5173').replace(/\/$/, '')
const CHROME = process.env.CINEDEN_CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe'

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** The `pair=` fragment the companion prints, from the env or from its log. */
export async function pairValue() {
  if (process.env.CINEDEN_PAIR) return process.env.CINEDEN_PAIR.trim()
  const log = process.env.CINEDEN_COMPANION_LOG ?? 'companion.log'
  const text = await readFile(log, 'utf8').catch(() => '')
  const match = /#pair=([^\s&]+)/.exec(text)
  if (!match?.[1]) {
    throw new Error('no pairing token: set CINEDEN_PAIR=<port>.<token> (the companion prints it) or CINEDEN_COMPANION_LOG')
  }
  return match[1]
}

/**
 * One Chrome window, and the DevTools connection into it.
 *
 * `extraFlags` are for the measurement itself, not the product: a script that
 * needs a microphone it does not have to ask a person for adds the fake capture
 * device here (§22.4).
 */
export async function window(name, port, url, x, profileRoot, extraFlags = [], initScript = null) {
  const child = spawn(
    CHROME,
    [
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${join(profileRoot, name)}`,
      `--window-position=${x},0`,
      '--window-size=960,760',
      '--no-first-run',
      '--no-default-browser-check',
      // A window the compositor considers occluded is a window whose timers and
      // animations freeze (§28.4); it would break the measurement, not the app.
      '--disable-background-timer-throttling',
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      '--disable-features=CalculateNativeWinOcclusion',
      // §28.4: the host starts the movie from a click, but the viewer starts
      // playing from a socket message, which no click authorises.
      '--autoplay-policy=no-user-gesture-required',
      ...extraFlags,
      `--app=${url}`,
    ],
    { stdio: 'ignore' },
  )

  let target = null
  for (let attempt = 0; attempt < 100 && !target; attempt += 1) {
    await sleep(200)
    const list = await fetch(`http://127.0.0.1:${port}/json/list`)
      .then((response) => response.json())
      .catch(() => [])
    target = list.find((entry) => entry.type === 'page' && entry.url.startsWith(SITE)) ?? null
  }
  if (!target) throw new Error(`${name}: Chrome did not open a page at ${SITE}`)

  const socket = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', () => resolve())
    socket.addEventListener('error', () => reject(new Error(`${name}: devtools socket refused`)))
  })

  let next = 0
  const pending = new Map()
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(event.data)
    const waiter = message.id === undefined ? undefined : pending.get(message.id)
    if (!waiter) return
    pending.delete(message.id)
    waiter(message)
  })

  // A click that navigates can take the page out from under an evaluation
  // before its answer arrives; a bounded wait keeps that from hanging the run.
  const send = (method, params = {}) => {
    next += 1
    const id = next
    socket.send(JSON.stringify({ id, method, params }))
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (pending.delete(id)) resolve({})
      }, 15_000)
      pending.set(id, (message) => {
        clearTimeout(timer)
        resolve(message)
      })
    })
  }

  // Runs in every document this tab loads. An `evaluate` sets globals in the
  // current document only, and a navigation the page makes itself — the pairing
  // screen hands over to the lobby with a full load — would drop them.
  if (initScript) await send('Page.addScriptToEvaluateOnNewDocument', { source: initScript })

  const evaluateOnce = async (expression) => {
    const answer = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (answer.error) throw new Error(`${name}: ${answer.error.message}`)
    if (answer.result?.exceptionDetails) {
      throw new Error(`${name}: ${answer.result.exceptionDetails.exception?.description ?? 'evaluation threw'}`)
    }
    return answer.result?.result?.value
  }

  // A page that is still loading, or one that is navigating because a click
  // told it to, has no execution context for a moment; that is not a failure.
  const evaluate = async (expression) => {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await evaluateOnce(expression)
      } catch (error) {
        if (attempt >= 12 || !/execution context|Cannot find context/i.test(error.message)) throw error
        await sleep(200)
      }
    }
  }

  /** Polls until `expression` is truthy, or gives up with null. */
  const until = async (expression, timeoutMs = 20_000) => {
    const started = Date.now()
    while (Date.now() - started < timeoutMs) {
      try {
        const value = await evaluate(expression)
        if (value) return value
      } catch {
        // A navigation in flight, a torn-down context: try again.
      }
      await sleep(150)
    }
    return null
  }

  const setField = (selector, value) =>
    evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)})
      if (!el) return 'missing'
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(value)})
      el.dispatchEvent(new Event('input', { bubbles: true }))
      return 'set'
    })()`)

  const click = (text) =>
    evaluate(`(() => {
      const button = [...document.querySelectorAll('button')].find((el) => el.textContent.trim().startsWith(${JSON.stringify(text)}))
      if (!button) return 'missing'
      if (button.disabled) return 'disabled'
      button.click()
      return 'clicked'
    })()`)

  const clickSelector = (selector) =>
    evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)})
      if (!el) return 'missing'
      if (el.disabled) return 'disabled'
      el.click()
      return 'clicked'
    })()`)

  const text = () => evaluate('document.body.innerText')

  const close = async () => {
    socket.close()
    child.kill()
  }

  // Nothing can be evaluated until the new tab has a document.
  await until('document.readyState', 20_000)

  return { name, send, evaluate, until, setField, click, clickSelector, text, close }
}
