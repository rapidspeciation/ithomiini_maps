<script setup>
// Full-viewport specimen photo lightbox opened by clicking/tapping the photo in ImageGallery.
// Snapshots fallback candidates on open (so mid-retry tier changes never skip candidates),
// shows a loading spinner and explicit error fallback if every source fails, and supports
// click-to-toggle 100% pixels with mouse drag pan, ColorChecker A/B toggle, open-original link,
// and Escape / backdrop close.
import { online } from '../utils/connectivity'
import { computed, nextTick, onUnmounted, ref, watch } from 'vue'
import PanzoomImport from '@panzoom/panzoom'
import { useWingFrame } from '../composables/useWingPhoto'
import { extractGoogleDriveFileId, getDirectImageUrl, getImageUrlCandidates, notifyTierFailed, notifyTierLoaded } from '../utils/imageProxy'
import { panzoomInteractionMode, SCALE_EPSILON } from '../utils/photoInteraction'
import SplitWingComposite from './SplitWingComposite.vue'
import WingPhoto from './WingPhoto.vue'

const createPanzoom = typeof PanzoomImport === 'function'
  ? PanzoomImport
  : (PanzoomImport?.default || globalThis.Panzoom)

const props = defineProps({
  open: { type: Boolean, default: false },
  src: { type: String, default: '' },
  originalUrl: { type: String, default: '' },
  alt: { type: String, default: '' },
  caption: { type: String, default: '' },
  boxes: { type: Array, default: () => [] },
  filterId: { type: String, default: null },
  canCalibrate: { type: Boolean, default: false },
  // Optional paired D/V support (enables Split | Dorsal | Ventral toggle inside lightbox)
  dorsal: { type: Object, default: null },
  ventral: { type: Object, default: null },
  dorsalBoxes: { type: Array, default: () => [] },
  ventralBoxes: { type: Array, default: () => [] },
  dorsalFilterId: { type: String, default: null },
  ventralFilterId: { type: String, default: null },
  canSplit: { type: Boolean, default: false },
  requiresMirror: { type: Boolean, default: false },
  initialView: { type: String, default: '' },
  canCalibratePair: { type: Boolean, default: false },
})

const emit = defineEmits(['close'])

const root = ref(null)
const closeBtn = ref(null)
const stage = ref(null)
const splitWrap = ref(null)
const full = ref(false)
const peekOriginal = ref(false)
const candidateSnapshot = ref([])
const triedUrls = new Set()
const activeSrc = ref('')
const isLoading = ref(false)
const loadError = ref(false)

const isPaired = computed(() => Boolean(props.dorsal?.image_url && props.ventral?.image_url))
const activeView = ref('single') // 'single' | 'split' | 'dorsal' | 'ventral'
const isSplitView = computed(() => isPaired.value && props.canSplit && activeView.value === 'split')

const showTray = ref(false)
// Never mirror full-tray photos (handwritten labels would reverse): show both unmirrored trays side-by-side.
const showMirroredTrayFallback = computed(() => isSplitView.value && showTray.value && props.requiresMirror)

// Locked Panzoom for Split view inside the lightbox (wheel, pinch, drag, +/-, reset)
let splitPanzoom = null
let splitPanzoomEl = null
let splitPanzoomAbort = null
const splitZoom = ref(1)
const splitPanned = ref(false)
const canResetSplitZoom = computed(() => Math.abs(splitZoom.value - 1) > SCALE_EPSILON || splitPanned.value)

function destroySplitPanzoom() {
  if (splitPanzoomAbort) {
    splitPanzoomAbort.abort()
    splitPanzoomAbort = null
  }
  if (splitPanzoom) {
    splitPanzoom.destroy()
    splitPanzoom = null
  }
  if (splitPanzoomEl) {
    splitPanzoomEl.style.transform = ''
    splitPanzoomEl.style.touchAction = ''
    splitPanzoomEl.style.cursor = ''
    splitPanzoomEl = null
  }
  splitZoom.value = 1
  splitPanned.value = false
}

function syncSplitInteraction(pz = splitPanzoom, scale = pz?.getScale?.() ?? splitZoom.value) {
  if (!pz) return
  const { disablePan, touchAction, cursor } = panzoomInteractionMode(scale, 1)
  pz.setOptions({ disablePan, touchAction, cursor })
  if (splitPanzoomEl) {
    splitPanzoomEl.style.touchAction = touchAction
    splitPanzoomEl.style.cursor = cursor
  }
}

