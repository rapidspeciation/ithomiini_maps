<script setup>
import { computed, onUnmounted, ref, watch } from 'vue'
import { CloudOff } from 'lucide-vue-next'
import { isRemoteUrl, online } from '../utils/connectivity'
import { notifyTierFailed, notifyTierLoaded } from '../utils/imageProxy'

const props = defineProps({
  candidates: {
    type: Array,
    default: () => [],
  },
  alt: {
    type: String,
    default: '',
  },
  loading: {
    type: String,
    default: 'lazy',
  },
})

const emit = defineEmits(['load', 'error'])

const currentUrl = ref('')
let hasLoadedCurrent = false
let loadAttempt = 0
let fallbackTimer = null
let activeProbes = []

const normalizedCandidates = computed(() => {
  const seen = new Set()
  return props.candidates.filter(url => {
    if (!url || seen.has(url) || (!online.value && isRemoteUrl(url))) return false
    seen.add(url)
    return true
  })
})

function clearFallbackTimer() {
  if (fallbackTimer) {
    clearTimeout(fallbackTimer)
    fallbackTimer = null
  }
}

function clearActiveProbes() {
  activeProbes.forEach(img => {
    img.onload = null
    img.onerror = null
    img.src = ''
  })
  activeProbes = []
}

function probeFallbacks(attemptId) {
  const remaining = normalizedCandidates.value.filter(url => url !== currentUrl.value)
  if (remaining.length === 0) return

  clearActiveProbes()
  let settled = false
  remaining.forEach(url => {
    const img = new Image()
    activeProbes.push(img)
    img.referrerPolicy = 'no-referrer'
    img.onload = () => {
      if (settled || attemptId !== loadAttempt) return
      settled = true
      clearActiveProbes()
      // Speculative race win (slow network, NOT an explicit HTTP error): switch to the
      // faster candidate without calling notifyTierFailed on the pending primary URL so
      // a slow or deferred thumbnail never blacklists its specimen's R2 ROI.
      currentUrl.value = url
    }
    img.onerror = () => notifyTierFailed(url)
    img.src = url
  })
}

function scheduleFallbackProbe(attemptId) {
  clearFallbackTimer()
  // Never start speculative 3s stall-race probes on offscreen `loading="lazy"` images:
  // browsers defer requesting them until near-viewport, so a timer at mount would fire
  // eager fallback requests before the primary image was even requested.
  if (props.loading === 'lazy' || normalizedCandidates.value.length < 2) return
  fallbackTimer = setTimeout(() => probeFallbacks(attemptId), 3000)
}

function startLoad() {
  if (!online.value && hasLoadedCurrent && !normalizedCandidates.value.length) return // keep a photo already shown
  const nextPrimary = normalizedCandidates.value[0] || ''
  if (nextPrimary && nextPrimary === currentUrl.value && hasLoadedCurrent) {
    return
  }
  loadAttempt += 1
  hasLoadedCurrent = false
  clearFallbackTimer()
  clearActiveProbes()
  currentUrl.value = nextPrimary
  scheduleFallbackProbe(loadAttempt)
}

function onLoad(event) {
  hasLoadedCurrent = true
  clearFallbackTimer()
  clearActiveProbes()
  notifyTierLoaded(event?.target?.currentSrc || currentUrl.value)
  emit('load', event)
}

function onError(event) {
  notifyTierFailed(currentUrl.value)
  const idx = normalizedCandidates.value.indexOf(currentUrl.value)
  const nextUrl = normalizedCandidates.value[idx + 1]
  if (nextUrl) {
    currentUrl.value = nextUrl
    scheduleFallbackProbe(loadAttempt)
    return
  }
  clearFallbackTimer()
  clearActiveProbes()
  emit('error', event)
}

watch(normalizedCandidates, startLoad, { immediate: true })

onUnmounted(() => {
  loadAttempt += 1
  clearFallbackTimer()
  clearActiveProbes()
})
</script>

<template>
  <img
    v-if="currentUrl"
    :src="currentUrl"
    :alt="alt"
    :loading="loading"
    decoding="async"
    referrerpolicy="no-referrer"
    @load="onLoad"
    @error="onError"
  />
  <span v-else-if="!online" class="photo-offline" role="img" :aria-label="`${alt ? `${alt}: ` : ''}photo needs a connection`" title="Photo needs a connection">
    <CloudOff :size="22" aria-hidden="true" />
  </span>
</template>

<style scoped>
.photo-offline { display: grid; place-items: center; min-height: 32px; color: var(--color-text-secondary); background: var(--color-bg-hover); }
</style>
