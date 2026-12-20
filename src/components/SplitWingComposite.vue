<script setup>
import { computed, onMounted, onUnmounted, reactive, ref, shallowRef, watch } from 'vue'
import FallbackImage from './FallbackImage.vue'
import { useGalleryViewOptions } from '../composables/useGalleryViewOptions'
import { useWingPhoto } from '../composables/useWingPhoto'
import { ensureWingSplitMeta } from '../composables/useWingBoxes'
import { getImageUrlCandidates, getProxyState } from '../utils/imageProxy'
import { computeSplitCompositeLayout, resolveSideSplitMeta } from '../utils/wingComposite'

const props = defineProps({
  dorsal: { type: Object, required: true },
  ventral: { type: Object, required: true },
  width: { type: Number, default: 2000 },
  zoomWings: { type: Boolean, default: undefined },
  calibrateColors: { type: Boolean, default: undefined },
  compact: { type: Boolean, default: false },
  interactive: { type: Boolean, default: false },
  speciesName: { type: String, default: '' },
  loading: { type: String, default: 'eager' },
  dorsalBadgeNote: { type: String, default: '' },
  ventralBadgeNote: { type: String, default: '' },
  dorsalAriaNote: { type: String, default: '' },
  ventralAriaNote: { type: String, default: '' },
  panzoomTransform: { type: Boolean, default: false },
})

const emit = defineEmits([
  'side-load',
  'side-error',
  'side-click',
  'side-keydown',
  'side-pointerdown',
  'side-pointermove',
])

const viewOptions = useGalleryViewOptions()
const effectiveZoom = computed(() => (props.zoomWings === undefined ? viewOptions.zoomWings.value : props.zoomWings))
const effectiveCalibrate = computed(() =>
  props.calibrateColors === undefined ? viewOptions.calibrateColors.value : props.calibrateColors
)

const stageRef = ref(null)
const dorsalImgEl = shallowRef(null)
const ventralImgEl = shallowRef(null)

const sideStatus = reactive({ Dorsal: '', Ventral: '' })
const naturalSize = reactive({
  Dorsal: { width: 0, height: 0 },
  Ventral: { width: 0, height: 0 },
})
const stageSize = reactive({ width: 0, height: 0 })

const { info: dorsalInfo, filterId: dorsalFilterId, fileId: dorsalFileId } = useWingPhoto(
  () => props.dorsal,
  () => true
)
const { info: ventralInfo, filterId: ventralFilterId, fileId: ventralFileId } = useWingPhoto(
  () => props.ventral,
  () => true
)

watch([dorsalFileId, ventralFileId], ([dFile, vFile]) => {
  if (dFile || vFile) ensureWingSplitMeta()
}, { immediate: true })

const proxyState = getProxyState()
const dorsalCandidates = shallowRef([])
const ventralCandidates = shallowRef([])

watch([() => props.dorsal?.image_url, () => props.width, proxyState.mode], () => {
  dorsalCandidates.value = props.dorsal?.image_url
    ? getImageUrlCandidates(props.dorsal.image_url, { width: props.width })
    : []
}, { immediate: true })

watch([() => props.ventral?.image_url, () => props.width, proxyState.mode], () => {
  ventralCandidates.value = props.ventral?.image_url
    ? getImageUrlCandidates(props.ventral.image_url, { width: props.width })
    : []
}, { immediate: true })

watch(
  () => `${props.dorsal?.image_url || ''}|${props.ventral?.image_url || ''}`,
  () => {
    sideStatus.Dorsal = ''
    sideStatus.Ventral = ''
    naturalSize.Dorsal = { width: 0, height: 0 }
    naturalSize.Ventral = { width: 0, height: 0 }
    dorsalImgEl.value = null
    ventralImgEl.value = null
  }
)

const dorsalMeta = computed(() =>
  resolveSideSplitMeta({
    boxes: dorsalInfo.value.boxes,
    splitMeta: dorsalInfo.value.splitMeta,
    image: dorsalImgEl.value,
  })
)