function initSplitPanzoom() {
  destroySplitPanzoom()
  if (!props.open || !isSplitView.value || showMirroredTrayFallback.value || !createPanzoom) return
  const wrap = splitWrap.value
  const target = wrap?.querySelector('.split-panzoom-layer')
  if (!wrap || !target) return
  splitPanzoomEl = target
  const pz = createPanzoom(target, {
    maxScale: 8,
    minScale: 1,
    step: 0.25,
    contain: 'outside',
    cursor: 'default',
    disablePan: true,
    touchAction: 'manipulation',
  })
  splitPanzoom = pz
  const controller = new AbortController()
  splitPanzoomAbort = controller
  const { signal } = controller

  target.addEventListener('panzoomchange', (e) => {
    const scale = e.detail?.scale ?? pz.getScale()
    const x = Number(e.detail?.x ?? 0)
    const y = Number(e.detail?.y ?? 0)
    splitZoom.value = scale
    splitPanned.value = Math.abs(x) > 2 || Math.abs(y) > 2
    syncSplitInteraction(pz, scale)
  }, { signal })

  wrap.addEventListener('wheel', (e) => {
    e.preventDefault()
    const factor = e.ctrlKey ? 0.01 : 0.0025
    const current = pz.getScale()
    const next = Math.max(1, Math.min(8, current * Math.exp(-e.deltaY * factor)))
    pz.zoomToPoint(next, e, { animate: false })
  }, { passive: false, signal })

  syncSplitInteraction(pz, 1)
}

function zoomSplitBy(delta) {
  if (!splitPanzoom) initSplitPanzoom()
  if (!splitPanzoom) return
  const next = Math.max(1, Math.min(8, splitPanzoom.getScale() + delta))
  splitPanzoom.zoom(next, { animate: false })
  if (next <= 1 + SCALE_EPSILON) {
    splitPanzoom.reset({ animate: false })
    splitZoom.value = 1
    splitPanned.value = false
  } else {
    splitZoom.value = splitPanzoom.getScale()
  }
  syncSplitInteraction(splitPanzoom, splitZoom.value)
}

function resetSplitZoom() {
  if (!splitPanzoom) return
  splitPanzoom.reset({ animate: false })
  splitZoom.value = 1
  splitPanned.value = false
  syncSplitInteraction(splitPanzoom, 1)
}

watch(
  () => [props.open, isSplitView.value, showMirroredTrayFallback.value, props.dorsal?.image_url, props.ventral?.image_url],
  () => {
    if (props.open && isSplitView.value && !showMirroredTrayFallback.value) {
      nextTick(() => initSplitPanzoom())
    } else {
      destroySplitPanzoom()
    }
  },
  { flush: 'post' }
)

// Exit split immediately if delayed metadata disqualifies the pair as 'u'.
watch(() => props.canSplit, (eligible) => {
  if (!eligible && props.open && activeView.value === 'split' && isPaired.value) {
    destroySplitPanzoom()
    activeView.value = 'dorsal'
    loadSingleCandidates('')
  }
})

const effectiveOriginalUrl = computed(() => {
  if (isPaired.value) {
    if (activeView.value === 'dorsal') return props.dorsal.image_url
    if (activeView.value === 'ventral') return props.ventral.image_url
  }
  return props.originalUrl
})

const effectiveBoxes = computed(() => {
  if (isPaired.value) {
    if (activeView.value === 'dorsal') return props.dorsalBoxes
    if (activeView.value === 'ventral') return props.ventralBoxes
    return [...props.dorsalBoxes, ...props.ventralBoxes]
  }
  return props.boxes
})

const effectiveFilterId = computed(() => {
  if (isPaired.value) {
    if (activeView.value === 'dorsal') return props.dorsalFilterId
    if (activeView.value === 'ventral') return props.ventralFilterId
    return props.dorsalFilterId || props.ventralFilterId
  }
  return props.filterId
})

const effectiveCanCalibrate = computed(() => {
  if (isPaired.value) {
    if (activeView.value === 'split') return props.canCalibratePair && Boolean(props.dorsalFilterId || props.ventralFilterId)
    return props.canCalibratePair && Boolean(effectiveFilterId.value)
  }
  return props.canCalibrate && Boolean(props.filterId)
})

