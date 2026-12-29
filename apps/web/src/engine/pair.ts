import { MIN_APP_PROTOCOL } from '@cineden/protocol'

/**
 * The companion app opens (or prints) `#pair=<port>.<token>&r=…&h=…&d=…`.
 * The fragment never reaches a server and is never logged (PLAN §6.4).
 */

export type ByteRange = { start: number; end: number }

export type Pair = {
  port: number
  token: string
  /** Ranges whose SHA-256 the companion computed straight off disk. */
  ranges: ByteRange[]
  hashes: string[]
}

export function readPair(hash: string): Pair {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash
  const params = new URLSearchParams(raw)
  const value = params.get('pair')
  if (!value) throw new Error('missing #pair=<port>.<token> in this URL')

  const dot = value.indexOf('.')
  if (dot <= 0) throw new Error('#pair must look like <port>.<token>')

  const port = Number(value.slice(0, dot))
  const token = value.slice(dot + 1)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('unreadable port in #pair')
  if (!/^[0-9a-f]{32}$/.test(token)) throw new Error('unreadable token in #pair')

  const ranges: ByteRange[] = (params.get('r') ?? '')
    .split(',')
    .filter((part) => part.length > 0)
    .map((part) => {
      const [start = '', end = ''] = part.split('-')
      return { start: Number(start), end: Number(end) }
    })

  const hashes = (params.get('h') ?? '')
    .split(',')
    .filter((part) => part.length > 0)
    .map((hex) => hex.toLowerCase())

  return { port, token, ranges, hashes }
}

export function companionBase(pair: Pair): string {
  return `http://127.0.0.1:${pair.port}/s/${pair.token}`
}

/** §21.4: a companion whose `/health` protocol is below the minimum is out of date. */
export function isAppOutdated(protocol: unknown): boolean {
  return typeof protocol === 'number' && protocol < MIN_APP_PROTOCOL
}
