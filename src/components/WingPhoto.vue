<script setup>
import { computed, shallowRef, watch } from 'vue'
import FallbackImage from './FallbackImage.vue'
import { useGalleryViewOptions } from '../composables/useGalleryViewOptions'
import { useWingFrame, useWingPhoto } from '../composables/useWingPhoto'
import { getImageUrlCandidates, getProxyState } from '../utils/imageProxy'

const props = defineProps({
  specimen: Object,
  butterfly: { type: Boolean, default: true },
  candidates: Array,
  width: { type: Number, default: 400 },
  fallbackStyle: Object,
})
const emit = defineEmits(['load', 'error'])
const { zoomWings } = useGalleryViewOptions()
const image = shallowRef(null)
const url = computed(() => props.specimen?.image_url)
const { info, filterId, fileId } = useWingPhoto(() => props.butterfly ? props.specimen : null, () => !!image.value)
const transform = useWingFrame(image, () => zoomWings.value ? info.value.boxes : null)

// Keep the fallback order stable during individual tier failures.
const urls = shallowRef([])
watch([url, () => props.candidates, () => props.width, getProxyState().mode], () => {
  urls.value = props.candidates ?? getImageUrlCandidates(url.value, { width: props.width })
}, { immediate: true })
watch(url, () => { image.value = null })

function onLoad(event) {
  image.value = event.target
  emit('load', event)
}

function onError(event) {
  image.value = null
  emit('error', event)
}

const style = computed(() => {
  const filter = filterId.value ? `url(#${filterId.value})` : ''
  // Catalog crops remain useful on field photos and sheets without a detection.
  if (!info.value.boxes.length && props.fallbackStyle) return { ...props.fallbackStyle, filter }
  if (!fileId.value) return {}
  return { objectFit: 'contain', transform: transform.value, filter }
})
</script>

<template>
  <FallbackImage :key="url" :candidates="urls" :style="style"
    @load="onLoad" @error="onError" />
</template>