const photo = ref(null)
const frame = useWingFrame(photo, () => full.value || showTray.value || isLoading.value || isSplitView.value ? null : effectiveBoxes.value)
const imgFilterStyle = computed(() => ({
  transform: frame.value,
  filter: effectiveCanCalibrate.value && effectiveFilterId.value && !peekOriginal.value
    ? `url(#${effectiveFilterId.value})`
    : '',
}))

const displayCaption = computed(() => {
  if (!props.caption) return ''
  if (!isPaired.value) return props.caption
  const base = props.caption.replace(/\s*·\s*(Dorsal|Ventral|Split)$/i, '')
  const label = isSplitView.value
    ? (showMirroredTrayFallback.value ? 'Full tray (unmirrored)' : 'Split (D | V)')
    : activeView.value === 'ventral' ? 'Ventral' : 'Dorsal'
  return base ? `${base} · ${label}` : label
})
const openOriginalHref = computed(() => {
  const url = effectiveOriginalUrl.value || props.src
  const fileId = extractGoogleDriveFileId(url)
  if (fileId) return `https://drive.google.com/file/d/${fileId}/view`
  return getDirectImageUrl(url) || props.src
})

function loadSingleCandidates(preferredSrc = '') {
  full.value = false
  triedUrls.clear()
  const origUrl = effectiveOriginalUrl.value
  const list = origUrl ? getImageUrlCandidates(origUrl, { width: 2400 }) : []
  const snap = [...new Set([preferredSrc, ...list].filter(Boolean))]
  candidateSnapshot.value = snap
  activeSrc.value = snap[0] || ''
  isLoading.value = Boolean(activeSrc.value)
  loadError.value = !activeSrc.value
}

function setLightboxView(nextView) {
  if (!isPaired.value || activeView.value === nextView) return
  if (nextView === 'split' && !props.canSplit) return
  activeView.value = nextView
  full.value = false
  if (nextView === 'split') {
    isLoading.value = false
    loadError.value = false
  } else {
    destroySplitPanzoom()
    loadSingleCandidates('')
  }
}

watch(() => [props.open, props.src, props.originalUrl, props.initialView], ([open]) => {
  if (open) {
    full.value = false
    peekOriginal.value = false
    showTray.value = false
    if (isPaired.value) {
      const requested = props.initialView
      if (requested === 'split' && props.canSplit) {
        activeView.value = 'split'
      } else if (requested === 'dorsal' || requested === 'ventral') {
        activeView.value = requested
      } else {
        activeView.value = props.canSplit ? 'split' : 'dorsal'
      }
    } else {
      activeView.value = 'single'
    }
    if (activeView.value === 'split' && props.canSplit) {
      isLoading.value = false
      loadError.value = false
    } else {
      const usePropSrc = !isPaired.value
        || (activeView.value === 'dorsal' && props.originalUrl === props.dorsal?.image_url)
        || (activeView.value === 'ventral' && props.originalUrl === props.ventral?.image_url)
      loadSingleCandidates(usePropSrc ? props.src : '')
    }
    document.addEventListener('keydown', onKey, true)
    nextTick(() => closeBtn.value?.focus({ preventScroll: true }))
  } else {
    destroySplitPanzoom()
    document.removeEventListener('keydown', onKey, true)
  }
}, { immediate: true })

onUnmounted(() => {
  destroySplitPanzoom()
  document.removeEventListener('keydown', onKey, true)
})

function onImgLoad(e) {
  isLoading.value = false
  loadError.value = false
  notifyTierLoaded(e?.target?.currentSrc || activeSrc.value)
}

function onImgError(e) {
  const current = e?.target?.currentSrc || ''
  const assigned = activeSrc.value || ''
  const failed = current || assigned
  if (current) triedUrls.add(current)
  if (assigned) triedUrls.add(assigned)
  if (failed) {
    notifyTierFailed(failed)
  }
  const nextUrl = candidateSnapshot.value.find(url => url && !triedUrls.has(url))
  if (nextUrl) {
    activeSrc.value = nextUrl
    isLoading.value = true
    loadError.value = false
  } else {
    activeSrc.value = ''
    isLoading.value = false
    loadError.value = true
  }
}

