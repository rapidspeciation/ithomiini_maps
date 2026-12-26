<script setup>
import { online } from '../utils/connectivity'
import { ref, computed, onMounted, onUnmounted, watch, nextTick } from 'vue'
import { useMediaQuery } from '@vueuse/core'
import { useDataStore } from '../stores/data'
import { useHostPlantStore } from '../stores/hostPlants'
import { getImageUrlCandidates, notifyTierFailed, notifyTierLoaded, getProxyState, checkWsrvForUrl, extractGoogleDriveFileId } from '../utils/imageProxy'
import { useGalleryData } from '../composables/useGalleryData'
import { useHostPlantGalleryData } from '../composables/useHostPlantGalleryData'
import { useGalleryViewOptions } from '../composables/useGalleryViewOptions'
import { useWingBoxes } from '../composables/useWingBoxes'
import { useColorCalibration } from '../composables/useColorCalibration'
import { computeWingFrameTransform } from '../utils/wingBoxes'
import { evaluatePairSplitEligibility } from '../utils/wingComposite'
import { panzoomInteractionMode, SCALE_EPSILON, shouldPanzoomCapturePointer } from '../utils/photoInteraction'
import GallerySidebar from './GallerySidebar.vue'
import GalleryThumbnailStrip from './GalleryThumbnailStrip.vue'
import GalleryPhotoLightbox from './GalleryPhotoLightbox.vue'
import HostPlantPhotoLightbox from './HostPlantPhotoLightbox.vue'
import WingPhoto from './WingPhoto.vue'
import SplitWingComposite from './SplitWingComposite.vue'
import { useWingPhoto, ventralPhoto } from '../composables/useWingPhoto'
import PanzoomImport from '@panzoom/panzoom'
const createPanzoom = typeof PanzoomImport === 'function'
  ? PanzoomImport
  : (PanzoomImport?.default || globalThis.Panzoom)
import { trapTabKey } from '../utils/focusTrap'

const store = useDataStore()
const hostPlantStore = useHostPlantStore()
const props = defineProps({
  initialMode: {
    type: String,
    default: 'butterflies',
  },
})
const emit = defineEmits(['close'])
const proxyState = getProxyState()
const galleryMode = ref(props.initialMode === 'host-plants' ? 'host-plants' : 'butterflies')

const galleryItemKey = (item) => item?.gallery_id || `${item?.id || ''}|${item?.image_url || ''}`

// Gallery data from composable
// The popup can borrow a photo from a filtered-out record or the lazy
// image supplement. Open that one source without widening the map filters.
const requested = store.gallerySelection
const matchesPhoto = item => String(item.id) === String(requested.individualId) &&
  item.image_url === requested.photoUrl
const outsidePhoto = requested?.photoUrl &&
  !store.filteredGeoJSON?.features.some(f => matchesPhoto(f.properties))
  ? store.allFeatures.find(matchesPhoto) || store.imageSupplement.find(matchesPhoto)
  : null
const butterflyGallery = useGalleryData(store, outsidePhoto)
const hostPlantGallery = useHostPlantGalleryData(hostPlantStore)
const activeGallery = computed(() => galleryMode.value === 'host-plants' ? hostPlantGallery : butterflyGallery)
const allFilteredIndividuals = computed(() => activeGallery.value.allFilteredIndividuals.value)
const specimensWithImages = computed(() => activeGallery.value.specimensWithImages.value)
const groupedBySpecies = computed(() => activeGallery.value.groupedBySpecies.value)
const speciesList = computed(() => activeGallery.value.speciesList.value)
const totalSpecies = computed(() => activeGallery.value.totalSpecies.value)
const totalIndividuals = computed(() => activeGallery.value.totalIndividuals.value)
const allFilteredTotal = computed(() => activeGallery.value.allFilteredTotal.value)
const allFilteredWithoutImages = computed(() => activeGallery.value.allFilteredWithoutImages.value)
const totalSubspeciesCount = computed(() => activeGallery.value.totalSubspeciesCount.value)
const groupedThumbnails = computed(() => activeGallery.value.groupedThumbnails.value)
const isUnfilteredHostGallery = computed(() =>
  galleryMode.value === 'host-plants' && hostPlantStore.selectedTaxonSlugs.length === 0
)
const isHostGalleryLoading = computed(() =>
  galleryMode.value === 'host-plants' &&
  (
    hostPlantStore.loading ||
    hostPlantStore.galleryLoading ||
    (!hostPlantStore.galleryDataset && !hostPlantStore.galleryError)
  )
)

// Gallery state
// Start the requested photo immediately so opening from a species card
// does not start and cancel an unrelated full-resolution image download.
const currentIndex = ref(requested?.photoUrl && galleryMode.value === 'butterflies'
  ? Math.max(0, specimensWithImages.value.findIndex(matchesPhoto))
  : 0)
const isLoading = ref(true)
const loadError = ref(false)
const zoomLevel = ref(1)
const baseScale = ref(1)
const basePan = ref({ x: 0, y: 0 })
const currentPan = ref({ x: 0, y: 0 })
const isPanned = ref(false)
const canResetView = computed(() =>
  Math.abs(zoomLevel.value - baseScale.value) > SCALE_EPSILON
  || Math.abs(currentPan.value.x - basePan.value.x) > 2
  || Math.abs(currentPan.value.y - basePan.value.y) > 2
)

// Wing zoom, ColorChecker calibration, & D/V split mode (defaults: zoom ON, color ON, split ON)
const { zoomWings, calibrateColors, pairViewMode } = useGalleryViewOptions()
const { boxStatus, splitMetaStatus, ensureWingSplitMeta } = useWingBoxes()
const { lutStatus, hasColorLut } = useColorCalibration()
const lightboxOpen = ref(false)

// Sidebar state
const selectedSpecies = ref(null)
const selectedSubspecies = ref(null)

// Mobile: the filter/info sidebar opens as a slide-in drawer.
const showMobileGallerySidebar = ref(false)

// Thumbnail strip state - all collapsed by default (populated on mount)
const collapsedSpecies = ref(new Set())
const collapsedSubspecies = ref(new Set())
const thumbnailStripRef = ref(null)
const stripInitialized = ref(false)
const skipAutoExpand = ref(false)

// Refs
const imageContainer = ref(null)
const imageEl = ref(null)
const displayedImageUrl = ref('')

// Panzoom instance
let panzoomInstance = null
let panzoomElement = null
let panzoomAbortController = null
let panzoomInitTimer = null
let imageLoadAttempt = 0
let directFallbackTimer = null
let directFallbackProbes = []

const syncInteractionMode = (pz = panzoomInstance, scale = pz?.getScale?.() ?? zoomLevel.value) => {
  if (!pz) return
  const { disablePan, touchAction, cursor } = panzoomInteractionMode(scale, baseScale.value)
  pz.setOptions({ disablePan, touchAction, cursor })
  if (panzoomElement) {
    panzoomElement.style.touchAction = touchAction
    panzoomElement.style.cursor = cursor
  }
}

const updatePanState = () => {
  const pan = panzoomInstance?.getPan?.() || {}
  const x = Number(pan.x ?? 0)
  const y = Number(pan.y ?? 0)
  currentPan.value = { x, y }
  isPanned.value = Math.abs(x - basePan.value.x) > 2 || Math.abs(y - basePan.value.y) > 2
}

const handlePanzoomZoom = () => {
  const scale = panzoomInstance?.getScale?.() ?? zoomLevel.value
  zoomLevel.value = scale
  updatePanState()
  syncInteractionMode(panzoomInstance, scale)
}

const handlePanzoomPan = () => {
  updatePanState()
}

const handlePanzoomStart = (e) => {
  if (e.detail?.originalEvent?.pointerType === 'mouse' && panzoomInstance && !panzoomInstance.getOptions().disablePan && panzoomElement) {
    panzoomElement.style.cursor = 'grabbing'
  }
}

const handlePanzoomEnd = () => {
  syncInteractionMode(panzoomInstance, panzoomInstance?.getScale?.() ?? zoomLevel.value)
}

