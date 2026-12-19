import { computed, ref, watch } from 'vue'
import { extractGoogleDriveFileId } from '../utils/imageProxy'
import { computeWingFrameTransform } from '../utils/wingBoxes'
import { useGalleryViewOptions } from './useGalleryViewOptions'
import { ensureWingBoxes, getSpecimenWingInfo } from './useWingBoxes'
import { ensureColorLuts, retainColorFilter, releaseColorFilter, useColorCalibration } from './useColorCalibration'

// Keep the primary URL on the gallery record for selection and navigation.
export function ventralPhoto(specimen) {
  const url = specimen?.ventral_image_url
  return url && url !== specimen.image_url ? { id: specimen.id, image_url: url } : null
}

// Match the pictured file, even when a record borrows another individual's photo.
// Lazy thumbnails only retain SVG definitions once the browser loads the image.
export function useWingPhoto(specimen, visible = () => true) {
  const { zoomWings, calibrateColors } = useGalleryViewOptions()
  const { lutMap } = useColorCalibration()
  const fileId = computed(() => extractGoogleDriveFileId(specimen()?.image_url))
  const info = computed(() => getSpecimenWingInfo(specimen()))
  const filterId = ref(null)

  watch([fileId, zoomWings, calibrateColors], ([file, zoom, color]) => {
    if (!file) return
    if (zoom || color) ensureWingBoxes()
    if (color) ensureColorLuts()
  }, { immediate: true })

  watch([() => info.value.photoKey, calibrateColors, lutMap, visible], ([key, color, map, shown], _, cleanup) => {
    const id = key && color && map && shown ? retainColorFilter(key) : null
    filterId.value = id
    if (id) cleanup(() => releaseColorFilter(id))
  }, { immediate: true })
  return { info, filterId, fileId }
}

// A contained photo can have letterboxing on either axis. Translate relative
// to the actual photo dimensions, then scale about the viewport's centre.
export function useWingFrame(image, boxes) {
  const transform = ref('')
  watch([image, boxes], ([el, rows], _, cleanup) => {
    transform.value = ''
    if (!el || !rows?.length) return
    function measure() {
      const { clientWidth: width, clientHeight: height, naturalWidth, naturalHeight } = el
      if (!width || !height || !naturalWidth || !naturalHeight) return
      const fit = Math.min(width / naturalWidth, height / naturalHeight)
      const frame = computeWingFrameTransform({
        boxes: rows, imgWidth: naturalWidth * fit, imgHeight: naturalHeight * fit,
        naturalWidth, containerWidth: width, containerHeight: height, fit: 0.92,
      })
      transform.value = frame ? `scale(${frame.scale}) translate(${frame.x}px, ${frame.y}px)` : ''
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    cleanup(() => observer.disconnect())
  }, { flush: 'post' })
  return transform
}
