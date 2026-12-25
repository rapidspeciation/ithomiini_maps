/**
 * SDM (Species Distribution Model) store
 * Manages SDM prediction layers on the map.
 * Has its own species selection, independent from the occurrence data filter.
 */
import { defineStore } from 'pinia'
import { isOffline } from '../utils/connectivity'
import { ref, computed } from 'vue'

export const useSDMStore = defineStore('sdm', () => {
  // State
  const metadata = ref(null)
  const loading = ref(false)
  const enabled = ref(false)
  const opacity = ref(0.6)
  const selectedSpecies = ref([])  // Up to 2 species for dual overlay
  // When false (default), render only the accessible-area "core" raster (3-deg
  // buffered hull) so geographic extrapolation beyond training conditions is
  // hidden until the user opts in via "Show full Neotropics".
  const showFullExtent = ref(false)
  // Set by the map: the raster, the sidebar key and the figure colorbar use the ramp for its land colour.
  const darkBasemap = ref(false)

  // Computed
  const speciesLookup = computed(() => {
    if (!metadata.value) return new Map()
    const map = new Map()
    for (const s of metadata.value.species) {
      map.set(s.species, s)
    }
    return map
  })

  const hasData = computed(() => metadata.value !== null && metadata.value.n_species > 0)
  // Extension rasters mark novel climate in bit 7; older exports have no such flag.
  const hasNoveltyFlag = computed(() => metadata.value?.raster_encoding?.ext_novelty_bit7 === true)
  const nSpecies = computed(() => metadata.value?.n_species || 0)

  // List of all species with SDM data, sorted by record count
  const availableSpecies = computed(() => {
    if (!metadata.value) return []
    return metadata.value.species
      .map(s => s.species)
      .sort()
  })

  // Species drawn on the map now, in ramp order.
  const activeSpecies = computed(() => (enabled.value && hasData.value
    ? selectedSpecies.value.filter(hasSDMForSpecies).slice(0, 2) : []))

  // Actions
  // The map and sidebar can mount in the same tick. Share the pending read.
  let pendingMetadata
  function loadMetadata() {
    pendingMetadata ??= fetchMetadata().finally(() => { pendingMetadata = null })
    return pendingMetadata
  }

  async function fetchMetadata() {
    if (metadata.value || isOffline()) return // the range models are online only
    loading.value = true
    try {
      const basePath = import.meta.env.BASE_URL || '/'
      const response = await fetch(`${basePath}data/sdm/sdm_metadata.json`)
      if (!response.ok) { metadata.value = null; return }
      metadata.value = await response.json()
    } catch { metadata.value = null }
    finally { loading.value = false }
  }

  function hasSDMForSpecies(speciesName) {
    return speciesLookup.value.has(speciesName)
  }

  function getSDMInfo(speciesName) {
    return speciesLookup.value.get(speciesName) || null
  }

  function setOpacity(val) { opacity.value = val }

  function toggle() {
    enabled.value = !enabled.value
    if (enabled.value && !metadata.value) loadMetadata()
  }

  function setShowFullExtent(val) { showFullExtent.value = !!val }

  return {
    metadata, loading, enabled, opacity, selectedSpecies, showFullExtent, darkBasemap, activeSpecies,
    speciesLookup, hasData, hasNoveltyFlag, nSpecies, availableSpecies,
    loadMetadata, hasSDMForSpecies, getSDMInfo, setOpacity, toggle,
    setShowFullExtent,
  }
})
