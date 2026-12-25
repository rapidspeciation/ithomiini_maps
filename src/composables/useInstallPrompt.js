import { computed, ref, shallowRef } from 'vue'

const detectStandalone = () => typeof window !== 'undefined' &&
  Boolean(window.matchMedia?.('(display-mode: standalone)')?.matches || window.navigator.standalone)

/** Safari on iPhone and iPad, the only browser there whose share sheet is described in IosInstallSheet.vue. */
export function detectIosSafari({ userAgent = '', platform = '', maxTouchPoints = 0 } = globalThis.navigator ?? {}) {
  const ios = /iPad|iPhone|iPod/.test(userAgent) || (platform === 'MacIntel' && maxTouchPoints > 1)
  return ios && /Safari/.test(userAgent) && !/CriOS|FxiOS|EdgiOS|OPiOS|OPT\/|DuckDuckGo|GSA\//.test(userAgent)
}

// The browser fires beforeinstallprompt once, possibly before any button exists, so one listener serves them all.
const deferredPrompt = shallowRef(null)
const isStandalone = ref(detectStandalone())
const isIosSafari = ref(detectIosSafari())
const showIosSheet = ref(false)
const canPromptNative = computed(() => deferredPrompt.value !== null)
const canInstall = computed(() => !isStandalone.value && (canPromptNative.value || isIosSafari.value))

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault() // no browser banner: only our button asks
    deferredPrompt.value = event
  })
  window.addEventListener('appinstalled', () => {
    isStandalone.value = true
    deferredPrompt.value = null
    showIosSheet.value = false
  })
}

/** Runs on a press only. */
async function install() {
  if (!canInstall.value) return 'unavailable'
  const prompt = deferredPrompt.value
  if (!prompt) {
    showIosSheet.value = true
    return 'ios-sheet'
  }
  deferredPrompt.value = null // a prompt event works once
  await prompt.prompt()
  const { outcome } = await prompt.userChoice
  return outcome
}

export const useInstallPrompt = () => ({ isStandalone, isIosSafari, canPromptNative, canInstall, showIosSheet, install })
