import { readPair, type Pair } from '@/engine/pair'
import { describe } from '@/engine/loopback'

/**
 * The companion app opens the site at `/#pair=<port>.<token>…` (PLAN §6.4).
 * The fragment never reaches a server, and the parsed pair stays in memory for
 * the tab's lifetime so client-side navigation does not lose it.
 */
let cached: Pair | null | undefined
let failure: string | null = null
/** The fragment the tab was launched with, kept because navigation drops it. */
let fragment = ''

function read(): Pair | null {
  fragment = location.hash.replace(/^#/, '')
  try {
    cached = readPair(location.hash)
    failure = null
  } catch (error) {
    cached = null
    failure = describe(error)
  }
  return cached
}

// Read at import time: client-side navigation replaces the URL and can drop the
// fragment before a page gets around to asking for it.
read()

export function pairing(): { pair: Pair | null; error: string | null } {
  if (cached === undefined) read()
  return { pair: cached ?? null, error: failure }
}

/**
 * The launch fragment, for a page that has to write the pairing into its own
 * URL: `/new` keeps the pair in memory, but the address bar no longer has it.
 * §21.3: a host's room fragment also carries `host=1`, which is not part of
 * the pairing and must not travel to the next room URL.
 */
export function launchFragment() {
  return fragment
    .split('&')
    .filter((part) => part && part !== 'host=1')
    .join('&')
}

/**
 * §21.3: the landing URL used when a newer build is applied after a room ends.
 * The full page load forgets the in-memory pairing, so the pairing fragment
 * goes back into the URL; without it the host page would say the companion
 * is not running.
 */
export function freshLanding() {
  const hash = launchFragment()
  return hash ? `/#${hash}` : '/'
}

/**
 * "Check again" re-reads the fragment, but only while it still carries a pair:
 * client-side navigation leaves the URL without one, and that must not discard
 * a pairing the tab already has.
 */
export function recheckPairing() {
  if (location.hash.includes('pair=')) {
    cached = undefined
    failure = null
  }
  return pairing()
}