const handlePanzoomReset = () => {
  if ((panzoomInstance?.getScale?.() ?? 1) > 1 + SCALE_EPSILON) return
  baseScale.value = 1
  basePan.value = { x: 0, y: 0 }
  zoomLevel.value = 1
  currentPan.value = { x: 0, y: 0 }
  isPanned.value = false
  syncInteractionMode(panzoomInstance, 1)
}

const destroyPanzoom = () => {
  if (panzoomInitTimer) {
    clearTimeout(panzoomInitTimer)
    panzoomInitTimer = null
  }
  if (panzoomAbortController) {
    panzoomAbortController.abort()
    panzoomAbortController = null
  }
  if (panzoomElement) {
    panzoomElement.removeEventListener('panzoomzoom', handlePanzoomZoom)
    panzoomElement.removeEventListener('panzoompan', handlePanzoomPan)
    panzoomElement.removeEventListener('panzoomstart', handlePanzoomStart)
    panzoomElement.removeEventListener('panzoomend', handlePanzoomEnd)
    panzoomElement.removeEventListener('panzoomreset', handlePanzoomReset)
    panzoomElement = null
  }
  if (panzoomInstance) {
    panzoomInstance.destroy()
    panzoomInstance = null
  }
}

const clearDirectFallbackTimer = () => {
  if (directFallbackTimer) {
    clearTimeout(directFallbackTimer)
    directFallbackTimer = null
  }
}

const clearDirectFallbackProbes = () => {
  directFallbackProbes.forEach(img => {
    img.onload = null
    img.onerror = null
    img.src = ''
  })
  directFallbackProbes = []
}

const ensureHostPlantGalleryData = async () => {
  if (galleryMode.value !== 'host-plants') return
  await hostPlantStore.loadMetadata()
  await hostPlantStore.loadGallery()
  const sample = hostPlantGallery.specimensWithImages.value.find(item => item.image_url)
  if (sample?.image_url && online.value) checkWsrvForUrl(sample.image_url)
}

const setGalleryMode = async (mode) => {
  const nextMode = mode === 'host-plants' ? 'host-plants' : 'butterflies'
  if (galleryMode.value === nextMode) return
  galleryMode.value = nextMode
  currentIndex.value = 0
  selectedSpecies.value = null
  selectedSubspecies.value = null
  stripInitialized.value = false
  await ensureHostPlantGalleryData()
  resetView()
  nextTick(() => {
    initializeThumbnailStrip()
    initializeSidebarFromCurrent({ expandCurrent: !isUnfilteredHostGallery.value })
  })
}

// Get subspecies list for selected species
const subspeciesList = computed(() => {
  if (!selectedSpecies.value || !groupedBySpecies.value[selectedSpecies.value]) {
    return []
  }
  const speciesGroup = groupedBySpecies.value[selectedSpecies.value]
  return Object.entries(speciesGroup.subspecies)
    .map(([name, data]) => ({
      name,
      count: data.count,
      hasPhoto: data.individuals.some(i => i.image_url)
    }))
    .filter(s => s.hasPhoto)
    .sort((a, b) => b.count - a.count)
})

// Get individuals list for selected species+subspecies (only those with images)
const individualsList = computed(() => {
  if (!selectedSpecies.value || !groupedBySpecies.value[selectedSpecies.value]) {
    return specimensWithImages.value
  }
  const speciesGroup = groupedBySpecies.value[selectedSpecies.value]

  if (selectedSubspecies.value && speciesGroup.subspecies[selectedSubspecies.value]) {
    return speciesGroup.subspecies[selectedSubspecies.value].individuals.filter(i => i.image_url)
  }

  return Object.values(speciesGroup.subspecies)
    .flatMap(s => s.individuals)
    .filter(i => i.image_url)
})

// Handle species selection
const selectSpecies = (species) => {
  selectedSpecies.value = species

  if (species && groupedBySpecies.value[species]) {
    const speciesGroup = groupedBySpecies.value[species]
    const subspeciesNames = Object.keys(speciesGroup.subspecies)

    const sortedSubspecies = subspeciesNames
      .map(name => ({
        name,
        hasPhoto: speciesGroup.subspecies[name].individuals.some(i => i.image_url)
      }))
      .filter(s => s.hasPhoto)

    if (sortedSubspecies.length > 0) {
      selectedSubspecies.value = sortedSubspecies[0].name
    } else {
      selectedSubspecies.value = null
    }
  } else {
    selectedSubspecies.value = null
  }

  updateCurrentIndexFromSelection()
}

// Handle subspecies selection
const selectSubspecies = (subspecies) => {
  selectedSubspecies.value = subspecies
  updateCurrentIndexFromSelection()
}

// Update currentIndex when species/subspecies selection changes
const updateCurrentIndexFromSelection = () => {
  const list = individualsList.value
  if (list.length > 0) {
    const firstIndividual = list[0]
    const idx = specimensWithImages.value.findIndex(s => galleryItemKey(s) === galleryItemKey(firstIndividual))
    if (idx >= 0) {
      currentIndex.value = idx
      resetView()
    }
  }
}

// Handle individual selection (by per-photo gallery key)
// When autoExpand is false, the group won't auto-expand when selecting
const selectIndividual = (key, autoExpand = true) => {
  if (!autoExpand) {
    skipAutoExpand.value = true
  }
  const idx = specimensWithImages.value.findIndex(s => galleryItemKey(s) === key)
  if (idx >= 0) {
    if (idx === currentIndex.value) {
      if (!autoExpand) skipAutoExpand.value = false
      return
    }
    currentIndex.value = idx
    resetView()
  }
}

// Initialize sidebar selection from current specimen
const initializeSidebarFromCurrent = ({ expandCurrent = true } = {}) => {
  const specimen = currentSpecimen.value
  if (!specimen) return

  selectedSpecies.value = specimen.scientific_name
  selectedSubspecies.value = specimen.subspecies

  if (expandCurrent) {
    expandOnly(specimen.scientific_name, specimen.subspecies)
  }
}

// Subspecies count for sidebar
const subspeciesCount = computed(() => subspeciesList.value.length)

// Initialize all species/subspecies as collapsed
const collapseAll = () => {
  const allSpecies = new Set()
  const allSubspecies = new Set()

  groupedThumbnails.value.forEach(speciesGroup => {
    allSpecies.add(speciesGroup.name)
    speciesGroup.subspecies.forEach(subspGroup => {
      allSubspecies.add(`${speciesGroup.name}|${subspGroup.name}`)
    })
  })

  collapsedSpecies.value = allSpecies
  collapsedSubspecies.value = allSubspecies
}

// Expand only a specific species and subspecies (keeping others collapsed)
const expandOnly = (species, subspecies) => {
  // Start with all collapsed
  collapseAll()

  // Expand the target species
  if (species) {
    const newSpeciesSet = new Set(collapsedSpecies.value)
    newSpeciesSet.delete(species)
    collapsedSpecies.value = newSpeciesSet
  }

  // Expand the target subspecies
  if (species && subspecies) {
    const key = `${species}|${subspecies}`
    const newSubspSet = new Set(collapsedSubspecies.value)
    newSubspSet.delete(key)
    collapsedSubspecies.value = newSubspSet
  }
}

// Toggle collapsed state for species
const toggleSpeciesCollapse = (speciesName) => {
  const newSet = new Set(collapsedSpecies.value)
  if (newSet.has(speciesName)) {
    newSet.delete(speciesName)
    const group = groupedThumbnails.value.find(item => item.name === speciesName)
    if (group?.subspecies?.length === 1) {
      const onlySubspecies = group.subspecies[0]
      const subspSet = new Set(collapsedSubspecies.value)
      subspSet.delete(`${speciesName}|${onlySubspecies.name}`)
      collapsedSubspecies.value = subspSet
    }
  } else {
    newSet.add(speciesName)
  }
  collapsedSpecies.value = newSet
}

// Toggle collapsed state for subspecies
const toggleSubspeciesCollapse = (key) => {
  const newSet = new Set(collapsedSubspecies.value)
  if (newSet.has(key)) {
    newSet.delete(key)
  } else {
    newSet.add(key)
  }
  collapsedSubspecies.value = newSet
}

// Position thumbnail strip to show active thumbnail (instant, no animation)
const positionToActiveThumbnail = () => {
  thumbnailStripRef.value?.positionToActiveThumbnail()
}