const ventralMeta = computed(() =>
  resolveSideSplitMeta({
    boxes: ventralInfo.value.boxes,
    splitMeta: ventralInfo.value.splitMeta,
    image: ventralImgEl.value,
  })
)

function measureStage() {
  const el = stageRef.value
  const imgFallback = dorsalImgEl.value || ventralImgEl.value
  const width = el?.clientWidth || (imgFallback?.clientWidth ? imgFallback.clientWidth * 2 : 0)
  const height = el?.clientHeight || imgFallback?.clientHeight || 0
  if (width > 0 && height > 0) {
    stageSize.width = width
    stageSize.height = height
  }
}

let resizeObserver = null
onMounted(() => {
  measureStage()
  if (typeof ResizeObserver !== 'undefined' && stageRef.value) {
    resizeObserver = new ResizeObserver(measureStage)
    resizeObserver.observe(stageRef.value)
  }
})
onUnmounted(() => {
  if (resizeObserver) {
    resizeObserver.disconnect()
    resizeObserver = null
  }
})

const layout = computed(() =>
  computeSplitCompositeLayout({
    containerWidth: stageSize.width,
    containerHeight: stageSize.height,
    dorsal: {
      naturalWidth: naturalSize.Dorsal.width,
      naturalHeight: naturalSize.Dorsal.height,
      meta: dorsalMeta.value,
    },
    ventral: {
      naturalWidth: naturalSize.Ventral.width,
      naturalHeight: naturalSize.Ventral.height,
      meta: ventralMeta.value,
    },
    zoomWings: effectiveZoom.value,
  })
)

function filterValue(filterId) {
  return effectiveCalibrate.value && filterId ? `url(#${filterId})` : ''
}

const dorsalImgStyle = computed(() => {
  const filter = filterValue(dorsalFilterId.value)
  const half = layout.value?.left
  if (!half) return { filter }
  return { ...half.style, filter }
})

const ventralImgStyle = computed(() => {
  const filter = filterValue(ventralFilterId.value)
  const half = layout.value?.right
  if (!half) return { filter }
  return { ...half.style, filter }
})

function onSideLoad(side, event) {
  const img = event?.target
  if (side === 'Dorsal') {
    dorsalImgEl.value = img || null
    naturalSize.Dorsal = { width: img?.naturalWidth || 0, height: img?.naturalHeight || 0 }
  } else {
    ventralImgEl.value = img || null
    naturalSize.Ventral = { width: img?.naturalWidth || 0, height: img?.naturalHeight || 0 }
  }
  sideStatus[side] = 'ready'
  measureStage()
  emit('side-load', { side, event })
}

function onSideError(side, event) {
  if (side === 'Dorsal') dorsalImgEl.value = null
  else ventralImgEl.value = null
  sideStatus[side] = 'error'
  emit('side-error', { side, event })
}

function sideAriaLabel(side) {
  const note = side === 'Dorsal' ? props.dorsalAriaNote : props.ventralAriaNote
  const taxon = props.speciesName || props.dorsal?.scientific_name || 'specimen'
  return `Enlarge ${side.toLowerCase()} photo: ${taxon}${note}`
}
</script>

