import { gunzipSync } from 'fflate'

const isGzip = bytes => bytes.length > 2 && bytes[0] === 0x1f && bytes[1] === 0x8b

async function gunzip(bytes) {
  if (typeof DecompressionStream === 'undefined') return gunzipSync(bytes)
  const { readable, writable } = new DecompressionStream('gzip')
  const writer = writable.getWriter()
  // A damaged file rejects both ends; the reader's error is the one reported.
  writer.write(bytes).then(() => writer.close()).catch(() => {})
  const reader = readable.getReader()
  const parts = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    parts.push(value)
    size += value.length
  }
  const out = new Uint8Array(size)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

/**
 * The uncompressed bytes of a downloaded `.gz` file. GitHub Pages sends these files as they are, while Vite's
 * servers label them `Content-Encoding: gzip` and the browser unpacks them first, so the first bytes decide.
 * @param {ArrayBuffer | Uint8Array} payload
 * @returns {Promise<Uint8Array>}
 */
export async function readGzipPayload(payload) {
  const bytes = payload instanceof Uint8Array ? payload : new Uint8Array(payload)
  if (!isGzip(bytes)) return bytes
  const out = await gunzip(bytes)
  // The last four bytes hold the uncompressed size: a partial download must not pass as complete.
  const size = new DataView(bytes.buffer, bytes.byteOffset + bytes.length - 4, 4).getUint32(0, true)
  if (out.length !== size) throw new Error('Incomplete gzip data')
  return out
}

/** A gzipped JSON file (offline packs, basemaps), parsed. */
export async function readGzipJson(payload) {
  return JSON.parse(new TextDecoder().decode(await readGzipPayload(payload)))
}