// Location name from current individual
const locationName = computed(() => {
  const point = currentSpecimen.value
  return point?.collection_location || point?.locality || point?.location || null
})

// Coordinates from current individual
const coordinates = computed(() => {
  const point = currentSpecimen.value
  if (point?.lat && point?.lng) {
    return { lat: point.lat, lng: point.lng }
  }
  if (point?.latitude && point?.longitude) {
    return { lat: point.latitude, lng: point.longitude }
  }
  return null
})


const currentHostSlug = computed(() => currentSpecimen.value?.host_taxon_slug || null)
const currentHostGalleryIndex = computed(() => {
  const slug = currentHostSlug.value
  return slug ? hostPlantStore.galleryIndexCache?.[slug] : null
})
const currentHostLoadedLimit = computed(() => {
  const slug = currentHostSlug.value
  return slug ? (hostPlantStore.galleryVisibleLimitBySlug?.[slug] || 0) : 0
})
const currentHostTotalImages = computed(() => currentHostGalleryIndex.value?.total_images || 0)
const canLoadMoreHostImages = computed(() =>
  galleryMode.value === 'host-plants' &&
  currentHostSlug.value &&
  currentHostTotalImages.value > currentHostLoadedLimit.value
)
const loadMoreHostImages = async (slug = currentHostSlug.value) => {
  if (!slug) return
  const speciesSnapshot = new Set(collapsedSpecies.value)
  const subspeciesSnapshot = new Set(collapsedSubspecies.value)
  const selectedSpeciesSnapshot = selectedSpecies.value
  const selectedSubspeciesSnapshot = selectedSubspecies.value
  await hostPlantStore.loadMoreGalleryForSlug(slug, 10)
  collapsedSpecies.value = speciesSnapshot
  collapsedSubspecies.value = subspeciesSnapshot
  selectedSpecies.value = selectedSpeciesSnapshot
  selectedSubspecies.value = selectedSubspeciesSnapshot
}

const hostPhotoOrderOptions = computed(() =>
  hostPlantStore.galleryPhotoContextOrder
    .map(key => hostPlantStore.galleryPhotoContextOptions.find(option => option.key === key))
    .filter(Boolean)
)

const moveHostPhotoOrder = (key, direction) => {
  hostPlantStore.moveGalleryPhotoContext(key, direction)
  nextTick(() => {
    initializeThumbnailStrip()
    initializeSidebarFromCurrent({ expandCurrent: !isUnfilteredHostGallery.value })
  })
}

// Current specimen
const currentSpecimen = computed(() => {
  return specimensWithImages.value[currentIndex.value] || null
})

// Wing bounding box + exact dorsal/ventral photoKey for current butterfly specimen
const { info: currentWingInfo, filterId: activeColorFilterId } = useWingPhoto(
  () => galleryMode.value === 'butterflies' ? currentSpecimen.value : null,
)

const ventral = computed(() => galleryMode.value === 'butterflies' ? ventralPhoto(currentSpecimen.value) : null)
const ventralOnly = computed(() =>
  galleryMode.value === 'butterflies' && !ventral.value && currentSpecimen.value?.image_side === 'ventral'
)
const { info: ventralInfo, filterId: ventralFilterId } = useWingPhoto(() => ventral.value)
const pairSplitEval = computed(() => {
  if (!ventral.value) return { eligible: false, requiresMirror: false }
  return evaluatePairSplitEligibility({
    dorsalInfo: currentWingInfo.value,
    ventralInfo: ventralInfo.value,
    splitMetaStatus: splitMetaStatus.value,
  })
})
const isCompactViewport = useMediaQuery('(max-width: 767.98px)')
const canSplitCurrent = computed(() => pairSplitEval.value.eligible)
const pairRequiresMirrorCurrent = computed(() => pairSplitEval.value.requiresMirror)
const effectivePairViewMode = computed(() => (
  pairViewMode.value === 'auto'
    ? (isCompactViewport.value ? 'split' : 'side-by-side')
    : pairViewMode.value
))
// Never mirror handwritten tray labels in full-photo mode: fall back to unmirrored side-by-side
// when Zoom to wings is off for a mirrored 2-wing pair, restoring Split when Zoom to wings returns.
const isSplitPairView = computed(() => Boolean(
  ventral.value && canSplitCurrent.value && effectivePairViewMode.value === 'split' &&
  !(pairRequiresMirrorCurrent.value && !zoomWings.value)
))
const pairKey = computed(() => ventral.value && `${currentSpecimen.value.image_url}|${ventral.value.image_url}`)
const pairStatus = ref({})
const lightboxSide = ref('')
const lightboxSrc = ref('')
const lightboxVentral = computed(() => lightboxSide.value === 'Ventral')
const lightboxFilter = computed(() => lightboxVentral.value ? ventralFilterId.value : activeColorFilterId.value)
const lightboxInfo = computed(() => lightboxVentral.value ? ventralInfo.value : currentWingInfo.value)
const lightboxPhoto = computed(() => lightboxVentral.value ? ventral.value : currentSpecimen.value)
const lightboxInitialView = computed(() => {
  if (!ventral.value) return ''
  if (lightboxSide.value === 'Ventral') return 'ventral'
  if (lightboxSide.value === 'Dorsal') return 'dorsal'
  return canSplitCurrent.value ? 'split' : 'dorsal'
})
const hasWingBoxForCurrent = computed(() => currentWingInfo.value.boxes.length + ventralInfo.value.boxes.length > 0)
const hasColorLutForCurrent = computed(() =>
  [currentWingInfo.value, ventralInfo.value].some(info => info.photoKey && hasColorLut(info.photoKey))
)

const originalColorSide = computed(() => {
  if (!ventral.value || !calibrateColors.value || boxStatus.value !== 'ready' || lutStatus.value !== 'ready') return null
  if (Boolean(activeColorFilterId.value) === Boolean(ventralFilterId.value)) return null
  return activeColorFilterId.value ? 'Ventral' : 'Dorsal'
})
const colorNote = side => originalColorSide.value === side ? ' · Original color' : ''
const shortColorNote = side => originalColorSide.value === side ? '· orig' : ''

const zoomIndexLoading = computed(() => boxStatus.value === 'loading')
const zoomIndexFailed = computed(() => boxStatus.value === 'error')
const zoomUnavailableForPhoto = computed(() =>
  boxStatus.value === 'ready' && !hasWingBoxForCurrent.value
)
const zoomUnavailable = computed(() =>
  boxStatus.value === 'empty' || zoomIndexFailed.value || zoomUnavailableForPhoto.value
)
const zoomTitle = computed(() => {
  if (zoomIndexLoading.value) return 'Loading wing crop data…'
  if (zoomIndexFailed.value) return 'Wing crop data failed to load — toggle off and on to retry'
  if (boxStatus.value === 'empty') return 'Wing crop data not available yet'
  if (zoomUnavailableForPhoto.value) return 'No wing box for this photo'
  return 'Automatically zoom in to frame detected butterfly wings'
})
const zoomAriaLabel = computed(() => {
  if (zoomIndexFailed.value) return 'Zoom to wings (failed to load, toggle to retry)'
  if (boxStatus.value === 'empty') return 'Zoom to wings (not available)'
  if (zoomUnavailableForPhoto.value) return 'Zoom to wings (no wing box for this photo)'
  return 'Zoom to wings'
})

const calibrateIndexLoading = computed(() => lutStatus.value === 'loading' || boxStatus.value === 'loading')
const calibrateIndexFailed = computed(() => lutStatus.value === 'error' || boxStatus.value === 'error')
const calibrateIndexEmpty = computed(() => lutStatus.value === 'empty' || boxStatus.value === 'empty')
const calibrateUnavailableForPhoto = computed(() =>
  lutStatus.value === 'ready' && boxStatus.value === 'ready' && !hasColorLutForCurrent.value
)
const calibrateUnavailable = computed(() =>
  calibrateIndexEmpty.value || calibrateIndexFailed.value || calibrateUnavailableForPhoto.value
)
const calibrateTitle = computed(() => {
  if (calibrateIndexLoading.value) return 'Loading color calibration data…'
  if (calibrateIndexFailed.value) return 'Color calibration data failed to load — toggle off and on to retry'
  if (calibrateIndexEmpty.value) return 'Calibration data not available yet'
  if (calibrateUnavailableForPhoto.value) return 'No ColorChecker data for this photo'
  return "Normalize exposure and white balance using each photo's ColorChecker card"
})
const calibrateAriaLabel = computed(() => {
  if (calibrateIndexFailed.value) return 'Calibrate colors (failed to load, toggle to retry)'
  if (calibrateIndexEmpty.value) return 'Calibrate colors (not available)'
  if (calibrateUnavailableForPhoto.value) return 'Calibrate colors (no ColorChecker data for this photo)'
  return 'Calibrate colors'
})