<template>
  <div
    ref="stageRef"
    class="split-stage"
    :class="{
      'split-stage--compact': compact,
      'split-stage--interactive': interactive,
      'split-stage--panzoom': panzoomTransform,
    }"
    data-testid="split-wing-composite"
  >
    <div class="split-panzoom-layer">
      <!-- Left half: Dorsal -->
      <div class="split-half split-half--left" data-half="Dorsal">
        <div v-if="!sideStatus.Dorsal && !compact" class="split-status split-loading">
          <div class="split-spinner" />
        </div>
        <div v-else-if="sideStatus.Dorsal === 'error'" class="split-status split-error image-error">
          Failed to load image
        </div>
        <FallbackImage
          :key="dorsal?.image_url"
          :candidates="dorsalCandidates"
          :style="dorsalImgStyle"
          :loading="loading"
          class="gallery-image split-img"
          :class="{
            'split-img--positioned': Boolean(layout?.left),
            pending: sideStatus.Dorsal !== 'ready' && !compact,
            'split-img--hidden': sideStatus.Dorsal === 'error',
          }"
          data-side="Dorsal"
          :data-mirrored="layout?.left?.mirror ? 'true' : undefined"
          :alt="`${speciesName || dorsal?.scientific_name || dorsal?.id || 'Specimen'} · Dorsal`"
          :aria-label="interactive ? sideAriaLabel('Dorsal') : undefined"
          :role="interactive ? 'button' : undefined"
          :tabindex="interactive ? (sideStatus.Dorsal === 'ready' ? 0 : -1) : undefined"
          draggable="false"
          @pointerdown.capture="interactive && emit('side-pointerdown', $event)"
          @pointermove.capture="interactive && emit('side-pointermove', $event)"
          @click="interactive && emit('side-click', $event)"
          @keydown.enter.prevent="interactive && emit('side-keydown', $event)"
          @keydown.space.prevent="interactive && emit('side-keydown', $event)"
          @load="onSideLoad('Dorsal', $event)"
          @error="onSideError('Dorsal', $event)"
        />
      </div>

      <!-- Right half: Ventral -->
      <div class="split-half split-half--right" data-half="Ventral">
        <div v-if="!sideStatus.Ventral && !compact" class="split-status split-loading">
          <div class="split-spinner" />
        </div>
        <div v-else-if="sideStatus.Ventral === 'error'" class="split-status split-error image-error">
          Failed to load image
        </div>
        <FallbackImage
          :key="ventral?.image_url"
          :candidates="ventralCandidates"
          :style="ventralImgStyle"
          :loading="loading"
          class="gallery-image split-img"
          :class="{
            'split-img--positioned': Boolean(layout?.right),
            pending: sideStatus.Ventral !== 'ready' && !compact,
            'split-img--hidden': sideStatus.Ventral === 'error',
          }"
          data-side="Ventral"
          :data-mirrored="layout?.right?.mirror ? 'true' : undefined"
          :alt="`${speciesName || dorsal?.scientific_name || dorsal?.id || 'Specimen'} · Ventral`"
          :aria-label="interactive ? sideAriaLabel('Ventral') : undefined"
          :role="interactive ? 'button' : undefined"
          :tabindex="interactive ? (sideStatus.Ventral === 'ready' ? 0 : -1) : undefined"
          draggable="false"
          @pointerdown.capture="interactive && emit('side-pointerdown', $event)"
          @pointermove.capture="interactive && emit('side-pointermove', $event)"
          @click="interactive && emit('side-click', $event)"
          @keydown.enter.prevent="interactive && emit('side-keydown', $event)"
          @keydown.space.prevent="interactive && emit('side-keydown', $event)"
          @load="onSideLoad('Ventral', $event)"
          @error="onSideError('Ventral', $event)"
        />
      </div>
    </div>

    <!-- Fixed corner badges outside panzoom layer so they never drift or obscure wings -->
    <span
      class="split-badge split-badge--dorsal"
      :class="{ 'split-badge--mirrored': layout?.left?.mirror }"
      data-badge="Dorsal"
      :title="layout?.left?.mirror ? 'Dorsal wing mirrored horizontally for bilateral comparison' : undefined"
      :aria-hidden="!layout?.left?.mirror"
    >
      D<span v-if="layout?.left?.mirror" class="split-badge-mirror" aria-label="mirrored"><svg class="split-badge-mirror-icon" viewBox="0 0 14 10" width="12" height="9" aria-hidden="true"><path d="M1.5 5h11M4.2 2.2 1.5 5l2.7 2.8M9.8 2.2 12.5 5l-2.7 2.8" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" /></svg><span class="sr-only">↔</span></span><span v-if="dorsalBadgeNote" class="split-badge-note">{{ ` ${dorsalBadgeNote}` }}</span>
    </span>
    <span
      class="split-badge split-badge--ventral"
      :class="{ 'split-badge--mirrored': layout?.right?.mirror }"
      data-badge="Ventral"
      :title="layout?.right?.mirror ? 'Ventral wing mirrored horizontally for bilateral comparison' : undefined"
      :aria-hidden="!layout?.right?.mirror"
    >
      V<span v-if="layout?.right?.mirror" class="split-badge-mirror" aria-label="mirrored"><svg class="split-badge-mirror-icon" viewBox="0 0 14 10" width="12" height="9" aria-hidden="true"><path d="M1.5 5h11M4.2 2.2 1.5 5l2.7 2.8M9.8 2.2 12.5 5l-2.7 2.8" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" /></svg><span class="sr-only">↔</span></span><span v-if="ventralBadgeNote" class="split-badge-note">{{ ` ${ventralBadgeNote}` }}</span>
    </span>
  </div>
