import { ref } from 'vue'

/** False only when the browser is sure there is no connection. */
export const isOffline = () => typeof navigator !== 'undefined' && navigator.onLine === false

/** Reactive counterpart, shared by the whole app. */
export const online = ref(!isOffline())

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => { online.value = true })
  window.addEventListener('offline', () => { online.value = false })
}

/** A file that is not on this device while offline: asking for it would only fail. */
export class OfflineError extends Error {
  constructor(what = 'This') {
    super(`${what} needs a connection`)
    this.name = 'OfflineError'
  }
}

const PACKS_CACHE = 'wings-atlas-packs-v1'
const SHELL_PREFIX = 'wings-atlas-shell-'
const MATCH_OPTS = { ignoreSearch: true, ignoreVary: true }

async function matchOfflineCache(url) {
  if (typeof caches === 'undefined') return null
  if (typeof caches.keys !== 'function' || typeof caches.open !== 'function') {
    return caches.match(url, MATCH_OPTS)
  }
  const names = await caches.keys()
  if (names.includes(PACKS_CACHE)) {
    const hit = await (await caches.open(PACKS_CACHE)).match(url, MATCH_OPTS)
    if (hit) return hit
  }
  const shells = names.filter(name => name.startsWith(SHELL_PREFIX))
  if (shells.length > 1) {
    const base = typeof import.meta !== 'undefined' && import.meta.env?.BASE_URL ? import.meta.env.BASE_URL : './'
    const markerUrl = typeof location !== 'undefined' && /^https?:/i.test(location.origin)
      ? new URL(`${base}__activated__`, location.origin).href
      : './__activated__'
    const timed = await Promise.all(shells.map(async name => {
      const cache = await caches.open(name)
      const mark = (await cache.match(markerUrl)) || (await cache.match('./__activated__'))
      return { cache, time: mark ? Number(await mark.text()) : 0 }
    }))
    timed.sort((a, b) => b.time - a.time)
    for (const { cache } of timed) {
      const hit = await cache.match(url, MATCH_OPTS)
      if (hit) return hit
    }
  }
  return caches.match(url, MATCH_OPTS)
}

/**
 * `fetch` for the site's own files. Offline it reads this device's caches itself and rejects with an OfflineError when the
 * file is not there, so a missing file never becomes a failed request.
 * @param {string} url
 * @param {RequestInit & { what?: string }} [options] `what` names the file for the visitor
 * @returns {Promise<Response>}
 */
export async function fetchLocal(url, { what, ...init } = {}) {
  if (!isOffline()) return Object.keys(init).length ? fetch(url, init) : fetch(url)
  const cached = await matchOfflineCache(url)
  init.signal?.throwIfAborted()
  if (!cached) throw new OfflineError(what)
  return cached
}

/** True for a picture that has to come from another site. */
export const isRemoteUrl = url => /^https?:/i.test(url || '') &&
  (typeof location === 'undefined' || !url.startsWith(`${location.origin}/`))
