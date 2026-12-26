import { readGzipPayload } from './gzipPayload'
import { parseWbin, WbinTable } from './wbinDecode'

const IDLE_MS = 10_000
let starting = null
let idleTimer
let lastId = 0
let decodeChain = Promise.resolve()

/** Start the decoder thread. Resolves to null where it cannot run (tests, old browsers, blocked script). */
function startWorker() {
  if (typeof Worker === 'undefined') return Promise.resolve(null)
  return new Promise(resolve => {
    let worker
    try {
      worker = new Worker(new URL('../workers/wbinWorker.js', import.meta.url), { type: 'module' })
    } catch {
      resolve(null)
      return
    }
    const jobs = new Map()
    const fail = message => {
      starting = null
      clearTimeout(idleTimer)
      worker.terminate()
      for (const job of jobs.values()) job.reject(new Error(message))
      jobs.clear()
      resolve(null)
    }
    worker.onerror = event => fail(event?.message || 'The record decoder stopped')
    worker.onmessageerror = () => fail('The record decoder returned an unreadable message')
    worker.onmessage = ({ data }) => {
      if (data.ready) {
        resolve({ worker, jobs })
        return
      }
      const job = jobs.get(data.id)
      jobs.delete(data.id)
      if (data.error) job?.reject(new Error(data.error))
      else job?.resolve(data.parsed)
      // The thread's memory goes back once a batch of files is done.
      if (!jobs.size) {
        clearTimeout(idleTimer)
        idleTimer = setTimeout(() => {
          if (jobs.size) return
          starting = null
          worker.terminate()
        }, IDLE_MS)
      }
    }
  })
}

async function parseOne(payload) {
  const thread = await (starting ??= startWorker())
  if (!thread) return parseWbin(await readGzipPayload(payload))
  clearTimeout(idleTimer)
  return new Promise((resolve, reject) => {
    const id = ++lastId
    thread.jobs.set(id, { resolve, reject })
    thread.worker.postMessage({ id, payload }, [payload])
  })
}

/** Serialize decodes one file at a time so multi-chunk loads never inflate several .wbin.gz buffers in RAM at once. */
function parse(payload) {
  const task = decodeChain.then(() => parseOne(payload), () => parseOne(payload))
  decodeChain = task.then(() => undefined, () => undefined)
  return task
}

/**
 * Decode a downloaded `.wbin.gz` file off the main thread. `payload` is handed over: do not use it afterwards.
 * @param {ArrayBuffer} payload
 * @param {{ source?: string }} [options]
 * @returns {Promise<WbinTable>}
 */
export async function decodeWbinPayload(payload, options) {
  return new WbinTable(await parse(payload), options)
}