// ALWAYS return a style object (never null): binding null makes Vue remove the entire
// style attribute on the <img>, which would wipe Panzoom's inline transform/cursor/touchAction.
const imageFilterStyle = computed(() => ({
  filter: activeColorFilterId.value ? `url(#${activeColorFilterId.value})` : '',
}))

const lightboxCaption = computed(() => {
  const s = currentSpecimen.value
  if (!s) return ''
  return [s.scientific_name, s.subspecies, s.id, ventralOnly.value ? 'Ventral' : lightboxSide.value].filter(Boolean).join(' · ')
})

const currentImageCandidates = computed(() => {
  if (ventral.value) return [] // Each WingPhoto manages its own fallback candidates.
  void proxyState.mode.value
  void proxyState.tierStatus.value
  return currentSpecimen.value?.image_url
    ? getImageUrlCandidates(currentSpecimen.value.image_url, { width: 2000 })
    : []
})

let speculativeRaceWinnerUrl = ''
let speculativeRaceSpecimenUrl = ''

const startDirectFallbackRace = (attemptId, specimenUrl, primaryUrl, candidates) => {
  clearDirectFallbackTimer()
  clearDirectFallbackProbes()
  const fallbacks = candidates.filter(url => url && url !== primaryUrl)
  if (!primaryUrl || fallbacks.length === 0) return

  directFallbackTimer = setTimeout(() => {
    let settled = false
    fallbacks.forEach(url => {
      const probe = new Image()
      directFallbackProbes.push(probe)
      probe.referrerPolicy = 'no-referrer'
      probe.onload = () => {
        if (settled || attemptId !== imageLoadAttempt || !isLoading.value) return
        settled = true
        clearDirectFallbackProbes()
        // Speculative race win (slow network, NOT an explicit HTTP error): switch to the
        // faster candidate without calling notifyTierFailed on primaryUrl so a slow phone
        // link never blacklists R2 for this photo, and remember the winner so subsequent
        // tier-status updates don't blank the photo and restart the slow primary.
        speculativeRaceWinnerUrl = url
        speculativeRaceSpecimenUrl = specimenUrl
        displayedImageUrl.value = url
      }
      probe.onerror = () => {
        if (attemptId !== imageLoadAttempt) return
        notifyTierFailed(url)
      }
      probe.src = url
    })
  }, 3000)
}

const startImageLoad = ({ force = false } = {}) => {
  const specimenUrl = ventral.value ? '' : currentSpecimen.value?.image_url || ''
  const candidates = currentImageCandidates.value
  const primaryUrl = candidates[0] || ''
  const keepRaceWinner = Boolean(
    !force
    && specimenUrl
    && specimenUrl === speculativeRaceSpecimenUrl
    && speculativeRaceWinnerUrl
    && displayedImageUrl.value === speculativeRaceWinnerUrl
    && !loadError.value
    && candidates.includes(displayedImageUrl.value)
  )
  if (keepRaceWinner) {
    return
  }
  if (!force && primaryUrl && primaryUrl === displayedImageUrl.value && !loadError.value) {
    return
  }
  speculativeRaceWinnerUrl = ''
  speculativeRaceSpecimenUrl = ''
  imageLoadAttempt += 1
  const attemptId = imageLoadAttempt
  clearDirectFallbackTimer()
  clearDirectFallbackProbes()
  displayedImageUrl.value = primaryUrl

  if (!specimenUrl || !primaryUrl) {
    isLoading.value = false
    loadError.value = Boolean(specimenUrl)
    return
  }

  isLoading.value = true
  loadError.value = false
  startDirectFallbackRace(attemptId, specimenUrl, primaryUrl, candidates)
}

// Navigation
const hasPrev = computed(() => currentIndex.value > 0)
const hasNext = computed(() => currentIndex.value < specimensWithImages.value.length - 1)

const goToPrev = () => {
  if (hasPrev.value) {
    currentIndex.value--
    resetView()
  }
}

const goToNext = () => {
  if (hasNext.value) {
    currentIndex.value++
    resetView()
  }
}

const goToIndex = (idx) => {
  currentIndex.value = idx
  resetView()
}

// Reset view state
const resetView = () => {
  isLoading.value = true
  loadError.value = false
  baseScale.value = 1
  basePan.value = { x: 0, y: 0 }
  zoomLevel.value = 1
  currentPan.value = { x: 0, y: 0 }
  isPanned.value = false
  startImageLoad({ force: true })
  // Reset panzoom if it exists
  if (panzoomInstance) {
    panzoomInstance.reset({ animate: false })
  }
}

const applyWingFrame = ({ animate = false } = {}) => {
  const pz = panzoomInstance
  const el = imageEl.value
  if (!pz || !el) return

  if (ventral.value || galleryMode.value !== 'butterflies' || !zoomWings.value || !currentWingInfo.value.boxes.length) {
    baseScale.value = 1
    basePan.value = { x: 0, y: 0 }
    pz.reset({ animate, silent: true })
    zoomLevel.value = 1
    currentPan.value = { x: 0, y: 0 }
    isPanned.value = false
    syncInteractionMode(pz, 1)
    return
  }

  const imgWidth = el.offsetWidth || el.naturalWidth
  const imgHeight = el.offsetHeight || el.naturalHeight
  const containerWidth = imageContainer.value?.clientWidth || imgWidth
  const containerHeight = imageContainer.value?.clientHeight || imgHeight
  const frame = computeWingFrameTransform({
    boxes: currentWingInfo.value.boxes,
    imgWidth,
    imgHeight,
    naturalWidth: el.naturalWidth || 0,
    containerWidth,
    containerHeight,
    fit: 0.88,
  })

  if (!frame) {
    baseScale.value = 1
    basePan.value = { x: 0, y: 0 }
    pz.reset({ animate, silent: true })
    zoomLevel.value = 1
    currentPan.value = { x: 0, y: 0 }
    isPanned.value = false
    syncInteractionMode(pz, 1)
    return
  }

  baseScale.value = frame.scale
  basePan.value = { x: frame.x, y: frame.y }
  pz.zoom(frame.scale, { animate, silent: true })
  // force: true — pan() is a no-op while disablePan is set, which would leave off-centre wings unframed.
  pz.pan(frame.x, frame.y, { animate, force: true, silent: true })
  zoomLevel.value = frame.scale
  currentPan.value = { x: frame.x, y: frame.y }
  isPanned.value = false
  syncInteractionMode(pz, frame.scale)
}