async function setFull(on, rx = 0.5, ry = 0.5) {
  full.value = on
  if (!on) return
  await nextTick()
  const el = stage.value
  if (!el) return
  el.scrollLeft = rx * el.scrollWidth - el.clientWidth / 2
  el.scrollTop = ry * el.scrollHeight - el.clientHeight / 2
}

let drag = null
let dragged = false
function onPointerDown(e) {
  dragged = false
  if (!full.value || e.pointerType !== 'mouse' || e.button !== 0) return
  drag = { x: e.clientX, y: e.clientY, left: stage.value.scrollLeft, top: stage.value.scrollTop }
}
function onPointerMove(e) {
  if (!drag) return
  const dx = e.clientX - drag.x
  const dy = e.clientY - drag.y
  if (Math.hypot(dx, dy) > 5) dragged = true
  stage.value.scrollLeft = drag.left - dx
  stage.value.scrollTop = drag.top - dy
}
function onPointerUp() {
  drag = null
}

function onImgClick(e) {
  if (dragged) { dragged = false; return }
  if (full.value) { setFull(false); return }
  const img = e.currentTarget
  setFull(true, e.offsetX / (img.clientWidth || 1), e.offsetY / (img.clientHeight || 1))
}

function onKey(e) {
  if (!props.open) return
  if (e.key === 'Escape') {
    e.preventDefault()
    e.stopImmediatePropagation()
    emit('close')
  } else if (e.key === 'Tab') {
    const items = [...(root.value?.querySelectorAll('button, a[href]') || [])]
    if (!items.length) return
    const i = items.indexOf(document.activeElement)
    const next = e.shiftKey ? (i <= 0 ? items.length - 1 : i - 1) : (i === -1 || i === items.length - 1 ? 0 : i + 1)
    e.preventDefault()
    e.stopImmediatePropagation()
    items[next].focus()
  }
}
</script>

