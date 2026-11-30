/**
 * The site's Worker: static assets only (PLAN §28.19).
 *
 * The app routes on the client, so an invite link is a real URL — `/join/K7M2QF`
 * — that no file matches. A browser asking for one wants the app, not a 404, so
 * a navigation that misses falls back to `index.html`; anything else (a script,
 * an image, a fetch) keeps its honest 404.
 */
export default {
  async fetch(request, env) {
    const response = await env.ASSETS.fetch(request)
    if (response.status !== 404) return response
    if (request.method !== 'GET' && request.method !== 'HEAD') return response
    if (!(request.headers.get('Accept') ?? '').includes('text/html')) return response
    const index = new URL('/', request.url)
    return env.ASSETS.fetch(new Request(index, request))
  },
}
