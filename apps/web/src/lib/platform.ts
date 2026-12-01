/**
 * PLAN §20.4 `safari`, RULES J6, §28.26.
 *
 * Safari is out of v1 because Service Worker media streaming is unreliable
 * there (§10.5, §25), so the page has to say that instead of getting as far as
 * the player and failing with no explanation.
 *
 * The gate is on the engine, not the badge: every browser on iOS runs WebKit —
 * Chrome, Firefox and Edge there are wrappers around the same engine. That is
 * what the engine can promise, and it is why the copy names the seat that works
 * rather than the icon the visitor happened to tap.
 *
 * §28.26: the owner's phone is an iPhone with Chrome, and refusing the browser
 * someone has installed reads as a bug. So an iOS browser that is *not* Safari
 * is let in with a notice instead of being turned away: the app was never tried
 * on it either way, and the difference between "we have not proved this" and
 * "this cannot work" is worth saying plainly.
 */
export type BrowserSupport =
  /** Not WebKit, and not a browser the app was never tried on: just load it. */
  | 'ok'
  /** WebKit on iOS behind a non-Safari icon: allowed, with §28.26's notice. */
  | 'untested'
  /** §20.4 `safari`: the page says so in place of the app. */
  | 'blocked'

function isIos(): boolean {
  const ua = navigator.userAgent
  if (/iPad|iPhone|iPod/.test(ua)) return true
  // iPadOS 13 and later report a desktop Safari agent.
  return navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1
}

export function browserSupport(): BrowserSupport {
  const ua = navigator.userAgent
  const ios = isIos()
  if (!ios) {
    // Desktop Safari: it is the only engine that carries "Safari" without also
    // naming a Chromium or Firefox build.
    return /Safari/.test(ua) && !/Chrome|Chromium|CriOS|Edg|OPR|Firefox|FxiOS/.test(ua) ? 'blocked' : 'ok'
  }
  // CriOS, FxiOS, EdgiOS and OPiOS are the iOS builds of Chrome, Firefox, Edge
  // and Opera; Safari carries none of them.
  return /CriOS|FxiOS|EdgiOS|OPiOS/.test(ua) ? 'untested' : 'blocked'
}
