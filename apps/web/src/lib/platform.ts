/**
 * PLAN §20.4 `safari`, RULES J6.
 *
 * Safari is out of v1 because Service Worker media streaming is unreliable
 * there (§10.5, §25), so the page has to say that instead of getting as far as
 * the player and failing with no explanation.
 *
 * The gate is on the engine, not the badge: every browser on iOS runs WebKit —
 * Chrome, Firefox and Edge there are wrappers around the same engine — so an
 * iPhone is the same gap whichever icon opened it. iPadOS 13 and later report a
 * desktop Safari agent, which is why the touch check is there too.
 */
export function unsupportedBrowser(): boolean {
  const ua = navigator.userAgent
  if (/iPad|iPhone|iPod/.test(ua)) return true
  if (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1) return true
  // Desktop Safari: it is the only engine that carries "Safari" without also
  // naming a Chromium or Firefox build.
  return /Safari/.test(ua) && !/Chrome|Chromium|CriOS|Edg|OPR|Firefox|FxiOS/.test(ua)
}
