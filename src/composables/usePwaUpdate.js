import { ref, watch } from 'vue'
import { isOffline } from '../utils/connectivity'

// One registration for the app.
const updateReady = ref(false)
let waiting = null
let applying = false
let started = false

const supported = () => window.isSecureContext && 'serviceWorker' in navigator

/** Whether the app itself opens without a connection: 'ready', 'preparing' or 'unavailable'. */
export const shellStatus = ref(typeof window !== 'undefined' && supported() ? 'preparing' : 'unavailable')

/** Ready means a worker in charge and its files still in the browser's storage; a worker installs all of them or none. */
export async function checkShell() {
  if (!supported() || typeof caches === 'undefined') return
  try {
    const registration = await navigator.serviceWorker.getRegistration(import.meta.env.BASE_URL)
    if (!registration?.active) return
    shellStatus.value = await caches.match(`${import.meta.env.BASE_URL}index.html`) ? 'ready' : 'unavailable'
  } catch { shellStatus.value = 'unavailable' }
}

function offer(worker) {
  waiting = worker
  updateReady.value = true
}

// Part of the app that this tab still needed is gone from the server: only the new version has it.
if (typeof window !== 'undefined') {
  window.addEventListener('vite:preloadError', () => { if (!isOffline()) offer(waiting) })
}

/** Registers the service worker that keeps the app usable offline. Only in a build: sw.js has no file list in dev. */
export async function registerServiceWorker({ enabled = import.meta.env.PROD } = {}) {
  if (!enabled) shellStatus.value = 'unavailable'
  if (started || !enabled || !supported()) return
  started = true
  const { serviceWorker } = navigator
  const base = import.meta.env.BASE_URL
  let controlled = Boolean(serviceWorker.controller)
  serviceWorker.addEventListener('controllerchange', () => {
    const first = !controlled
    controlled = true
    if (first) return
    // Another tab took the update: this one keeps its place and offers the reload.
    if (!applying) return offer(null)
    applying = false
    window.location.reload()
  })
  serviceWorker.ready?.then(checkShell)
  try {
    const registration = await serviceWorker.register(`${base}sw.js`, { scope: base })
    if (registration.waiting && serviceWorker.controller) offer(registration.waiting)
    const follow = worker => worker?.addEventListener('statechange', () => {
      if (worker.state === 'installed' && serviceWorker.controller) offer(worker)
      if (worker.state === 'redundant' && !registration.active) shellStatus.value = 'unavailable'
    })
    follow(registration.installing)
    registration.addEventListener('updatefound', () => {
      if (!registration.active) shellStatus.value = 'preparing'
      follow(registration.installing)
    })
  } catch {
    started = false // the app works without it, only not offline
    await checkShell()
    if (shellStatus.value !== 'ready') shellStatus.value = 'unavailable'
  }
}

/** Registers once the page and its first records are here, or `patience` ms after the page if they never settle. */
export function registerAfterStartup(dataset, { patience = 10000, register = registerServiceWorker } = {}) {
  const begin = () => {
    let stop = null
    const go = () => {
      clearTimeout(timer)
      stop?.()
      register()
    }
    const timer = setTimeout(go, patience)
    // After the other watchers: a link's own sources start loading once the first records are here.
    stop = watch(() => !dataset.loading && !dataset.sourceLoading.size, settled => { if (settled) go() }, { flush: 'post' })
    if (!dataset.loading && !dataset.sourceLoading.size) go()
  }
  if (document.readyState === 'complete') begin()
  else window.addEventListener('load', begin, { once: true })
}

/** Switches to the new version and reloads once it is in charge. */
export function applyUpdate() {
  if (!waiting) return window.location.reload()
  applying = true
  waiting.postMessage({ type: 'SKIP_WAITING' })
}

export const usePwaUpdate = () => ({ updateReady, applyUpdate, dismissUpdate: () => { updateReady.value = false } })
