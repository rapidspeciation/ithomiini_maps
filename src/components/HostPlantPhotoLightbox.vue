<script setup>
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, useTemplateRef, watch } from 'vue'
import PanzoomImport from '@panzoom/panzoom'
import { ChevronLeft, ChevronRight, ExternalLink, ImageOff, Leaf, LoaderCircle, Minus, Plus, RotateCcw, ScrollText, X } from 'lucide-vue-next'
import { useHostPlantStore } from '../stores/hostPlants'
import { online } from '../utils/connectivity'
import { getImageUrlCandidates, getThumbnailUrl } from '../utils/imageProxy'
import { panzoomInteractionMode, SCALE_EPSILON } from '../utils/photoInteraction'
import { buildSlides } from '../utils/hostPlantGuide/photoSlides'
import { LIGHTBOX_TEXT } from '../utils/hostPlantGuide/lightboxText'

/** Every licensed photo of one host plant, starting on the photo that was clicked. */
const props = defineProps({
  open: { type: Boolean, default: false },
  slug: { type: String, default: '' },
  plantName: { type: String, default: '' },
  initialPhotoUrl: { type: String, default: null },
  // The plant's lead photo with a small copy that works offline: an entry of the photo file plus its `url`.
  fallbackThumb: { type: Object, default: null },
  commercialSafeOnly: { type: Boolean, default: false },
  locale: { type: String, default: 'en' },
})
const emit = defineEmits(['close'])

const createPanzoom = typeof PanzoomImport === 'function' ? PanzoomImport : PanzoomImport?.default
const STEP = 40
const SWIPE = 48
const store = useHostPlantStore()
const text = computed(() => LIGHTBOX_TEXT[props.locale] || LIGHTBOX_TEXT.en)

const dialog = useTemplateRef('dialog')
const layer = useTemplateRef('layer')
const strip = useTemplateRef('strip')
const active = ref(0)
const loading = ref(false)
const scale = ref(1)
const attempt = ref(0) // which address of the photo is being tried
const loaded = ref(false)

const gallery = computed(() => store.galleryPhotosForSlug(props.slug))
const slides = computed(() => buildSlides(gallery.value.photos, props.fallbackThumb, props.commercialSafeOnly))
const slide = computed(() => slides.value[active.value] || null)
const total = computed(() => (gallery.value.complete ? slides.value.length
  : Math.max(slides.value.length, props.commercialSafeOnly ? gallery.value.safeTotal : gallery.value.total)))
const remaining = computed(() => total.value - slides.value.length)
const canLoadMore = computed(() => !gallery.value.complete && remaining.value > 0 && online.value)
const kind = item => text.value[item.context]

// --- the photo's address ---
// Without a connection only a copy on this device is asked for, so nothing fails.
const addresses = computed(() => {
  if (!slide.value) return []
  const remote = online.value ? getImageUrlCandidates(slide.value.url) : []
  return [...new Set([...remote, slide.value.localUrl].filter(Boolean))]
})
const src = computed(() => addresses.value[attempt.value] || null)
const zoomed = computed(() => scale.value > 1 + SCALE_EPSILON)

// --- loading ---
let session = 0
async function loadMore() {
  if (loading.value || gallery.value.complete || !online.value) return false
  const mine = session
  const before = gallery.value.photos.length
  loading.value = true
  try {
    await store.loadMoreGalleryForSlug(props.slug, STEP, { keep: true })
  } finally {
    if (mine === session) loading.value = false
  }
  return mine === session && gallery.value.photos.length > before
}
/** Keeps a few photos ahead of the one shown. */
async function loadAhead() {
  while (props.open && active.value >= slides.value.length - 5 && await loadMore());
}
async function start() {
  const mine = ++session
  const wanted = props.initialPhotoUrl
  active.value = 0
  loading.value = true
  const find = () => (wanted ? slides.value.findIndex(item => item.url === wanted) : 0)
  try {
    await store.preloadGalleryForSlugs([props.slug], { keep: true })
  } finally {
    if (mine === session) loading.value = false
  }
  while (mine === session && find() < 0 && await loadMore());
  if (mine !== session) return
  // The visitor may already have moved on while the gallery loaded.
  if (active.value === 0) active.value = Math.max(0, find())
  loadAhead()
}

function go(index) {
  if (index < 0 || index >= slides.value.length || index === active.value) return
  active.value = index
}
watch(active, loadAhead)
watch(() => slides.value.length, length => { if (active.value >= length) active.value = Math.max(0, length - 1) })

