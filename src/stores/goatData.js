import { ref, computed } from 'vue'
import { log } from '../utils/logger'
import { buildAliasesBySpecies } from '../utils/nameCorrections'
import { getChromosomeBounds, normalizeChromosomeRecord } from '../utils/goatHelpers'

/**
 * GoaT (Genomes on a Tree) data composable.
 * Loads species-keyed genomic data eagerly on app start.
 * Provides lookup functions and filter helpers for the data store,
 * with a read-only synonym fallback via taxonomy_search_aliases.json
 * when a canonical species is indexed in GoaT under an older binomial.
 */
export function useGoatData(searchAliasesRef = null) {
  const goatSpecies = ref({})
  const goatLoaded = ref(false)
  const goatLoading = ref(false)
  const goatMeta = ref(null)

  const aliasesBySpecies = computed(() => buildAliasesBySpecies(searchAliasesRef?.value || []))

  const resolveGoatRecord = (scientificName) => {
    if (!scientificName) return null
    const direct = goatSpecies.value[scientificName]
    if (direct) return direct
    const aliases = aliasesBySpecies.value.get(scientificName)
    if (aliases) {
      for (const alias of aliases) {
        if (goatSpecies.value[alias]) return goatSpecies.value[alias]
      }
    }
    return null
  }

  const loadGoatData = async () => {
    if (goatLoaded.value || goatLoading.value) return
    goatLoading.value = true

    try {
      const basePath = import.meta.env.BASE_URL || '/'
      const response = await fetch(`${basePath}data/goat_lepidoptera.json`)
      if (!response.ok) {
        log.goat.warn(`GoaT data not available (${response.status}) — filters will be disabled`)
        return
      }

      const data = await response.json()
      goatSpecies.value = data.species || {}
      goatMeta.value = {
        fetchedAt: data.fetchedAt,
        source: data.source,
        citation: data.citation,
        totalSpecies: data.totalSpecies,
        speciesWithDirectData: data.speciesWithDirectData,
      }
      goatLoaded.value = true
      log.goat.info(`✓ GoaT data loaded: ${Object.keys(goatSpecies.value).length} species`)
    } catch (e) {
      log.goat.warn('GoaT data not available:', e.message)
    } finally {
      goatLoading.value = false
    }
  }

  const getGoatForSpecies = (scientificName) => {
    if (!scientificName || !goatLoaded.value) return null
    return resolveGoatRecord(scientificName)
  }

  const hasGoatData = (scientificName) => {
    return !!resolveGoatRecord(scientificName)
  }

  const hasDirectGoatData = (scientificName) => {
    const data = resolveGoatRecord(scientificName)
    if (!data) return false
    for (const key of Object.keys(data)) {
      if (key === 'taxon_id' || key === 'assembly_chromosomes') continue
      if (data[key]?.source === 'direct') return true
    }
    return false
  }

  const getChromosomeNumber = (scientificName) => {
    return normalizeChromosomeRecord(resolveGoatRecord(scientificName))
  }

  const formatGenomeSize = (valueBp) => {
    if (valueBp == null) return null
    const mbp = valueBp / 1_000_000
    if (mbp >= 1000) return `${(mbp / 1000).toFixed(1)} Gbp`
    if (mbp >= 1) return `${mbp.toFixed(0)} Mbp`
    return `${(valueBp / 1000).toFixed(0)} Kbp`
  }

  const chromosomeRange = computed(() => {
    if (!goatLoaded.value) return { min: 0, max: 100 }
    let min = Infinity
    let max = -Infinity
    for (const sp of Object.values(goatSpecies.value)) {
      const bounds = getChromosomeBounds(normalizeChromosomeRecord(sp))
      if (bounds) {
        if (bounds.min < min) min = bounds.min
        if (bounds.max > max) max = bounds.max
      }
    }
    if (min === Infinity) return { min: 0, max: 100 }
    return { min, max }
  })

  return {
    goatSpecies,
    goatLoaded,
    goatLoading,
    goatMeta,
    loadGoatData,
    getGoatForSpecies,
    hasGoatData,
    hasDirectGoatData,
    getChromosomeNumber,
    formatGenomeSize,
    chromosomeRange,
  }
}
