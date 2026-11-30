/**
 * TURN credentials (PLAN §10.1, §10.4).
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
 * A deployment with none of this configured answers 204 and the tab connects
 * with STUN alone, which is what the site did before this existed.
 */

export type TurnEnv = {
  /** `stun:…,turn:…,turns:…` — the account's ICE URLs (PLAN §10.1). */
  TURN_URLS?: string
  /** Worker secrets: the credential the account issued. */
  TURN_USERNAME?: string
  TURN_CREDENTIAL?: string
}

type IceServer = { urls: string; username?: string; credential?: string }

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'accept',
}

/**
 * The list a tab is given, or an empty one. STUN needs no account; every TURN
 * entry needs both halves of the credential, and a half-configured deployment is
 * no relay at all rather than a list the browser would silently ignore.
 */
export function turnServers(env: TurnEnv): Response {
  const servers = parse(env)
  // 204, not an error: the tab uses STUN and says nothing about it (§20).
  if (servers.length === 0) {
    return new Response(null, { status: 204, headers: { ...CORS, 'Cache-Control': 'no-store' } })
  }
  return Response.json(servers, { headers: { ...CORS, 'Cache-Control': 'public, max-age=3600' } })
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