// --- zoom: a fresh one for every photo ---
let panzoom = null
function syncInteraction(value) {
  scale.value = value
  const { disablePan, touchAction, cursor } = panzoomInteractionMode(value)
  panzoom?.setOptions({ disablePan })
  if (layer.value) Object.assign(layer.value.style, { touchAction, cursor })
}
const onZoomChange = event => syncInteraction(event.detail?.scale ?? 1)
function stopZoom() {
  panzoom?.destroy()
  panzoom = null
  scale.value = 1
}
function startZoom() {
  stopZoom()
  if (!layer.value || !createPanzoom) return
  layer.value.removeEventListener('panzoomchange', onZoomChange)
  layer.value.addEventListener('panzoomchange', onZoomChange)
  panzoom = createPanzoom(layer.value, { minScale: 1, maxScale: 6, step: 0.35, panOnlyWhenZoomed: true, animate: false })
  syncInteraction(1)
}
const onWheel = event => panzoom?.zoomWithWheel(event)
const zoomIn = () => panzoom?.zoomIn()
const zoomOut = () => panzoom?.zoomOut()
const resetZoom = () => { panzoom?.reset({ animate: false }); syncInteraction(1) }

watch(() => slide.value?.url, async () => {
  attempt.value = 0
  loaded.value = false
  await nextTick()
  if (!props.open) return
  startZoom()
  strip.value?.querySelector('[aria-current="true"]')?.scrollIntoView?.({ inline: 'center', block: 'nearest' })
}, { flush: 'post' })
watch(online, () => { attempt.value = 0 })

// --- swipe, only while the photo is not zoomed ---
let touch = null
function onTouchStart(event) {
  touch = event.touches.length === 1 && !zoomed.value ? { x: event.touches[0].clientX, y: event.touches[0].clientY } : null
}
function onTouchEnd(event) {
  const from = touch
  touch = null
  const end = event.changedTouches[0]
  if (!from || !end || zoomed.value) return
  const dx = end.clientX - from.x
  if (Math.abs(dx) > SWIPE && Math.abs(dx) > Math.abs(end.clientY - from.y) * 1.3) go(active.value + (dx < 0 ? 1 : -1))
}

// --- keyboard, focus and the phone's Back button ---
let opener = null
let ownsHistory = false
function onKey(event) {
  if (event.key === 'Tab') {
    const items = [...dialog.value.querySelectorAll('button:not(:disabled), a[href]')]
    const edge = event.shiftKey ? items[0] : items.at(-1)
    if (document.activeElement === edge || !dialog.value.contains(document.activeElement) || document.activeElement === dialog.value) {
      event.preventDefault()
      ;(event.shiftKey ? items.at(-1) : items[0])?.focus()
    }
    return event.stopPropagation()
  }
  const action = { Escape: close, ArrowLeft: () => go(active.value - 1), ArrowRight: () => go(active.value + 1) }[event.key]
  if (!action) return
  event.preventDefault()
  event.stopPropagation()
  action()
}
function onPopState() {
  ownsHistory = false
  emit('close')
}
/** Closing goes back over the step that opening added, and that closes the viewer. */
function close() {
  if (ownsHistory && window.history.state?.hostPlantPhotos) window.history.back()
  else emit('close')
}
const lastRestored = shallowRef(null)
function teardown() {
  session++
  stopZoom()
  loading.value = false
  window.removeEventListener('popstate', onPopState)
  document.removeEventListener('keydown', onKey, true)
  // Closed by its parent: take the added step away without asking to close again.
  if (ownsHistory && window.history.state?.hostPlantPhotos) window.history.back()
  ownsHistory = false
  lastRestored.value = opener
  opener?.focus?.({ preventScroll: true })
  opener = null
}
watch(() => props.open, async (isOpen, wasOpen) => {
  if (!isOpen) {
    if (wasOpen) teardown()
    return
  }
  opener = document.activeElement
  window.history.pushState({ ...window.history.state, hostPlantPhotos: true }, '')
  ownsHistory = true
  window.addEventListener('popstate', onPopState)
  document.addEventListener('keydown', onKey, true)
  start()
  await nextTick()
  dialog.value?.focus({ preventScroll: true })
  startZoom()
}, { immediate: true })
onBeforeUnmount(() => { if (props.open) teardown() })
</script>