// Initialize panzoom on image with touch-scroll-preserving pointer forwarding
const initPanzoom = () => {
  if (!imageEl.value) return

  destroyPanzoom()

  const el = imageEl.value
  const pz = createPanzoom(el, {
    maxScale: 8,
    minScale: 1,
    touchAction: 'pan-y',
    disablePan: true,
    cursor: 'zoom-in',
    noBind: true,
    // WingPhoto crops each side independently. Apply the same manual zoom
    // and pan to both outer frames, leaving the divider and badges fixed.
    ...(ventral.value && {
      setTransform(stage, { scale, x, y }) {
        stage.style.setProperty('--pair-transform', `scale(${scale}) translate(${x}px, ${y}px)`)
        stage.style.setProperty('--pair-transition', stage.style.transition)
      },
    }),
  })
  panzoomInstance = pz
  panzoomElement = el

  const ac = new AbortController()
  panzoomAbortController = ac
  const { signal } = ac

  let userInteractedSinceInit = false
  const activeTouchIds = new Set()
  let pendingFirstTouch = null
  const onPzDown = (e) => {
    userInteractedSinceInit = true
    if (e.pointerType === 'touch') {
      activeTouchIds.add(e.pointerId)
      if (!shouldPanzoomCapturePointer({
        pointerType: e.pointerType,
        scale: pz.getScale(),
        baseScale: baseScale.value,
        activeTouchCount: activeTouchIds.size,
      })) {
        pendingFirstTouch = e
        return
      }
      if (pendingFirstTouch) {
        pz.handleDown(pendingFirstTouch)
        pendingFirstTouch = null
      }
    }
    pz.handleDown(e)
  }
  const onPzMove = (e) => { pz.handleMove(e) }
  const onPzUp = (e) => {
    if (e.pointerType === 'touch') {
      activeTouchIds.delete(e.pointerId)
      if (activeTouchIds.size === 0) pendingFirstTouch = null
    }
    pz.handleUp(e)
  }

  el.addEventListener('pointerdown', onPzDown, { signal })
  document.addEventListener('pointermove', onPzMove, { passive: true, signal })
  document.addEventListener('pointerup', onPzUp, { passive: true, signal })
  document.addEventListener('pointercancel', onPzUp, { passive: true, signal })

  // Enable wheel zoom on container
  imageContainer.value?.addEventListener('wheel', handleWheel, { passive: false, signal })

  // Track zoom/pan/interaction changes
  panzoomElement.addEventListener('panzoomzoom', handlePanzoomZoom)
  panzoomElement.addEventListener('panzoompan', handlePanzoomPan)
  panzoomElement.addEventListener('panzoomstart', handlePanzoomStart)
  panzoomElement.addEventListener('panzoomend', handlePanzoomEnd)
  panzoomElement.addEventListener('panzoomreset', handlePanzoomReset)

  applyWingFrame({ animate: false })

  // @panzoom/panzoom schedules an internal setTimeout(0) pan(startX, startY) during construction
  // which emits panzoompan(0, 0) and can temporarily make canResetView true; re-apply the wing crop
  // after that timer unless the user has manually zoomed or started dragging.
  panzoomInitTimer = setTimeout(() => {
    panzoomInitTimer = null
    if (panzoomInstance === pz && zoomWings.value && !userInteractedSinceInit && Math.abs(zoomLevel.value - baseScale.value) <= SCALE_EPSILON) {
      applyWingFrame({ animate: false })
    }
  }, 0)
}

const handleWheel = (e) => {
  if (panzoomInstance) {
    e.preventDefault()
    if (ventral.value) {
      // Zoom around each frame's centre. Normalize line/page wheels to pixels
      // and cap large deltas while preserving fractional trackpad and pinch input.
      if (!e.deltaY) return
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? imageContainer.value.clientHeight : 1
      const delta = e.deltaY * unit * (e.ctrlKey ? 0.01 : 0.002)
      const factor = Math.exp(-Math.max(-0.25, Math.min(0.25, delta)))
      panzoomInstance.zoom(panzoomInstance.getScale() * factor, { animate: false })
    } else panzoomInstance.zoomWithWheel(e)
  }
}

// Click-to-enlarge / lightbox gesture guard (dragging a zoomed photo pans without opening lightbox)
let photoDownAt = null
let photoDragged = false
let clearPhotoDragTimer = null
const DRAG_THRESHOLD_PX = 6

const clearPhotoGesture = () => {
  if (clearPhotoDragTimer) {
    clearTimeout(clearPhotoDragTimer)
    clearPhotoDragTimer = null
  }
  photoDownAt = null
  photoDragged = false
}

const removePhotoGestureListeners = () => {
  window.removeEventListener('pointerup', onPhotoPointerEnd, true)
  window.removeEventListener('pointercancel', onPhotoPointerCancel, true)
}

const onPhotoPointerEnd = () => {
  removePhotoGestureListeners()
  clearPhotoDragTimer = setTimeout(clearPhotoGesture, 0)
}

const onPhotoPointerCancel = () => {
  removePhotoGestureListeners()
  clearPhotoGesture()
}

const onPhotoPointerDown = (e) => {
  if (e.button !== 0 && e.pointerType === 'mouse') return
  clearPhotoGesture()
  photoDownAt = { x: e.clientX, y: e.clientY }
  window.addEventListener('pointerup', onPhotoPointerEnd, { capture: true, once: true })
  window.addEventListener('pointercancel', onPhotoPointerCancel, { capture: true, once: true })
}

const onPhotoPointerMove = (e) => {
  if (!photoDownAt || photoDragged) return
  if (Math.hypot(e.clientX - photoDownAt.x, e.clientY - photoDownAt.y) > DRAG_THRESHOLD_PX) {
    photoDragged = true
  }
}

let lightboxTrigger = null
const openPhotoLightbox = (event) => {
  const trigger = event?.currentTarget
  if (!trigger) return
  const side = trigger.dataset.side
  if (side ? pairStatus.value[side] !== 'ready' : !displayedImageUrl.value || isLoading.value || loadError.value) return
  lightboxTrigger = trigger
  lightboxSide.value = side || ''
  lightboxSrc.value = side ? trigger.currentSrc || trigger.src : displayedImageUrl.value
  lightboxOpen.value = true
}

const closePhotoLightbox = () => {
  lightboxOpen.value = false
  nextTick(() => lightboxTrigger?.focus({ preventScroll: true }))
}

const onPhotoClick = (e) => {
  const moved = photoDownAt ? Math.hypot(e.clientX - photoDownAt.x, e.clientY - photoDownAt.y) : 0
  const wasDragged = photoDragged || moved > DRAG_THRESHOLD_PX
  clearPhotoGesture()
  if (wasDragged) return
  openPhotoLightbox(e)
}

// Image loaded handler
const onImageLoad = (e) => {
  clearDirectFallbackTimer()
  clearDirectFallbackProbes()
  notifyTierLoaded(e?.target?.currentSrc || displayedImageUrl.value)
  isLoading.value = false
  loadError.value = false
  nextTick(() => {
    initPanzoom()
  })
}

const onImageError = () => {
  // In auto/r2 mode, mark the failed tier (per-photo for R2) and retry with next candidate
  const currentUrl = displayedImageUrl.value
  const candidates = currentImageCandidates.value
  const currentCandidateIndex = candidates.indexOf(currentUrl)
  const nextUrl = candidates[currentCandidateIndex + 1]

  if (currentUrl && nextUrl) {
    notifyTierFailed(currentUrl)
    clearDirectFallbackTimer()
    clearDirectFallbackProbes()
    displayedImageUrl.value = nextUrl
    isLoading.value = true
    loadError.value = false
    return
  }

  if (proxyState.mode.value === 'auto' && currentUrl) {
    const ts = proxyState.tierStatus.value
    // Only retry if there's a tier below that isn't blocked yet
    const hasLowerTier =
      (currentUrl.includes('/v1/') && (ts.wsrv !== 'blocked' || ts.lh3 !== 'blocked' || ts.thumbnail !== 'blocked')) ||
      (currentUrl.includes('wsrv.nl') && ts.lh3 !== 'blocked') ||
      (currentUrl.includes('lh3.google') && ts.thumbnail !== 'blocked')
    if (hasLowerTier) {
      notifyTierFailed(currentUrl)
      startImageLoad({ force: true })
      return
    }
  }
  // No more fallbacks — show error
  if (currentUrl) notifyTierFailed(currentUrl)
  isLoading.value = false
  loadError.value = true
}

// Zoom controls
const zoomIn = () => {
  if (panzoomInstance) {
    const res = panzoomInstance.zoomIn({ animate: true })
    if (res && Number.isFinite(res.scale)) {
      zoomLevel.value = res.scale
      updatePanState()
      syncInteractionMode(panzoomInstance, res.scale)
    }
  }
}

const zoomOut = () => {
  if (panzoomInstance) {
    const res = panzoomInstance.zoomOut({ animate: true })
    if (res && Number.isFinite(res.scale)) {
      zoomLevel.value = res.scale
      updatePanState()
      syncInteractionMode(panzoomInstance, res.scale)
    }
  }
}

