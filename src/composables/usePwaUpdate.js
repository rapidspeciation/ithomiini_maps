import { ref } from 'vue'

// One registration for the app.
const updateReady = ref(false)
let waiting = null
let applying = false
let started = false

function offer(worker) {
  waiting = worker
  updateReady.value = true
}

/** Registers the service worker that keeps the app usable offline. Only in a build: sw.js has no file list in dev. */
export async function registerServiceWorker({ enabled = import.meta.env.PROD } = {}) {
  if (started || !enabled || !window.isSecureContext || !('serviceWorker' in navigator)) return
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
  try {
    const registration = await serviceWorker.register(`${base}sw.js`, { scope: base })
    if (registration.waiting && serviceWorker.controller) offer(registration.waiting)
    registration.addEventListener('updatefound', () => {
      const worker = registration.installing
      worker?.addEventListener('statechange', () => {
        if (worker.state === 'installed' && serviceWorker.controller) offer(worker)
      })
    })
  } catch {
    started = false // the app works without it, only not offline
  }
}

/** Switches to the new version and reloads once it is in charge. */
export function applyUpdate() {
  if (!waiting) return window.location.reload()
  applying = true
  waiting.postMessage({ type: 'SKIP_WAITING' })
}

export const usePwaUpdate = () => ({ updateReady, applyUpdate, dismissUpdate: () => { updateReady.value = false } })
