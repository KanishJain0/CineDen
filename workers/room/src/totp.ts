/**
 * Six-digit codes (RFC 6238, PLAN §28.36).
 *
 * The code box in the relay panel is the owner's key to the relay: a person
 * holding the shared secret, in an authenticator app, can compute the right six
 * digits for the current thirty-second step, and nobody else can. There is no
 * call to Google and no account to link — an authenticator app is a calculator
 * with a saved number, and this is the same arithmetic run in the Worker.
 *
 * Two rules make it usable rather than brittle: a clock that is a step out
 * still works (`DRIFT`), and every secret is tried, so a rotation can hand out
 * a new device before the old one stops working.
 */

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
const STEP_SECONDS = 30
/** One step either side: thirty seconds of clock error, in both directions. */
const DRIFT = 1

/** Base32, the form every authenticator app shows as its "setup key". */
export function decodeBase32(text: string): Uint8Array {
  const clean = text.replace(/[\s-]/g, '').toUpperCase().replace(/=+$/, '')
  const bytes: number[] = []
  let bits = 0
  let value = 0
  for (const character of clean) {
    const index = ALPHABET.indexOf(character)
    if (index < 0) continue
    value = (value << 5) | index
    bits += 5
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff)
      bits -= 8
    }
  }
  return new Uint8Array(bytes)
}

async function codeAt(secret: Uint8Array, counter: number): Promise<string> {
  const key = await crypto.subtle.importKey('raw', secret, { name: 'HMAC', hash: 'SHA-1' }, false, ['sign'])
  const message = new Uint8Array(8)
  // Big-endian 64-bit counter. The high word stays zero for every date this
  // service will see, so only the low word is written.
  new DataView(message.buffer).setUint32(4, counter >>> 0)
  const digest = new Uint8Array(await crypto.subtle.sign('HMAC', key, message))
  const offset = (digest[digest.length - 1] ?? 0) & 0x0f
  // Dynamic truncation (RFC 4226 §5.4): the low nibble of the last byte names
  // where the four-byte number starts.
  const binary =
    (((digest[offset] ?? 0) & 0x7f) << 24) |
    ((digest[offset + 1] ?? 0) << 16) |
    ((digest[offset + 2] ?? 0) << 8) |
    (digest[offset + 3] ?? 0)
  return String(binary % 1_000_000).padStart(6, '0')
}

/**
 * Whether `code` is the six digits for `secret` right now, allowing one step
 * of clock drift. A wrong-length code is a no before any arithmetic.
 */
export async function verifyTotp(secret: string, code: string, at = Date.now()): Promise<boolean> {
  const digits = code.replace(/\D/g, '')
  if (digits.length !== 6) return false
  const key = decodeBase32(secret)
  if (key.length === 0) return false
  const counter = Math.floor(at / 1000 / STEP_SECONDS)
  for (let step = -DRIFT; step <= DRIFT; step += 1) {
    if ((await codeAt(key, counter + step)) === digits) return true
  }
  return false
}