const resetZoom = () => {
  if (!panzoomInstance) return
  if (galleryMode.value === 'butterflies' && zoomWings.value && currentWingInfo.value.boxes.length) {
    applyWingFrame({ animate: true })
    return
  }
  baseScale.value = 1
  basePan.value = { x: 0, y: 0 }
  panzoomInstance.reset({ animate: true })
  isPanned.value = false
  zoomLevel.value = 1
  currentPan.value = { x: 0, y: 0 }
  syncInteractionMode(panzoomInstance, 1)
}

const toggleZoomWings = () => {
  zoomWings.value = !zoomWings.value
}

const toggleCalibrateColors = () => {
  if (lutStatus.value === 'empty') return
  calibrateColors.value = !calibrateColors.value
}

// View on map - set focus point and close gallery
const viewOnMap = () => {
  if (!currentSpecimen.value || !coordinates.value) return

  // Set the focus point in the store
  store.focusPoint = {
    lat: coordinates.value.lat,
    lng: coordinates.value.lng,
    properties: currentSpecimen.value
  }

  // Close the gallery
  emit('close')
}

// Keyboard navigation
const galleryRoot = ref(null)
const closeButton = ref(null)
let focusBeforeOpen = null
const onKeyDown = (e) => {
  if (lightboxOpen.value) return
  if (trapTabKey(e, galleryRoot.value)) return
  // Arrows and +/- belong to a focused field or list (species, subspecies, individual).
  if (e.target instanceof Element && e.target.closest('input, select, textarea, [role="listbox"], [role="combobox"]') && e.key !== 'Escape') return
  switch (e.key) {
    case 'ArrowLeft':
      goToPrev()
      break
    case 'ArrowRight':
      goToNext()
      break
    case 'Escape':
      if (canResetView.value) {
        resetZoom()
      } else {
        emit('close')
      }
      break
    case '+':
    case '=':
      zoomIn()
      break
    case '-':
      zoomOut()
      break
  }
}

// Handle pre-selection from store (when opening from popup)
const handleGallerySelection = () => {
  const selection = store.gallerySelection
  if (!selection) return

  if (selection.mode) {
    galleryMode.value = selection.mode === 'host-plants' ? 'host-plants' : 'butterflies'
  }

  // Set species and subspecies from selection
  const targetSpecies = selection.hostTaxon || selection.species
  if (targetSpecies) {
    selectedSpecies.value = targetSpecies
  }
  if (selection.subspecies) {
    selectedSubspecies.value = selection.subspecies
  }

  // Find and select the individual by ID
  const targetIndividual = selection.occurrenceId || selection.individualId
  if (targetIndividual) {
    const idx = specimensWithImages.value.findIndex(s => selection.photoUrl
      ? matchesPhoto(s)
      : String(s.id) === String(targetIndividual) || galleryItemKey(s) === String(targetIndividual))
    if (idx >= 0) {
      currentIndex.value = idx
      initializeSidebarFromCurrent({ expandCurrent: false })
    } else if (targetSpecies) {
      updateCurrentIndexFromSelection()
    }
  } else if (targetSpecies) {
    // If no individual ID, find first individual of the species/subspecies with image
    updateCurrentIndexFromSelection()
  }

  // Expand only the selected species/subspecies (others stay collapsed)
  expandOnly(selectedSpecies.value, selectedSubspecies.value)

  // Clear the selection after handling
  store.gallerySelection = null

  // Position to active thumbnail instantly (no smooth scroll to avoid loading all images)
  positionToActiveThumbnail()
}

// Initialize thumbnail strip - collapse all by default
const initializeThumbnailStrip = () => {
  if (stripInitialized.value) return
  collapseAll()
  stripInitialized.value = true
}

// Setup/cleanup
const handleWindowResize = () => {
  if (!isLoading.value && !loadError.value && panzoomInstance && !canResetView.value) {
    applyWingFrame({ animate: false })
  }
}

onMounted(async () => {
  document.addEventListener('keydown', onKeyDown)
  window.addEventListener('resize', handleWindowResize)
  // A dialog: focus moves in (to Close), stays in (onKeyDown) and goes back where it was on close.
  focusBeforeOpen = document.activeElement
  closeButton.value?.focus({ preventScroll: true })
  await ensureHostPlantGalleryData()

  // Fold every group first, then open the one that holds the photo being shown. (Folding on the next tick
  // used to undo that, so a species with 127 photos opened as a single thumbnail.)
  initializeThumbnailStrip()

  // Check for gallery selection from popup
  if (store.gallerySelection) {
    handleGallerySelection()
  } else {
    initializeSidebarFromCurrent({ expandCurrent: !isUnfilteredHostGallery.value })
  }
})

onUnmounted(() => {
  document.removeEventListener('keydown', onKeyDown)
  window.removeEventListener('resize', handleWindowResize)
  removePhotoGestureListeners()
  clearPhotoGesture()
  if (focusBeforeOpen?.isConnected) focusBeforeOpen.focus?.({ preventScroll: true })
  imageLoadAttempt += 1
  clearDirectFallbackTimer()
  clearDirectFallbackProbes()
  destroyPanzoom()
  imageContainer.value?.removeEventListener('wheel', handleWheel)
})

watch([galleryMode, zoomWings], () => {
  if (!isLoading.value && !loadError.value && panzoomInstance) {
    applyWingFrame({ animate: true })
  }
})

watch(currentWingInfo, () => {
  if (!isLoading.value && !loadError.value && panzoomInstance && zoomWings.value && !canResetView.value) {
    applyWingFrame({ animate: false })
  }
})

watch([pairKey, isSplitPairView], ([key], [previous] = []) => {
  if (!key && !previous) return
  if (key && (extractGoogleDriveFileId(currentSpecimen.value?.image_url) || extractGoogleDriveFileId(ventral.value?.image_url))) {
    ensureWingSplitMeta()
  }
  pairStatus.value = {}
  lightboxSide.value = ''
  baseScale.value = 1
  basePan.value = { x: 0, y: 0 }
  zoomLevel.value = 1
  currentPan.value = { x: 0, y: 0 }
  isPanned.value = false
  destroyPanzoom()
  if (key) nextTick(initPanzoom)
}, { immediate: true })

watch(currentImageCandidates, () => {
  startImageLoad()
}, { immediate: true })

// Watch for filter changes
watch(() => store.filteredGeoJSON, () => {
  if (galleryMode.value !== 'butterflies') return
  currentIndex.value = 0
  resetView()
  // Reset strip initialization flag so it re-collapses
  stripInitialized.value = false
  nextTick(() => {
    initializeThumbnailStrip()
    initializeSidebarFromCurrent()
  })
})

watch(online, connected => { if (connected && hostPlantStore.galleryError) ensureHostPlantGalleryData() })
watch(() => hostPlantStore.galleryDataset, () => {
  if (galleryMode.value !== 'host-plants') return
  currentIndex.value = 0
  resetView()
  stripInitialized.value = false
  nextTick(() => {
    initializeThumbnailStrip()
    initializeSidebarFromCurrent({ expandCurrent: !isUnfilteredHostGallery.value })
  })
})

watch(() => props.initialMode, (mode) => {
  setGalleryMode(mode)
})

// Watch for currentIndex changes to sync sidebar and expand current group
watch(currentIndex, () => {
  const specimen = currentSpecimen.value
  if (specimen) {
    const speciesChanged = specimen.scientific_name !== selectedSpecies.value
    const subspeciesChanged = specimen.subspecies !== selectedSubspecies.value

    if (speciesChanged) {
      selectedSpecies.value = specimen.scientific_name
    }
    if (subspeciesChanged) {
      selectedSubspecies.value = specimen.subspecies
    }

    // If navigating to a different species/subspecies, expand that group (unless skipAutoExpand is set)
    if ((speciesChanged || subspeciesChanged) && !skipAutoExpand.value) {
      // Expand the new species if collapsed
      if (specimen.scientific_name && collapsedSpecies.value.has(specimen.scientific_name)) {
        const newSet = new Set(collapsedSpecies.value)
        newSet.delete(specimen.scientific_name)
        collapsedSpecies.value = newSet
      }

      // Expand the new subspecies if collapsed
      if (specimen.scientific_name && specimen.subspecies) {
        const key = `${specimen.scientific_name}|${specimen.subspecies}`
        if (collapsedSubspecies.value.has(key)) {
          const newSet = new Set(collapsedSubspecies.value)
          newSet.delete(key)
          collapsedSubspecies.value = newSet
        }
      }

      // Position to the thumbnail
      positionToActiveThumbnail()
    }

    // Reset the skip flag
    skipAutoExpand.value = false
  }
})
</script>

