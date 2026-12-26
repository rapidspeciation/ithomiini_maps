<script setup>
import { computed, inject, ref, watch, watchEffect } from 'vue'
import { Images, Leaf } from 'lucide-vue-next'
import { online } from '../../utils/connectivity'
import { toSlide } from '../../utils/hostPlantGuide/photoSlides'

/** A plant's lead photo with its credit. A click opens all its photos. */
const props = defineProps({
  photo: { type: Object, default: null }, // { slug, name, thumb, total }
  name: { type: String, required: true },
})
const guide = inject('hostPlantGuide')
const failed = ref(false)
watchEffect(() => guide.thumbs.preparePreview(props.photo))
const src = computed(() => (props.photo ? guide.thumbs.src(props.photo) : null))
watch(src, () => { failed.value = false })

const text = computed(() => guide.text.value)
const total = computed(() => props.photo?.total || (props.photo?.thumb ? 1 : 0))
// Offline a click can only show the photo saved with the pack.
const count = computed(() => (online.value ? total.value : Number(Boolean(props.photo) && guide.thumbs.saved(props.photo))))
const countText = computed(() => (!online.value ? text.value.photoSaved
  : count.value > 1 && src.value ? text.value.photosMore(count.value - 1) : text.value.photosOnly(count.value)))
const credit = computed(() => {
  const found = props.photo && guide.thumbs.credit(props.photo)
  if (!found) return ''
  const { creator, rights, collection, license } = toSlide(found)
  // The Smithsonian names the machine that scanned the sheet.
  const by = creator === 'Conveyor Belt' && collection ? `${creator} (${collection})` : creator || rights || collection
  return [by, license].filter(Boolean).join(', ')
})
</script>

<template>
  <figure class="plant-thumb">
    <button v-if="count" type="button" class="frame" data-photos :aria-label="`${text.openPhotos(name)} (${count})`" @click="guide.openPhotos(photo, name)">
      <img v-if="src && !failed" :src="src" :width="photo.thumb?.w" :height="photo.thumb?.h" alt="" loading="lazy" decoding="async" @error="failed = true" />
      <Leaf v-else :size="30" aria-hidden="true" />
      <span class="count"><Images :size="13" aria-hidden="true" />{{ countText }}</span>
    </button>
    <div v-else class="frame none"><Leaf :size="26" aria-hidden="true" /><span>{{ total ? text.photoNeedsConnection : text.noPhoto }}</span></div>
    <figcaption v-if="count && (credit || photo.name !== name)" data-text>
      <template v-if="photo.name !== name">{{ text.photoOf(photo.name) }}<br /></template><span class="credit" :title="credit">{{ credit }}</span>
    </figcaption>
  </figure>
</template>

<style scoped>
.plant-thumb { width: 124px; min-width: 0; }
.frame { position: relative; display: grid; place-items: center; width: 100%; height: 124px; padding: 0; border: 1px solid var(--color-border-control); border-radius: 9px; color: var(--color-text-muted); background: var(--color-bg-tertiary); overflow: hidden; }
button.frame { cursor: pointer; }
.none { align-content: center; gap: 6px; padding: 8px; border-style: dashed; font-size: 12px; line-height: 1.3; text-align: center; }
img { width: 100%; height: 100%; object-fit: cover; transition: transform 0.25s; }
button.frame:hover img { transform: scale(1.06); }
button.frame:focus-visible { outline: 3px solid var(--color-focus); outline-offset: 2px; }
.count { position: absolute; white-space: nowrap; right: 5px; bottom: 5px; display: inline-flex; align-items: center; gap: 4px; padding: 2px 7px; border-radius: 7px; color: #fff; background: rgb(0 0 0 / 0.76); font-size: 12px; font-weight: 650; }
figcaption { margin-top: 4px; color: var(--color-text-muted); font-size: 12px; line-height: 1.3; }
.credit { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 4; overflow: hidden; overflow-wrap: anywhere; }
@media (prefers-reduced-motion: reduce) { img { transition: none; } }
</style>
