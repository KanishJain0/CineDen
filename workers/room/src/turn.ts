/**
 * TURN credentials (PLAN §10.1, §10.4, §28.30).
 *
 * The relay is Metered's Open Relay on its free tier. The service hands a tab
 * the ICE servers and nothing else: the username and credential never sit in the
 * bundle, where anyone could lift them and spend the 20 GB/month on something
 * else (RULES C7 counts STUN/TURN as an allowed outbound call).
 *
 * Why this is configured rather than fetched. Metered's credential API lives on
 * the account's own host, and this account's host has an underscore in it
 * (`cine_den.metered.live`). A Worker's `fetch` to it comes back **530** from
 * Cloudflare's own edge, while the identical URL answers 200 from the machine
 * running `wrangler dev` (§28.21). A relay that only works when the caller is
 * not a Worker would be down exactly where it is needed, so the room service
 * carries the credential the account issued and serves that. Same account, same
 * relay, no third party on the path.
 *
 * Why it is gated. A route that answers any caller is a relay for the internet
 * on the account that pays for it: the credential is not per-tab, so whoever
 * receives it can relay anything through the same meter. `TURN_KEY` is therefore
 * a **Worker secret**, and a deployment without one answers 204 and a tab
 * connects with STUN alone. That is the public shape of this service: no key,
 * no relay, nothing to abuse. Local testing sets `TURN_KEY` in `.dev.vars` and
 * the tab sends it back (the page reads it from `VITE_TURN_KEY`); the deployed
 * bundle never contains it.
 */

export type TurnEnv = {
  /** `stun:…,turn:…,turns:…` — the account's ICE URLs (PLAN §10.1). */
  TURN_URLS?: string
  /** Worker secrets: the credential the account issued. */
  TURN_USERNAME?: string
  TURN_CREDENTIAL?: string
  /**
   * Worker secret: the key a caller must present. Unset means this deployment
   * has no relay at all, whatever else is configured (§28.30).
   */
  TURN_KEY?: string
}

type IceServer = { urls: string; username?: string; credential?: string }

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'accept, x-cineden-turn',
}

/**
 * The list a tab is given, or an empty one. STUN needs no account; every TURN
 * entry needs both halves of the credential, a key that matches, and a
 * half-configured deployment is no relay at all rather than a list the browser
 * would silently ignore.
 */
export function turnServers(env: TurnEnv, key: string | null): Response {
  const secret = (env.TURN_KEY ?? '').trim()
  // No key on this deployment: public shape, 204, STUN only. Checked before the
  // credential so a deployment cannot leak one by forgetting the other.
  if (secret === '') return noRelay()
  // Wrong key is not "forbidden" (which would confirm a relay exists): it is a
  // path this service does not have.
  if (!sameKey(secret, (key ?? '').trim())) return notFound()
  const servers = parse(env)
  // 204, not an error: the tab uses STUN and says nothing about it (§20).
  if (servers.length === 0) return noRelay()
  // Never cached at the edge: the answer is a credential, and a cache keyed by
  // URL would hand it to a caller that never had the key.
  return Response.json(servers, { headers: { ...CORS, 'Cache-Control': 'no-store' } })
}

function noRelay(): Response {
  return new Response(null, { status: 204, headers: { ...CORS, 'Cache-Control': 'no-store' } })
}

function notFound(): Response {
  return new Response('not found', { status: 404, headers: { ...CORS, 'Cache-Control': 'no-store' } })
}

/** Length and content both matter; the loop does not stop at the first mismatch. */
function sameKey(secret: string, offered: string): boolean {
  if (offered.length !== secret.length) return false
  let difference = 0
  for (let index = 0; index < secret.length; index += 1) {
    difference |= secret.charCodeAt(index) ^ offered.charCodeAt(index)
  }
  return difference === 0
}

function parse(env: TurnEnv): IceServer[] {
  const username = (env.TURN_USERNAME ?? '').trim()
  const credential = (env.TURN_CREDENTIAL ?? '').trim()
  const servers: IceServer[] = []

  for (const raw of (env.TURN_URLS ?? '').split(',')) {
    const urls = raw.trim()
    const scheme = urls.toLowerCase()
    // Nothing but the three ICE schemes, so a typo cannot become a request for
    // something else when the browser is handed this list.
    if (scheme.startsWith('stun:')) {
      servers.push({ urls })
      continue
    }
    if (!scheme.startsWith('turn:') && !scheme.startsWith('turns:')) continue
    if (!username || !credential) return []
    servers.push({ urls, username, credential })
  }

  return servers
}