<template>
  <Teleport to="body">
    <div
      v-if="open"
      ref="root"
      class="gallery-lightbox"
      role="dialog"
      aria-modal="true"
      :aria-label="caption || 'Full photo view'"
      @click.self="emit('close')"
    >
      <button
        ref="closeBtn"
        type="button"
        class="lb-close"
        aria-label="Close full photo view"
        @click="emit('close')"
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M18 6 6 18M6 6l12 12"/>
        </svg>
      </button>

      <figure class="lb-figure" @click.self="emit('close')">
        <div
          ref="stage"
          class="lb-stage"
          :class="{ full, 'lb-stage--split': isSplitView }"
          @click.self="emit('close')"
          @pointerdown="onPointerDown"
          @pointermove="onPointerMove"
          @pointerup="onPointerUp"
          @pointercancel="onPointerUp"
          @pointerleave="onPointerUp"
        >
          <div v-if="showMirroredTrayFallback" class="lb-tray-pair" data-testid="lightbox-tray-pair">
            <div class="lb-tray-card">
              <WingPhoto
                :specimen="dorsal"
                :width="2400"
                :zoom-wings="false"
                :calibrate-colors="canCalibratePair && !peekOriginal"
                :alt="`${alt || caption || 'Specimen'} · Dorsal`"
                draggable="false"
              />
              <span class="lb-tray-badge">Dorsal</span>
            </div>
            <div class="lb-tray-card">
              <WingPhoto
                :specimen="ventral"
                :width="2400"
                :zoom-wings="false"
                :calibrate-colors="canCalibratePair && !peekOriginal"
                :alt="`${alt || caption || 'Specimen'} · Ventral`"
                draggable="false"
              />
              <span class="lb-tray-badge">Ventral</span>
            </div>
          </div>
          <div v-else-if="isSplitView" ref="splitWrap" class="lb-split-wrap" data-testid="lightbox-split-wrap">
            <SplitWingComposite
              :dorsal="dorsal"
              :ventral="ventral"
              :width="2400"
              :zoom-wings="!showTray"
              :calibrate-colors="canCalibratePair && !peekOriginal"
              :species-name="alt"
            />
          </div>
          <template v-else>
            <div v-if="isLoading" class="lb-status" role="status" aria-label="Loading photo">
              <div class="lb-spinner" />
            </div>
            <div v-else-if="loadError" class="lb-status lb-error" role="alert">
              <p>{{ online ? 'Failed to load photo' : 'Photo needs a connection' }}</p>
              <a
                v-if="openOriginalHref"
                class="lb-link"
                :href="openOriginalHref"
                target="_blank"
                rel="noopener noreferrer"
              >
                Open original
              </a>
            </div>
            <img
              v-if="activeSrc && !loadError"
              ref="photo"
              v-show="!isLoading"
              :src="activeSrc"
              :alt="alt || caption || 'Specimen photo'"
              :style="imgFilterStyle"
              referrerpolicy="no-referrer"
              draggable="false"
              @click="onImgClick"
              @load="onImgLoad"
              @error="onImgError"
            />
          </template>
        </div>

        <figcaption class="lb-bar">
          <span v-if="displayCaption" class="lb-caption">{{ displayCaption }}</span>
          <div
            v-if="isPaired"
            class="lb-view-group"
            role="group"
            aria-label="Lightbox view mode"
            data-testid="lightbox-view-toggle"
          >
            <button
              v-if="canSplit"
              type="button"
              class="lb-btn"
              :class="{ active: activeView === 'split' }"
              :aria-pressed="activeView === 'split'"
              @click="setLightboxView('split')"
            >
              Split
            </button>
            <button
              type="button"
              class="lb-btn"
              :class="{ active: activeView === 'dorsal' }"
              :aria-pressed="activeView === 'dorsal'"
              @click="setLightboxView('dorsal')"
            >
              Dorsal
            </button>
            <button
              type="button"
              class="lb-btn"
              :class="{ active: activeView === 'ventral' }"
              :aria-pressed="activeView === 'ventral'"
              @click="setLightboxView('ventral')"
            >
              Ventral
            </button>
          </div>
          <button
            v-if="effectiveBoxes.length && !full && !loadError"
            type="button" class="lb-btn"
            data-testid="lightbox-toggle-tray"
            :aria-pressed="!showTray"
            @click="showTray = !showTray"
          >
            {{ showTray ? 'Zoom to wings' : 'Show full photo' }}
          </button>
          <div
            v-if="isSplitView && !showMirroredTrayFallback"
            class="lb-zoom-group"
            role="group"
            aria-label="Split zoom controls"
            data-testid="lightbox-split-zoom"
          >
            <button
              type="button"
              class="lb-btn"
              aria-label="Zoom out split photo"
              :disabled="splitZoom <= 1"
              @click="zoomSplitBy(-0.5)"
            >
              −
            </button>
            <span class="lb-zoom-readout">{{ Math.round(splitZoom * 100) }}%</span>
            <button
              type="button"
              class="lb-btn"
              aria-label="Zoom in split photo"
              :disabled="splitZoom >= 8"
              @click="zoomSplitBy(0.5)"
            >
              +
            </button>
            <button
              type="button"
              class="lb-btn"
              aria-label="Reset split zoom"
              :disabled="!canResetSplitZoom"
              @click="resetSplitZoom"
            >
              Reset
            </button>
          </div>
          <button
            v-if="!isSplitView && !loadError"
            type="button"
            class="lb-btn"
            :class="{ active: full }"
            :aria-pressed="full"
            @click="setFull(!full)"
          >
            {{ full ? 'Fit to screen' : '100%' }}
          </button>
          <button
            v-if="effectiveCanCalibrate && !loadError"
            type="button"
            class="lb-btn"
            :class="{ active: !peekOriginal }"
            :aria-pressed="!peekOriginal"
            @click="peekOriginal = !peekOriginal"
          >
            {{ peekOriginal ? 'Color: Original' : 'Color: Calibrated' }}
          </button>
          <a
            v-if="!isSplitView && openOriginalHref"
            class="lb-link"
            :href="openOriginalHref"
            target="_blank"
            rel="noopener noreferrer"
          >
            Open original
          </a>
        </figcaption>
      </figure>
    </div>
  </Teleport>
</template>

<style scoped>
.gallery-lightbox {
  position: fixed;
  inset: 0;
  z-index: 2200;
  background: rgba(10, 12, 15, 0.92);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 3.25rem 1rem 1rem;
}