<template>
  <Teleport to="body">
    <div v-if="open" ref="dialog" class="plant-lightbox" role="dialog" aria-modal="true" tabindex="-1" :lang="locale" :aria-label="text.photos(plantName)">
      <header>
        <h2><em>{{ plantName }}</em></h2>
        <p v-if="slides.length" class="counter" role="status">
          {{ text.counter(active + 1, total) }}<small v-if="remaining > 0">{{ text.loaded(slides.length) }}</small>
        </p>
        <button type="button" class="control close" :aria-label="text.close" :title="text.close" @click="close"><X :size="22" aria-hidden="true" /></button>
      </header>

      <div class="stage" @wheel.prevent="onWheel" @touchstart.passive="onTouchStart" @touchend.passive="onTouchEnd">
        <div v-if="slide" :key="slide.url" ref="layer" class="photo-layer">
          <img v-if="src" :key="src" class="photo" :src="src" :alt="`${plantName}, ${kind(slide)}`" draggable="false"
            :style="slide.localUrl && !loaded ? { backgroundImage: `url(${slide.localUrl})` } : null"
            @load="loaded = true" @error="attempt++" />
          <p v-else class="message"><ImageOff :size="28" aria-hidden="true" />{{ online ? text.failed : text.needsConnection }}</p>
        </div>
        <p v-else-if="loading" class="message"><LoaderCircle :size="28" class="spin" aria-hidden="true" />{{ text.loading }}</p>
        <p v-else class="message"><ImageOff :size="28" aria-hidden="true" />{{ online ? text.empty : text.needsConnection }}</p>

        <button type="button" class="control step previous" :aria-label="text.previous" :title="text.previous" :disabled="active === 0" @click="go(active - 1)"><ChevronLeft :size="26" aria-hidden="true" /></button>
        <button type="button" class="control step next" :aria-label="text.next" :title="text.next" :disabled="active >= slides.length - 1" @click="go(active + 1)"><ChevronRight :size="26" aria-hidden="true" /></button>
        <div v-if="slide && src" class="zoom">
          <button type="button" class="control" :aria-label="text.zoomOut" :title="text.zoomOut" :disabled="!zoomed" @click="zoomOut"><Minus :size="18" aria-hidden="true" /></button>
          <output>{{ Math.round(scale * 100) }}%</output>
          <button type="button" class="control" :aria-label="text.zoomIn" :title="text.zoomIn" :disabled="scale >= 6" @click="zoomIn"><Plus :size="18" aria-hidden="true" /></button>
          <button type="button" class="control reset" :aria-label="text.reset" :title="text.reset" :disabled="!zoomed" @click="resetZoom"><RotateCcw :size="17" aria-hidden="true" /></button>
        </div>
      </div>

      <section v-if="slide" class="facts">
        <span class="badge context"><component :is="slide.context === 'herbarium' ? ScrollText : Leaf" :size="14" aria-hidden="true" />{{ kind(slide) }}</span>
        <component :is="slide.licenseUrl ? 'a' : 'span'" v-if="slide.license" class="badge license" :class="{ safe: slide.safe }"
          :href="slide.licenseUrl" target="_blank" rel="noopener noreferrer" :title="slide.safe ? text.safe : text.nonCommercial">
          {{ slide.license }}<small>{{ slide.safe ? text.safe : text.nonCommercial }}</small>
        </component>
        <dl>
          <div v-if="slide.creator" data-fact="creator"><dt>{{ text.by }}</dt><dd>{{ slide.creator }}</dd></div>
          <div v-if="slide.rights" data-fact="rights"><dt>{{ text.rights }}</dt><dd>{{ slide.rights }}</dd></div>
          <div v-if="slide.collection" data-fact="collection"><dt>{{ text.collection }}</dt><dd>{{ slide.collection }}</dd></div>
          <div v-if="slide.country"><dt>{{ text.country }}</dt><dd>{{ slide.country }}</dd></div>
          <div v-if="slide.date"><dt>{{ text.date }}</dt><dd>{{ slide.date }}</dd></div>
        </dl>
        <a v-if="slide.link" class="record" :href="slide.link" target="_blank" rel="noopener noreferrer">{{ text.record }}<ExternalLink :size="14" aria-hidden="true" /></a>
        <p v-if="!online && slide.localUrl" class="saved">{{ text.savedOnly }}</p>
      </section>

      <div v-if="slides.length > 1 || canLoadMore" ref="strip" class="strip">
        <button v-for="(item, index) in slides" :key="item.url" type="button" class="thumb" :class="item.context"
          :aria-label="text.goTo(index + 1, kind(item))" :aria-current="index === active ? 'true' : undefined" @click="go(index)">
          <img v-if="item.localUrl || online" :src="item.localUrl || getThumbnailUrl(item.url, 160)" alt="" loading="lazy" @error="$event.target.style.visibility = 'hidden'" />
          <i aria-hidden="true"><component :is="item.context === 'herbarium' ? ScrollText : Leaf" :size="11" /></i>
        </button>
        <button v-if="canLoadMore" type="button" class="thumb more" :disabled="loading" @click="loadMore">
          <LoaderCircle v-if="loading" :size="18" class="spin" :aria-label="text.loading" /><template v-else>{{ text.more(Math.min(STEP, remaining)) }}</template>
        </button>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
