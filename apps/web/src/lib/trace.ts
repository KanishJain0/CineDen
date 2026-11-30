/**
 * Temporary: a small ring of engine events that the evidence scripts read back
 * through `window.__cinedenTrace` to explain a playback drop. Not product code.
 */
export function trace(line: string): void {
  const w = window as unknown as { __cinedenTrace?: string[] }
  const list = (w.__cinedenTrace ??= [])
  list.push(`${Date.now()} ${line}`)
  if (list.length > 200) list.shift()
}
