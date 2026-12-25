import { readGzipPayload } from '../utils/gzipPayload'
import { parseWbin, wbinTransferables } from '../utils/wbinDecode'

// Unpacks one record file per message, so the map stays responsive while large sources load.
self.onmessage = async ({ data: { id, payload } }) => {
  try {
    const parsed = parseWbin(await readGzipPayload(payload))
    self.postMessage({ id, parsed }, wbinTransferables(parsed))
  } catch (error) {
    self.postMessage({ id, error: error?.message || String(error) })
  }
}
self.postMessage({ ready: true })
