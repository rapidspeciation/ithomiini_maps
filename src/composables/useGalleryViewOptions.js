import { reactive, toRefs } from 'vue'

export const GALLERY_VIEW_DEFAULTS = Object.freeze({
  zoomWings: true,
  calibrateColors: true,
})

const state = reactive({ ...GALLERY_VIEW_DEFAULTS })

export function resetGalleryViewOptionsForTest() {
  Object.assign(state, GALLERY_VIEW_DEFAULTS)
}

export function useGalleryViewOptions() {
  return toRefs(state)
}