</template>

<style scoped>
.split-stage {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
  border-radius: 8px;
  border: 1px solid var(--color-border);
  background: var(--color-photo-mat, #111);
  user-select: none;
}

.split-stage--compact {
  border: 0;
  border-radius: 0;
}

.split-panzoom-layer {
  width: 100%;
  height: 100%;
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  grid-template-rows: minmax(0, 1fr);
  gap: 0;
  transform-origin: 50% 50%;
}

.split-stage--panzoom .split-panzoom-layer {
  transform: var(--pair-transform);
  transition: var(--pair-transition);
}

.split-half {
  position: relative;
  overflow: hidden;
  min-width: 0;
  min-height: 0;
}

/* Subtle center seam hairline so identical-background 2-wing mirrored pairs remain readable */
.split-half--left::after {
  content: '';
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  width: 1px;
  background: rgba(128, 128, 128, 0.24);
  pointer-events: none;
  z-index: 2;
}

.split-half:has(:focus-visible) {
  outline: 2px solid var(--color-focus);
  outline-offset: -2px;
}

.split-img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
  max-width: none;
  max-height: none;
  user-select: none;
  cursor: inherit;
  touch-action: inherit;
}

.split-img--positioned {
  position: absolute;
  top: 0;
  left: 0;
  object-fit: fill;
  transform-origin: 0 0;
}

.split-img.pending {
  visibility: hidden;
}

.split-img--hidden {
  display: none;
}

.split-status {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 12px;
  text-align: center;
  font-size: 0.85rem;
  color: var(--color-text-muted, #adb5bd);
  z-index: 1;
}

.split-spinner {
  width: 36px;
  height: 36px;
  border: 3px solid rgb(var(--color-text-primary-rgb, 255 255 255) / 0.14);
  border-top-color: var(--color-accent, #3b82f6);
  border-radius: 50%;
  animation: split-spin 0.9s linear infinite;
}

@keyframes split-spin {
  to { transform: rotate(360deg); }
}

.split-badge {
  position: absolute;
  bottom: 10px;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 2px 8px;
  border-radius: 6px;
  border: 1px solid rgba(255, 255, 255, 0.24);
  background: rgba(15, 18, 24, 0.78);
  color: #f8fafc;
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.02em;
  line-height: 1.3;
  pointer-events: none;
  z-index: 4;
  backdrop-filter: blur(4px);
}

.split-badge--dorsal {
  left: 10px;
}

.split-badge--ventral {
  right: 10px;
}

.split-badge-note {
  font-weight: 500;
  font-size: 11px;
  opacity: 0.86;
}

.split-badge--mirrored {
  pointer-events: auto;
  cursor: help;
}

.split-badge-mirror {
  display: inline-flex;
  align-items: center;
  margin-left: 2px;
  opacity: 0.92;
}

.split-badge-mirror-icon {
  display: block;
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

/* Compact mode (PointPopup): place D/V badges at top corners so they never overlap bottom expand/toggle buttons */
.split-stage--compact .split-badge {
  top: 6px;
  bottom: auto;
  padding: 1px 6px;
  font-size: 11px;
  border-radius: 4px;
}

.split-stage--compact .split-badge--dorsal {
  left: 6px;
}

.split-stage--compact .split-badge--ventral {
  right: 6px;
}

@media (max-width: 639px) {
  .split-badge {
    bottom: 6px;
    padding: 1px 6px;
    font-size: 11px;
  }
  .split-badge--dorsal {
    left: 6px;
  }
  .split-badge--ventral {
    right: 6px;
  }
}
</style>
