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

/**
 * `fetch` for the site's own files. Offline it reads this device's caches itself and rejects with an OfflineError when the
 * file is not there, so a missing file never becomes a failed request.
 * @param {string} url
 * @param {RequestInit & { what?: string }} [options] `what` names the file for the visitor
 * @returns {Promise<Response>}
 */
export async function fetchLocal(url, { what, ...init } = {}) {
  if (!isOffline()) return Object.keys(init).length ? fetch(url, init) : fetch(url)
  const cached = typeof caches === 'undefined' ? null : await caches.match(url, { ignoreSearch: true, ignoreVary: true })
  init.signal?.throwIfAborted()
  if (!cached) throw new OfflineError(what)
  return cached
}

/** True for a picture that has to come from another site. */
export const isRemoteUrl = url => /^https?:/i.test(url || '') &&
  (typeof location === 'undefined' || !url.startsWith(`${location.origin}/`))
