/**
 * `bulk` carries raw bytes, `ctrl` carries JSON (PLAN §9.4). Every bulk frame is
 * [uint32 little-endian request id][payload of at most CHUNK_SIZE bytes], so up
 * to four range requests can interleave on one ordered channel.
 */

export function packFrame(id: number, payload: Uint8Array): ArrayBuffer {
  const frame = new Uint8Array(4 + payload.byteLength)
  new DataView(frame.buffer).setUint32(0, id, true)
  frame.set(payload, 4)
  return frame.buffer
}

export function unpackFrame(buffer: ArrayBuffer): { id: number; payload: Uint8Array } {
  const id = new DataView(buffer).getUint32(0, true)
  return { id, payload: new Uint8Array(buffer, 4) }
}