.lb-close {
  position: absolute;
  top: 14px;
  right: 14px;
  width: 44px;
  height: 44px;
  border: 1px solid rgba(255, 255, 255, 0.25);
  border-radius: 50%;
  background: rgba(20, 23, 27, 0.8);
  color: #fff;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 2;
}

.lb-close:hover {
  background: rgba(45, 52, 60, 0.95);
}

.lb-close svg {
  width: 22px;
  height: 22px;
}

.lb-figure {
  margin: 0;
  max-width: 100%;
  max-height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.6rem;
}

.lb-stage {
  overflow: hidden;
  --lb-h: calc(100vh - 7.5rem);
  display: flex;
  align-items: center;
  justify-content: center;
  max-width: 96vw;
  max-height: var(--lb-h);
}

@supports (height: 100dvh) {
  .lb-stage {
    --lb-h: calc(100dvh - 7.5rem);
  }
}

.lb-stage img {
  max-width: 96vw;
  max-height: var(--lb-h);
  object-fit: contain;
  border-radius: 4px;
  background: #111;
  cursor: zoom-in;
  user-select: none;
}

.lb-stage.full {
  width: 96vw;
  height: var(--lb-h);
  align-items: flex-start;
  justify-content: flex-start;
  overflow: auto;
  overscroll-behavior: contain;
  cursor: grab;
}

.lb-stage.full .lb-status {
  margin: auto;
}

.lb-stage.full:active {
  cursor: grabbing;
}

.lb-stage.full img {
  max-width: none;
  max-height: none;
  margin: auto;
  flex: 0 0 auto;
  border-radius: 0;
  cursor: zoom-out;
}

.lb-stage--split {
  width: min(94vw, 1280px);
  height: min(var(--lb-h), 780px);
}

.lb-split-wrap {
  width: 100%;
  height: 100%;
  overflow: hidden;
}

.lb-tray-pair {
  width: 100%;
  height: 100%;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
  align-items: center;
}

.lb-tray-card {
  position: relative;
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  border-radius: 6px;
  background: #111;
}

.lb-tray-card :deep(img) {
  max-width: 100%;
  max-height: 100%;
  width: 100%;
  height: 100%;
  object-fit: contain;
  cursor: default;
}

.lb-tray-badge {
  position: absolute;
  bottom: 8px;
  left: 8px;
  padding: 2px 8px;
  border-radius: 4px;
  background: rgba(15, 18, 24, 0.78);
  color: #f8fafc;
  font-size: 12px;
  font-weight: 600;
}

.lb-zoom-group {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.lb-zoom-readout {
  min-width: 44px;
  text-align: center;
  font-variant-numeric: tabular-nums;
  font-size: 0.8rem;
  color: #f8f9fa;
}

.lb-btn:disabled {
  opacity: 0.45;
  cursor: default;
}

.lb-view-group {
  display: inline-flex;
  align-items: center;
  gap: 3px;
}

.lb-status {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 0.5rem;
  min-width: 220px;
  min-height: 160px;
  color: #dee2e6;
  font-size: 0.9rem;
}

.lb-spinner {
  width: 36px;
  height: 36px;
  border: 3px solid rgba(255, 255, 255, 0.18);
  border-top-color: #fff;
  border-radius: 50%;
  animation: lb-spin 0.9s linear infinite;
}

@keyframes lb-spin {
  to { transform: rotate(360deg); }
}

.lb-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  column-gap: 0.85rem;
  row-gap: 0.35rem;
  color: #e9ecef;
  font-size: 0.85rem;
}

.lb-caption {
  font-style: italic;
}

.lb-btn {
  padding: 0.25rem 0.65rem;
  min-height: 32px;
  border: 1px solid rgba(255, 255, 255, 0.35);
  border-radius: 6px;
  background: transparent;
  color: #f8f9fa;
  font-size: 0.8rem;
  cursor: pointer;
}

.lb-btn:hover {
  background: rgba(255, 255, 255, 0.14);
}

.lb-btn.active {
  background: #f8f9fa;
  color: #111;
  border-color: #f8f9fa;
  font-weight: 600;
}

.lb-link {
  color: #9ec5fe;
  text-decoration: underline;
}

.lb-link:hover {
  color: #cfe2ff;
}

@media (pointer: coarse) {
  .lb-btn,
  .lb-link {
    display: inline-flex;
    align-items: center;
    min-height: 40px;
  }
}
</style>