<template>
  <div ref="galleryRoot" class="image-gallery" role="dialog" aria-modal="true" aria-label="Photo gallery" tabindex="-1">
    <!-- Close button -->
    <!-- Hidden while the phone Info drawer is open: its own close button sat right beside this one. -->
    <button ref="closeButton" class="btn-close" :class="{ 'btn-close--behind-drawer': showMobileGallerySidebar }" aria-label="Close gallery" @click="emit('close')">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <path d="M18 6 6 18M6 6l12 12"/>
      </svg>
    </button>

    <!-- Mobile: open the info/filters drawer -->
    <button class="btn-gallery-filters" @click="showMobileGallerySidebar = true" aria-label="Info and filters">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>
      <span>Info</span>
    </button>

    <!-- Mobile: butterflies / host-plants toggle, surfaced outside the drawer -->
    <div class="gallery-mode-toggle-floating">
      <button :class="{ active: galleryMode === 'butterflies' }" @click="setGalleryMode('butterflies')">Butterflies</button>
      <button :class="{ active: galleryMode === 'host-plants' }" @click="setGalleryMode('host-plants')">Host Plants</button>
    </div>

    <!-- Mobile drawer backdrop -->
    <div v-if="showMobileGallerySidebar" class="gallery-sidebar-backdrop" @click="showMobileGallerySidebar = false"></div>

    <!-- Empty state -->
    <div v-if="isHostGalleryLoading" class="empty-state">
      <div class="spinner"></div>
      <h3>Loading Host Plant Images</h3>
      <p>Preparing the host plant occurrence gallery.</p>
    </div>

    <!-- Empty state -->
    <div v-else-if="specimensWithImages.length === 0" class="empty-state">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
        <rect x="3" y="3" width="18" height="18" rx="2" ry="2"/>
        <circle cx="8.5" cy="8.5" r="1.5"/>
        <polyline points="21 15 16 10 5 21"/>
      </svg>
      <h3>{{ !online && galleryMode === 'host-plants' && hostPlantStore.galleryError ? 'Photos Need a Connection' : 'No Images Available' }}</h3>
      <p v-if="galleryMode === 'host-plants' && hostPlantStore.galleryError">
        {{ online ? 'The host plant photos did not load.' : 'Host plant photos are not kept on this device.' }}
      </p>
      <p v-else>
        {{ galleryMode === 'host-plants'
          ? 'No host plant occurrence images are available for the current plant filter.'
          : 'No specimens in the current filter have images attached.' }}
      </p>
      <button class="btn-back" @click="emit('close')">Back to Map</button>
    </div>

    <!-- Main gallery -->
    <template v-else>
      <!-- Gallery layout with sidebar -->
      <div class="gallery-layout">
        <!-- Sidebar -->
        <GallerySidebar
          :current-specimen="currentSpecimen"
          :outside-filters="Boolean(outsidePhoto)"
          :current-specimen-key="galleryItemKey(currentSpecimen)"
          :selected-species="selectedSpecies"
          :selected-subspecies="selectedSubspecies"
          :species-list="speciesList"
          :subspecies-list="subspeciesList"
          :individuals-list="individualsList"
          :total-species="totalSpecies"
          :total-individuals="totalIndividuals"
          :total-subspecies-count="totalSubspeciesCount"
          :all-filtered-total="allFilteredTotal"
          :all-filtered-without-images="allFilteredWithoutImages"
          :coordinates="coordinates"
          :location-name="locationName"
          :mode="galleryMode"
          :photo-order-options="hostPhotoOrderOptions"
          :date-order="hostPlantStore.galleryDateOrder"
          :mobile-open="showMobileGallerySidebar"
          @select-species="selectSpecies"
          @select-subspecies="selectSubspecies"
          @select-individual="selectIndividual"
          @view-on-map="viewOnMap"
          @move-photo-order="moveHostPhotoOrder"
          @set-date-order="hostPlantStore.setGalleryDateOrder"
          @set-gallery-mode="setGalleryMode"
          @close-mobile="showMobileGallerySidebar = false"
        />

        <!-- Image viewer wrapper (for positioning nav buttons) -->
        <div class="image-viewer-wrapper">
          <!-- Image viewer -->
          <div
            ref="imageContainer"
            class="image-viewer"
            :class="{ 'paired-viewer': ventral, 'split-viewer': isSplitPairView }"
          >
            <div v-if="isSplitPairView" :key="`${pairKey}|split`" ref="imageEl" class="split-viewer-host">
              <SplitWingComposite
                :dorsal="currentSpecimen"
                :ventral="ventral"
                :width="2000"
                :species-name="currentSpecimen?.scientific_name || ''"
                :dorsal-badge-note="shortColorNote('Dorsal')"
                :ventral-badge-note="shortColorNote('Ventral')"
                :dorsal-aria-note="colorNote('Dorsal')"
                :ventral-aria-note="colorNote('Ventral')"
                interactive
                panzoom-transform
                @side-pointerdown="onPhotoPointerDown"
                @side-pointermove="onPhotoPointerMove"
                @side-click="onPhotoClick"
                @side-keydown="openPhotoLightbox"
                @side-load="({ side }) => { pairStatus[side] = 'ready' }"
                @side-error="({ side }) => { pairStatus[side] = 'error' }"
              />
            </div>
            <div v-else-if="ventral" :key="`${pairKey}|side`" ref="imageEl" class="photo-pair">
              <div v-for="(photo, name) in { Dorsal: currentSpecimen, Ventral: ventral }"
                :key="photo.image_url" class="wing-panel">
                <div v-if="!pairStatus[name]" class="image-loading"><div class="spinner"></div></div>
                <div v-else-if="pairStatus[name] === 'error'" class="image-error">Failed to load image</div>
                <div class="wing-frame">
                  <WingPhoto
                    :specimen="photo" :width="2000" loading="eager"
                    class="gallery-image" :data-side="name"
                    :alt="`${currentSpecimen.scientific_name} · ${name}`"
                    :aria-label="`Enlarge ${name.toLowerCase()} photo: ${currentSpecimen.scientific_name}${colorNote(name)}`"
                    role="button" :tabindex="pairStatus[name] === 'ready' ? 0 : -1"
                    :class="{ pending: pairStatus[name] !== 'ready' }"
                    draggable="false"
                    @pointerdown.capture="onPhotoPointerDown"
                    @pointermove.capture="onPhotoPointerMove"
                    @click="onPhotoClick"
                    @keydown.enter.prevent="openPhotoLightbox"
                    @keydown.space.prevent="openPhotoLightbox"
                    @load="pairStatus[name] = 'ready'"
                    @error="pairStatus[name] = 'error'"
                  />
                </div>
                <span class="wing-label">{{ name }}{{ colorNote(name) }}</span>
              </div>
            </div>
            <!-- Loading spinner -->
            <div v-else-if="isLoading" class="image-loading">
              <div class="spinner"></div>
            </div>

            <!-- Error state -->
            <div v-else-if="loadError" class="image-error">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
                <circle cx="12" cy="12" r="10"/>
                <line x1="12" y1="8" x2="12" y2="12"/>
                <line x1="12" y1="16" x2="12.01" y2="16"/>
              </svg>
              <p>{{ online ? 'Failed to load image' : 'Photo needs a connection' }}</p>
            </div>

            <!-- Image (hidden while loading) -->
            <img
              v-if="!ventral && currentSpecimen?.image_url"
              v-show="!isLoading && !loadError"
              ref="imageEl"
              :src="displayedImageUrl"
              :style="imageFilterStyle"
              referrerpolicy="no-referrer"
              :alt="currentSpecimen.scientific_name"
              class="gallery-image"
              role="button"
              tabindex="0"
              :aria-label="`Enlarge ${ventralOnly ? 'ventral ' : ''}photo: ${currentSpecimen.scientific_name || 'specimen'}`"
              decoding="async"
              @pointerdown.capture="onPhotoPointerDown"
              @pointermove.capture="onPhotoPointerMove"
              @click="onPhotoClick"
              @keydown.enter.prevent="openPhotoLightbox"
              @keydown.space.prevent="openPhotoLightbox"
              @load="onImageLoad"
              @error="onImageError"
              draggable="false"
            />
            <span v-if="ventralOnly && !isLoading && !loadError" class="wing-label">Ventral</span>
          </div>

          <!-- Arrows and caption. Desktop: arrows on the photo edges, count at bottom right (display: contents).
               Phones: one row under the photo, so the arrows never cover the specimen. -->
          <div class="photo-nav-row">
            <button
              v-if="specimensWithImages.length > 1"
              class="nav-btn nav-prev"
              aria-label="Previous photo"
              :disabled="!hasPrev"
              @click="goToPrev"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <path d="m15 18-6-6 6-6"/>
              </svg>
            </button>

            <!-- Image counter -->
            <!-- One photo: no "1 / 1" (phones still name the species under it). -->
            <div class="image-counter" :class="{ 'image-counter--single': specimensWithImages.length <= 1 }">
              <!-- Phones have no sidebar beside the photo: name what it shows. -->
              <em v-if="currentSpecimen?.scientific_name" class="image-counter-name">{{ currentSpecimen.scientific_name }}</em>
              <template v-if="specimensWithImages.length > 1">{{ (currentIndex + 1).toLocaleString() }} / {{ specimensWithImages.length.toLocaleString() }}</template>
            </div>
            <button
              v-if="specimensWithImages.length > 1"
              class="nav-btn nav-next"
              aria-label="Next photo"
              :disabled="!hasNext"
              @click="goToNext"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <path d="m9 18 6-6-6-6"/>
              </svg>
            </button>
          </div>

          <!-- Zoom & view controls -->
          <div class="zoom-controls">
            <div v-if="galleryMode === 'butterflies'" class="gallery-view-toggles">
              <div
                v-if="ventral && canSplitCurrent"
                class="pair-mode-toggle"
                role="group"
                aria-label="Pair view mode"
                data-testid="pair-view-toggle"
              >
                <button
                  type="button"
                  class="pair-mode-btn"
                  data-pair-mode="side-by-side"
                  :class="{ active: effectivePairViewMode === 'side-by-side' }"
                  :aria-pressed="effectivePairViewMode === 'side-by-side'"
                  @click="pairViewMode = 'side-by-side'"
                >
                  Side-by-side
                </button>
                <button
                  type="button"
                  class="pair-mode-btn"
                  data-pair-mode="split"
                  :class="{ active: effectivePairViewMode === 'split' }"
                  :aria-pressed="effectivePairViewMode === 'split'"
                  :title="pairRequiresMirrorCurrent && !zoomWings ? 'Full-photo mode stays unmirrored to preserve tray labels; enable Zoom to wings for Split (D | V)' : 'Combine dorsal left and ventral right along the body seam'"
                  @click="pairViewMode = 'split'"
                >
                  Split (D | V)
                </button>
              </div>
              <button
                type="button"
                role="switch"
                id="gallery-zoom-wings"
                data-testid="toggle-zoom-wings"
                class="view-toggle-btn"
                :class="{
                  active: zoomWings,
                  'is-loading': zoomWings && zoomIndexLoading,
                  'is-unavailable': zoomWings && zoomUnavailable,
                }"
                :disabled="boxStatus === 'empty'"
                :aria-checked="zoomWings"
                :aria-busy="zoomWings && zoomIndexLoading ? 'true' : undefined"
                :aria-label="zoomAriaLabel"
                :title="zoomTitle"
                @click="toggleZoomWings"
              >
                <span class="toggle-track" aria-hidden="true"><span class="toggle-thumb" /></span>
                <span class="toggle-label">Zoom to wings</span>
              </button>
              <button
                type="button"
                role="switch"
                id="gallery-calibrate-colors"
                data-testid="toggle-calibrate-colors"
                class="view-toggle-btn"
                :class="{
                  active: calibrateColors,
                  'is-loading': calibrateColors && calibrateIndexLoading,
                  'is-unavailable': calibrateColors && calibrateUnavailable,
                }"
                :disabled="lutStatus === 'empty'"
                :aria-checked="calibrateColors"
                :aria-busy="calibrateColors && calibrateIndexLoading ? 'true' : undefined"
                :aria-label="calibrateAriaLabel"
                :title="calibrateTitle"
                @click="toggleCalibrateColors"
              >
                <span class="toggle-track" aria-hidden="true"><span class="toggle-thumb" /></span>
                <span class="toggle-label">Calibrate colors</span>
              </button>
            </div>
            <span v-if="galleryMode === 'butterflies'" class="controls-divider" aria-hidden="true" />
            <div class="zoom-btn-group">
              <button type="button" aria-label="Zoom out" @click="zoomOut" :disabled="zoomLevel <= 1">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                  <circle cx="11" cy="11" r="8"/>
                  <path d="m21 21-4.3-4.3"/>
                  <line x1="8" y1="11" x2="14" y2="11"/>
                </svg>
              </button>
              <span class="zoom-level">{{ Math.round(zoomLevel * 100) }}%</span>
              <button type="button" aria-label="Zoom in" @click="zoomIn" :disabled="zoomLevel >= 8">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                  <circle cx="11" cy="11" r="8"/>
                  <path d="m21 21-4.3-4.3"/>
                  <line x1="11" y1="8" x2="11" y2="14"/>
                  <line x1="8" y1="11" x2="14" y2="11"/>
                </svg>
              </button>
              <button type="button" @click="resetZoom" :disabled="!canResetView" class="reset-btn">
                Reset
              </button>
            </div>
          </div>

        </div>
      </div>

      <HostPlantPhotoLightbox
        v-if="galleryMode === 'host-plants' && currentSpecimen?.host_taxon_slug"
        :open="lightboxOpen"
        :slug="currentSpecimen.host_taxon_slug"
        :plant-name="hostPlantStore.taxaBySlug.get(currentSpecimen.host_taxon_slug)?.canonical_name || currentSpecimen.scientific_name"
        :initial-photo-url="currentSpecimen.image_url"
        @close="closePhotoLightbox"
      />
      <GalleryPhotoLightbox
        :open="lightboxOpen && galleryMode === 'butterflies'"
        :src="lightboxSrc"
        :original-url="lightboxPhoto?.image_url || ''"
        :alt="currentSpecimen?.scientific_name || ''"
        :caption="lightboxCaption"
        :boxes="zoomWings ? lightboxInfo.boxes : []"
        :filter-id="lightboxFilter"
        :can-calibrate="galleryMode === 'butterflies' && calibrateColors && Boolean(lightboxFilter)"
        :dorsal="ventral ? currentSpecimen : null"
        :ventral="ventral"
        :dorsal-boxes="zoomWings ? currentWingInfo.boxes : []"
        :ventral-boxes="zoomWings ? ventralInfo.boxes : []"
        :dorsal-filter-id="activeColorFilterId"
        :ventral-filter-id="ventralFilterId"
        :can-split="canSplitCurrent"
        :requires-mirror="pairRequiresMirrorCurrent"
        :initial-view="lightboxInitialView"
        :can-calibrate-pair="galleryMode === 'butterflies' && calibrateColors && hasColorLutForCurrent"
        @close="closePhotoLightbox"
      />

      <GalleryThumbnailStrip
        v-if="specimensWithImages.length > 1"
        ref="thumbnailStripRef"
        :butterflies="galleryMode === 'butterflies'"
        :grouped-thumbnails="groupedThumbnails"
        :current-item="currentSpecimen"
        :collapsed-species="collapsedSpecies"
        :collapsed-subspecies="collapsedSubspecies"
        @toggle-species="toggleSpeciesCollapse"
        @toggle-subspecies="toggleSubspeciesCollapse"
        @select-individual="selectIndividual"
        @load-more-host="loadMoreHostImages"
      />
    </template>
  </div>
</template>


<style scoped src="./image-gallery-styles.css"></style>