/* Dark in both modes: a neutral mat shows the photo's own colours. */
.plant-lightbox { position: fixed; inset: 0; z-index: 5000; display: grid; grid-template: auto minmax(0, 1fr) auto auto / minmax(0, 1fr); color: #f4f4f5; background: #161618; outline: none; overscroll-behavior: contain; }
header { display: flex; align-items: center; gap: 14px; padding: max(8px, env(safe-area-inset-top)) 10px 8px 18px; border-bottom: 1px solid #3f3f46; }
h2 { flex: 1; min-width: 0; font-size: 17px; font-weight: 650; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.counter { font-size: 14px; font-weight: 600; font-variant-numeric: tabular-nums; white-space: nowrap; }
.counter small { margin-left: 8px; color: #d4d4d8; font-size: 12px; font-weight: 400; }
.control { display: grid; place-items: center; width: 44px; height: 44px; flex: none; border: 1px solid #8b8b95; border-radius: 10px; color: #f4f4f5; background: #27272a; cursor: pointer; transition: background 0.15s, transform 0.1s; }
.control:hover:not(:disabled) { background: #3f3f46; }
.control:active:not(:disabled) { transform: scale(0.95); }
.control:disabled { opacity: 0.4; cursor: default; }
button:focus-visible, a:focus-visible { outline: 3px solid #7dd3fc; outline-offset: 2px; }
.stage { position: relative; min-height: 0; overflow: hidden; }
.photo-layer { display: flex; align-items: center; justify-content: center; width: 100%; height: 100%; min-width: 0; min-height: 0; }
.photo { display: block; width: 100%; height: 100%; min-width: 0; min-height: 0; max-width: 100%; max-height: 100%; object-fit: contain; background: center / contain no-repeat; user-select: none; }
.message { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; color: #e4e4e7; font-size: 15px; }
.step { position: absolute; top: 50%; width: 48px; height: 56px; margin-top: -28px; }
.previous { left: 12px; }
.next { right: 12px; }
.zoom { position: absolute; right: 12px; bottom: 12px; display: flex; align-items: center; gap: 4px; padding: 4px; border-radius: 13px; background: rgb(22 22 24 / 0.82); }
.zoom output { min-width: 48px; text-align: center; font-size: 13px; font-variant-numeric: tabular-nums; }
.facts { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 14px; padding: 10px 18px; border-top: 1px solid #3f3f46; font-size: 13.5px; }
.badge { display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px; border: 1px solid #8b8b95; border-radius: 999px; font-weight: 650; }
.license { border-color: #fbbf24; color: #fde68a; }
.license.safe { border-color: #4ade80; color: #bbf7d0; }
.license small { font-size: 12px; font-weight: 400; }
dl { display: flex; flex-wrap: wrap; gap: 4px 16px; }
dl div { display: flex; gap: 6px; min-width: 0; }
dt { color: #d4d4d8; }
dd { font-weight: 600; overflow-wrap: anywhere; }
.record { display: inline-flex; align-items: center; gap: 5px; min-height: 32px; margin-left: auto; color: #7dd3fc; font-weight: 600; text-decoration: underline; }
.saved { flex-basis: 100%; color: #d4d4d8; font-size: 13px; }
.strip { display: flex; gap: 6px; padding: 8px 12px max(10px, env(safe-area-inset-bottom)); border-top: 1px solid #3f3f46; overflow-x: auto; overscroll-behavior-x: contain; scrollbar-width: thin; }
.thumb { position: relative; flex: none; width: 64px; height: 64px; border: 2px solid #52525b; border-radius: 8px; color: #f4f4f5; background: #27272a; overflow: hidden; cursor: pointer; transition: border-color 0.15s; }
.thumb:hover { border-color: #d4d4d8; }
.thumb[aria-current] { border-color: #4ade80; box-shadow: 0 0 0 2px #4ade80; }
.thumb img { width: 100%; height: 100%; object-fit: cover; }
.thumb i { position: absolute; right: 2px; bottom: 2px; display: grid; place-items: center; width: 18px; height: 18px; border-radius: 5px; color: #bbf7d0; background: rgb(22 22 24 / 0.85); }
.thumb.herbarium i { color: #fde68a; }
.more { width: 84px; font-size: 13px; font-weight: 650; }
.spin { animation: plant-spin 1s linear infinite; }
@keyframes plant-spin { to { transform: rotate(1turn); } }
@media (max-width: 640px) {
  header { gap: 8px; padding-left: 12px; }
  .counter small { display: none; }
  .step { width: 44px; height: 48px; }
  .previous { left: 6px; }
  .next { right: 6px; }
  .facts { gap: 6px 10px; max-height: 32dvh; padding: 8px 12px; font-size: 13px; overflow-y: auto; }
  .license, .record { min-height: 44px; }
  .record { margin-left: 0; }
  .thumb { width: 56px; height: 56px; }
  .more { width: 76px; }
}
@media (prefers-reduced-motion: reduce) { .spin { animation: none; } .control { transition: none; } }
</style>
