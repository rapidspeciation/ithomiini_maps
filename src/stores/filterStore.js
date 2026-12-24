import { defineStore } from 'pinia'
import { ref, computed, watch } from 'vue'
import { dateOverlaps, parseDate } from '../utils/dateHelpers'
import { getStorage, setStorage } from '../utils/storageHelpers'
import { isValidValue } from '../utils/validation'
import { useDatasetStore } from './datasetStore'
import { log } from '../utils/logger'
import { isSyntheticId } from '../utils/recordId'
import { canonicalizeSpeciesQuery, nameCorrectionSearchEntries } from '../utils/nameCorrections'
import { chromosomeOverlapsRange } from '../utils/goatHelpers'

/**
 * Subspecies narrow only the species they belong to. With M. polymnia and
 * I. salapia selected, choosing I. salapia's travella keeps every
 * M. polymnia record. Returns species -> selected subspecies, or null when
 * the selection is not scoped (no species chosen, or OR combinator).
 */
export function buildSubspeciesScope(features, species, subspecies, combinator = 'AND') {
  if (!species.length || !subspecies.length || combinator === 'OR') return null
  const speciesSet = new Set(species)
  const subspeciesSet = new Set(subspecies)
  const scope = new Map()
  for (const item of features) {
    if (!speciesSet.has(item.scientific_name) || !subspeciesSet.has(item.subspecies)) continue
    if (!scope.has(item.scientific_name)) scope.set(item.scientific_name, new Set())
    scope.get(item.scientific_name).add(item.subspecies)
  }
  return scope
}

export function matchesSubspeciesSelection(item, subspeciesSet, scope) {
  if (!subspeciesSet) return true
  if (!scope) return subspeciesSet.has(item.subspecies)
  const selected = scope.get(item.scientific_name)
  return !selected || selected.has(item.subspecies)
}

/**
 * Short names a shared link may use for the `source` parameter, so the link has no spaces or
 * parentheses (chat apps end a link early at an encoded space). Full names still work; `all` is
 * every source in the data manifest.
 */
export const SOURCE_URL_KEYS = Object.freeze({
  sanger: 'Sanger Institute',
  dore: 'Dore et al. (2022)',
  inaturalist: 'iNaturalist',
  gbif_museums: 'GBIF (Museums & other)',
})

const LEGACY_SOURCE_ALIASES = Object.freeze({
  // Historical short keys
  inat: 'iNaturalist',
  gbif: 'GBIF (Museums & other)',
  gbif_unam: 'GBIF (Museums & other)',
  gbif_other: 'GBIF (Museums & other)',
  unam: 'GBIF (Museums & other)',
  // Historical full labels (normalized before deduplication)
  'gbif (unam)': 'GBIF (Museums & other)',
  'gbif (other institutions)': 'GBIF (Museums & other)',
  'gbif (museums & other)': 'GBIF (Museums & other)',
  'meier group': 'Sanger Institute',
  'doré et al. (2022)': 'Dore et al. (2022)',
})

export function parseSourceParam(value, allSources = Object.values(SOURCE_URL_KEYS)) {
  const out = []
  for (const raw of value.split(',')) {
    const name = raw.trim()
    if (!name) continue
    const key = name.toLowerCase()
    if (key === 'none') continue
    if (key === 'all') out.push(...allSources)
    else out.push(SOURCE_URL_KEYS[key] ?? LEGACY_SOURCE_ALIASES[key] ?? name)
  }
  return [...new Set(out)]
}

/**
 * Canonicalize legacy species names using read-only search aliases and migrate any matching
 * legacy genus constraint alongside renamed binomials (e.g. genus=Speyeria & sp=Speyeria nokomis
 * -> genus=Argynnis & sp=Argynnis nokomis) while preserving unrelated genera and OR semantics.
 */
export function migrateLegacySpeciesAndGenera(speciesList, genusList, aliases) {
  const rawSpecies = Array.isArray(speciesList) ? speciesList : []
  const rawGenera = Array.isArray(genusList) ? genusList : []
  if (!rawSpecies.length || !Array.isArray(aliases) || !aliases.length) {
    return { species: [...rawSpecies], genus: [...rawGenera], changed: false }
  }

  const genusRenames = new Map()
  const nextSpecies = []
  let speciesChanged = false

  for (const rawName of rawSpecies) {
    const canonical = canonicalizeSpeciesQuery(rawName, aliases)
    if (canonical !== rawName) {
      speciesChanged = true
      const oldGenus = String(rawName).trim().split(/\s+/)[0]
      const newGenus = String(canonical).trim().split(/\s+/)[0]
      if (oldGenus && newGenus && oldGenus !== newGenus) {
        if (!genusRenames.has(oldGenus)) genusRenames.set(oldGenus, new Set())
        genusRenames.get(oldGenus).add(newGenus)
      }
    }
    if (!nextSpecies.includes(canonical)) nextSpecies.push(canonical)
  }

  if (!genusRenames.size || !rawGenera.length) {
    return {
      species: nextSpecies,
      genus: [...rawGenera],
      changed: speciesChanged || nextSpecies.length !== rawSpecies.length,
    }
  }

  const remainingSpeciesGenera = new Set(
    nextSpecies.map(sp => String(sp).trim().split(/\s+/)[0]).filter(Boolean)
  )
  const nextGenera = []
  for (const g of rawGenera) {
    const renamedTo = genusRenames.get(g)
    if (renamedTo) {
      if (remainingSpeciesGenera.has(g) && !nextGenera.includes(g)) nextGenera.push(g)
      for (const targetGenus of renamedTo) {
        if (!nextGenera.includes(targetGenus)) nextGenera.push(targetGenus)
      }
    } else if (!nextGenera.includes(g)) {
      nextGenera.push(g)
    }
  }

  const genusChanged =
    nextGenera.length !== rawGenera.length || nextGenera.some((g, i) => g !== rawGenera[i])
  return {
    species: nextSpecies,
    genus: nextGenera,
    changed: speciesChanged || genusChanged || nextSpecies.length !== rawSpecies.length,
  }
}

export const useFilterStore = defineStore('filters', () => {
  const datasetStore = useDatasetStore()

  const showAdvancedFilters = ref(getStorage('app-show-advanced-filters', false))
  const showMimicryFilter = ref(getStorage('app-show-mimicry-filter', false))
  const showGoatFilter = ref(getStorage('app-show-goat-filter', false))
  const focusPoint = ref(null)
  const gallerySelection = ref(null)
  const boundingBox = ref(null)

  const defaultFilters = () => ({
    family: [],
    tribe: [],
    genus: [],
    species: [],
    subspecies: [],
    mimicry: [],
    status: [],
    source: ['Sanger Institute'],
    sex: 'all',
    country: [],
    collectionLocation: [],
    camidSearch: '',
    dateStart: null,
    dateEnd: null,
    goatCoverage: 'all',
    goatDataSource: [],
    goatChromosomeMin: null,
    goatChromosomeMax: null,
    taxonomyCombinators: {
      tribe: 'AND',
      genus: 'AND',
      species: 'AND',
      subspecies: 'AND',
    },
  })

  const filters = ref(defaultFilters())

  // The banner counts the explicit scope before finer taxonomic filters.
  // An OR after another level can admit records outside the chosen tribe.
  const widerScope = computed(() => {
    const f = filters.value
    const levels = ['family', 'tribe', 'genus', 'species', 'subspecies'].filter(level => f[level].length)
    return levels.slice(1).some(level => f.taxonomyCombinators[level] === 'OR')
  })
  const scopeTribes = computed(() => widerScope.value ? [] : filters.value.tribe)
  const sourceCounts = computed(() => {
    const tribes = scopeTribes.value
    const manifest = datasetStore.manifest
    const counts = {}
    for (const [source, cfg] of Object.entries(datasetStore.sourceConfig)) {
      if (!tribes.length) counts[source] = cfg.records || 0
      else if (cfg.by_tribe) {
        counts[source] = Object.entries(cfg.by_tribe)
          .filter(([tribe]) => tribes.includes(tribe) ||
            (tribes.includes('Other Sanger taxa') && !manifest.tribes.includes(tribe)))
          .reduce((sum, [, count]) => sum + count, 0)
      } else {
        counts[source] = (manifest?.chunks || [])
          .filter(c => c.source === source && tribes.includes(c.tribe))
          .reduce((sum, c) => sum + c.count, 0)
      }
    }
    return counts
  })
  const scopeCount = computed(() => datasetStore.manifest?.version === 2
    ? filters.value.source.reduce((n, source) => n + (sourceCounts.value[source] || 0), 0)
    : datasetStore.allFeatures.length)

  const loadTribes = computed(() => {
    const f = filters.value
    if (widerScope.value || f.tribe.length) return scopeTribes.value
    const level = f.species.length ? 'species' : 'genus'
    if (!f[level].length) return []
    const taxa = datasetStore.manifest?.taxa
    const found = new Set()
    for (const rawName of f[level]) {
      // manifest.taxa is 100% post-curation; canonicalize legacy species queries if aliases are loaded.
      const name = level === 'species'
        ? canonicalizeSpeciesQuery(rawName, datasetStore.taxonomySearchAliases)
        : rawName
      const matches = taxa
        ? Object.keys(taxa).filter(t => taxa[t][level].includes(name))
        : datasetStore.allFeatures.filter(row => row.source === SOURCE_URL_KEYS.sanger &&
          row[level === 'species' ? 'scientific_name' : 'genus'] === name).map(row => row.tribe).filter(Boolean)
      if (!matches.length) return [] // Unknown labels must never truncate a union.
      matches.forEach(t => found.add(t))
    }
    return [...found]
  })

  const loadSourcesForFilters = async () => {
    if (datasetStore.manifest?.version === 2) {
      return datasetStore.loadSelection([...filters.value.source], [...loadTribes.value])
    }
    const needed = filters.value.source.filter(source => !datasetStore.loadedSources.has(source))
    if (needed.length <= 1) {
      await Promise.all(needed.map(source => datasetStore.loadSource(source)))
    } else {
      await Promise.all(needed.map(source => datasetStore.loadSource(source, { batch: true })))
    }
  }

  const parseListParam = (value) => {
    if (!value) return null
    return value === 'All' ? [] : value.split(',').filter(Boolean)
  }

  const restoreFiltersFromURL = () => {
    const params = new URLSearchParams(window.location.search)

    const family = parseListParam(params.get('family'))
    if (family) { filters.value.family = family; showAdvancedFilters.value = true }
    const rawTribe = params.get('tribe')
    let tribe = parseListParam(rawTribe)
    if (rawTribe?.startsWith('[')) {
      try {
        const labels = JSON.parse(rawTribe)
        tribe = Array.isArray(labels) && labels.every(t => typeof t === 'string') ? labels : null
      } catch { tribe = null }
    }
    if (tribe) {
      filters.value.tribe = [...new Set(tribe.map(t => {
        if (t === 'Other Meier Group taxa') return 'Other Sanger taxa'
        if (t === 'Heliconiini (s.l., incl. Argynnini)') return 'Heliconiini'
        return t
      }))]
      showAdvancedFilters.value = true
    }
    const genus = parseListParam(params.get('genus'))
    if (genus) { filters.value.genus = genus; showAdvancedFilters.value = true }
    const species = params.get('sp') || params.get('species')
    if (species) {
      const parsed = species.split(',').map(s => s.trim()).filter(Boolean)
      const migrated = migrateLegacySpeciesAndGenera(
        parsed,
        filters.value.genus,
        datasetStore.taxonomySearchAliases
      )
      filters.value.species = migrated.species
      if (genus) filters.value.genus = migrated.genus
    }
    if (params.get('ssp')) filters.value.subspecies = params.get('ssp').split(',')
    if (params.get('mim')) {
      filters.value.mimicry = [...new Set(
        params.get('mim').split(',').map(v => v.toLowerCase() === 'ticidam' ? 'Ticida-M' : v)
      )]
      showMimicryFilter.value = true
    }
    if (params.get('status')) {
      filters.value.status = [...new Set(
        params.get('status').split(',').map(v => v === 'No tube tissue logged' ? 'Unverified' : v)
      )]
    }
    if (params.get('source')) filters.value.source = parseSourceParam(params.get('source'), Object.keys(datasetStore.sourceConfig))
    const country = parseListParam(params.get('country'))
    if (country) filters.value.country = country
    if (params.has('locality')) {
      try {
        const locations = JSON.parse(params.get('locality'))
        if (Array.isArray(locations) && locations.every(value => typeof value === 'string' && isValidValue(value))) {
          filters.value.collectionLocation = [...new Set(locations)]
        }
      } catch { /* Ignore invalid shared locality filters. */ }
    }
    if (params.get('sex')) filters.value.sex = params.get('sex')
    if (params.get('cam')) filters.value.camidSearch = params.get('cam')
    if (params.get('from')) filters.value.dateStart = params.get('from')
    if (params.get('to')) filters.value.dateEnd = params.get('to')
    if (params.get('goat')) { filters.value.goatCoverage = params.get('goat'); showGoatFilter.value = true }
    if (params.get('goat_src')) { filters.value.goatDataSource = params.get('goat_src').split(','); showGoatFilter.value = true }
    if (params.get('chr_min')) { filters.value.goatChromosomeMin = Number(params.get('chr_min')); showGoatFilter.value = true }
    if (params.get('chr_max')) { filters.value.goatChromosomeMax = Number(params.get('chr_max')); showGoatFilter.value = true }
    const combo = params.get('tax_combo')
    if (combo) {
      const [tr, gn, sp, ssp] = combo.split('')
      filters.value.taxonomyCombinators = {
        tribe: tr === 'O' ? 'OR' : 'AND',
        genus: gn === 'O' ? 'OR' : 'AND',
        species: sp === 'O' ? 'OR' : 'AND',
        subspecies: ssp === 'O' ? 'OR' : 'AND',
      }
    }
  }

  const resetAllFilters = () => {
    filters.value = defaultFilters()
    boundingBox.value = null
  }

  // Other Sanger taxa (displayed as "Other Meier Group taxa") includes specimens
  // without a resolved tribe. Keep original labels intact for URL stability and exports.
  const selectedTribes = computed(() => {
    const selected = new Set(filters.value.tribe)
    if (selected.has('Other Sanger taxa') || selected.has('Other Meier Group taxa')) {
      const atlas = new Set(datasetStore.manifest?.tribes)
      for (const row of datasetStore.allFeatures) {
        if (row.source === 'Sanger Institute' && !atlas.has(row.tribe)) selected.add(row.tribe)
      }
    }
    return selected
  })

  const sourceRows = computed(() => {
    const sources = new Set(filters.value.source)
    if (!sources.size) return datasetStore.manifest?.version === 2 ? [] : datasetStore.allFeatures
    return datasetStore.allFeatures.filter(row => sources.has(row.source))
  })

  const getFilteredSubset = (upToLevel) => {
    let data = sourceRows.value

    if (upToLevel >= 1 && filters.value.family.length > 0) {
      data = data.filter(item => filters.value.family.includes(item.family))
    }
    if (upToLevel >= 2 && filters.value.tribe.length > 0) {
      data = data.filter(item => selectedTribes.value.has(item.tribe))
    }
    if (upToLevel >= 3 && filters.value.genus.length > 0) {
      data = data.filter(item => filters.value.genus.includes(item.genus))
    }
    if (upToLevel >= 4 && filters.value.species.length > 0) {
      data = data.filter(item => filters.value.species.includes(item.scientific_name))
    }

    return data
  }

  const uniqueValuesOf = (data, field) =>
    Array.from(new Set(data.map(item => item[field]).filter(isValidValue))).sort()

  const uniqueFamilies = computed(() => uniqueValuesOf(sourceRows.value, 'family'))
  const uniqueTribes = computed(() => {
    if (!filters.value.source.length && datasetStore.manifest?.version === 2) return []
    const options = uniqueValuesOf(getFilteredSubset(1), 'tribe')
    const atlas = datasetStore.manifest?.tribes
    return atlas ? [...new Set([...atlas, 'Other Sanger taxa', ...options])] : options
  })
  // Search includes recorded names (including Doré lineages) regardless of counting rank.
  const uniqueGenera = computed(() =>
    uniqueValuesOf(getFilteredSubset(2), 'genus').filter(genus => !['MISSING', 'NOT_FOUND'].includes(genus))
  )
  const uniqueSpecies = computed(() => uniqueValuesOf(getFilteredSubset(3), 'scientific_name'))
  const subspeciesRows = computed(() => getFilteredSubset(4).filter(item => item.subspecies !== item.scientific_name))
  const uniqueSubspecies = computed(() => uniqueValuesOf(subspeciesRows.value, 'subspecies'))
  const uniqueMimicry = computed(() => uniqueValuesOf(sourceRows.value, 'mimicry_ring'))

  const speciesFilterOptions = computed(() => {
    return uniqueSpecies.value.map(species => ({
      label: species,
      value: species,
      searchText: species.toLowerCase(),
    }))
  })

  const nameCorrectionEntries = computed(() => nameCorrectionSearchEntries(datasetStore.taxonomySearchAliases))

  // If taxonomy_search_aliases.json finishes loading after restoreFiltersFromURL(), canonicalize
  // any legacy species query params (e.g. ?sp=Agraulis+vanillae -> Dione vanillae) and matching
  // legacy genus constraints (e.g. ?genus=Speyeria&sp=Speyeria+nokomis -> Argynnis) automatically.
  watch(() => datasetStore.taxonomySearchAliases, (aliases) => {
    if (!aliases?.length || !filters.value.species.length) return
    const migrated = migrateLegacySpeciesAndGenera(filters.value.species, filters.value.genus, aliases)
    if (migrated.changed) {
      filters.value.species = migrated.species
      filters.value.genus = migrated.genus
    }
  })

  /** Old names (taxonomy_search_aliases.json) that match the query: one row per current species. */
  const correctedNameMatches = (query, acceptedSet, directValues) => {
    const byAccepted = new Map()
    for (const entry of nameCorrectionEntries.value) {
      if (!acceptedSet.has(entry.accepted) || directValues.has(entry.accepted)) continue
      if (!entry.oldName.toLowerCase().includes(query)) continue
      if (!byAccepted.has(entry.accepted)) byAccepted.set(entry.accepted, [])
      byAccepted.get(entry.accepted).push(entry)
    }
    return [...byAccepted.entries()].map(([accepted, entries]) => {
      entries.sort((a, b) => a.oldName.localeCompare(b.oldName))
      const [first] = entries
      const now = first.currentName !== accepted ? `, now ${first.currentName}` : ''
      const more = entries.length > 1 ? ` (+${entries.length - 1} more)` : ''
      return {
        label: accepted,
        value: accepted,
        synonym: first.oldName,
        synonymMeta: `old name: ${first.oldName}${now}${more}`,
        searchText: [accepted, ...entries.map(entry => entry.oldName)].join(' ').toLowerCase(),
      }
    })
  }

  const filterSpeciesOptions = (options, search) => {
    const query = (search || '').trim().toLowerCase()
    if (!query) return options
    const acceptedSet = new Set(options.map(option => option.value))
    const direct = options.filter(option => option.label.toLowerCase().includes(query))
    const directValues = new Set()
    for (const option of direct) directValues.add(option.value)
    const synonym = correctedNameMatches(query, acceptedSet, directValues)
    const correctedValues = new Set(synonym.map(option => option.value))
    for (const entry of datasetStore.taxonomySynonyms || []) {
      if (correctedValues.has(entry.accepted)) continue
      if (!acceptedSet.has(entry.accepted)) continue
      if (directValues.has(entry.accepted)) continue
      if (!entry.synonym?.toLowerCase().includes(query)) continue
      synonym.push({
        label: entry.accepted,
        value: entry.accepted,
        synonym: entry.synonym,
        synonymMeta: `synonym: ${entry.synonym}`,
        searchText: `${entry.accepted} ${entry.synonym}`.toLowerCase(),
      })
    }
    return [
      ...direct,
      ...synonym.sort((a, b) => a.label.localeCompare(b.label) || a.synonym.localeCompare(b.synonym)),
    ]
  }

  const subspeciesScope = computed(() => buildSubspeciesScope(
    sourceRows.value,
    filters.value.species,
    filters.value.subspecies,
    filters.value.taxonomyCombinators?.subspecies,
  ))

  /** One target per whole species, or per chosen subspecies when a species is narrowed. */
  const taxonTargets = computed(() => filters.value.species.flatMap(species => {
    const subspecies = subspeciesScope.value?.get(species)
    return subspecies?.size
      ? [...subspecies].sort().map(name => ({ label: `${species} ${name}`, species, subspecies: name }))
      : [{ label: species, species, subspecies: null }]
  }))

  /** Subspecies options grouped under their species so the per-species scope is visible. */
  const subspeciesOptionGroups = computed(() => {
    const groups = new Map()
    for (const item of subspeciesRows.value) {
      if (!isValidValue(item.subspecies) || !isValidValue(item.scientific_name)) continue
      if (!groups.has(item.scientific_name)) groups.set(item.scientific_name, new Set())
      groups.get(item.scientific_name).add(item.subspecies)
    }
    return [...groups.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([species, names]) => ({ label: species, options: [...names].sort() }))
  })

  const availableMimicryRings = computed(() => {
    let data = sourceRows.value

    if (filters.value.family.length > 0) data = data.filter(item => filters.value.family.includes(item.family))
    if (filters.value.tribe.length > 0) data = data.filter(item => selectedTribes.value.has(item.tribe))
    if (filters.value.genus.length > 0) data = data.filter(item => filters.value.genus.includes(item.genus))
    if (filters.value.species.length > 0) data = data.filter(item => filters.value.species.includes(item.scientific_name))
    if (filters.value.subspecies.length > 0) {
      const subspeciesSet = new Set(filters.value.subspecies)
      data = data.filter(item => matchesSubspeciesSelection(item, subspeciesSet, subspeciesScope.value))
    }

    return uniqueValuesOf(data, 'mimicry_ring')
  })

  const unavailableMimicryRings = computed(() => {
    const available = new Set(availableMimicryRings.value)
    return uniqueMimicry.value.filter(ring => !available.has(ring))
  })

  const uniqueStatuses = computed(() => uniqueValuesOf(sourceRows.value, 'sequencing_status'))
  const uniqueSources = computed(() => Object.keys(datasetStore.sourceConfig))
  const uniqueCountries = computed(() => uniqueValuesOf(sourceRows.value, 'country'))
  const uniqueCollectionLocations = computed(() => {
    const names = sourceRows.value
      .map(item => item.collection_location)
      .filter(isValidValue)
    return [...new Set([...names, ...filters.value.collectionLocation])].sort()
  })
  // Synthetic NOID-... keys are not CAM IDs: kept out of the ID suggestions.
  const uniqueCamids = computed(() => uniqueValuesOf(sourceRows.value, 'id').filter(id => !isSyntheticId(id)))

  const temporalDistribution = computed(() => {
    const data = sourceRows.value
    if (!data.length) return []

    const yearCounts = {}
    let minYear = Infinity
    let maxYear = -Infinity

    for (const item of data) {
      const dateStr = item.observation_date || item.date || item.preservation_date
      const d = parseDate(dateStr)
      if (!d) continue
      const year = d.getFullYear()
      yearCounts[year] = (yearCounts[year] || 0) + 1
      if (year < minYear) minYear = year
      if (year > maxYear) maxYear = year
    }

    if (minYear === Infinity) return []

    const result = []
    for (let year = minYear; year <= maxYear; year++) {
      result.push({ year, count: yearCounts[year] || 0 })
    }
    return result
  })

  // Taxonomy filters are purely additive — users manage their own filter state
  // via the active-filters UI; no auto-cascade on change to avoid surprising removals.

  watch(() => [filters.value.source, filters.value.family, filters.value.tribe, filters.value.taxonomyCombinators,
    filters.value.genus, filters.value.species, filters.value.subspecies],
  loadSourcesForFilters, { deep: true })

  const _featureCache = new WeakMap()
  const getFeatureWrapper = (item) => {
    let cached = _featureCache.get(item)
    if (!cached) {
      cached = {
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [item.lng, item.lat] },
        properties: item,
      }
      _featureCache.set(item, cached)
    }
    return cached
  }

  const filteredGeoJSON = computed(() => {
    if (!datasetStore.allFeatures.length) return null
    log.perf.start('filteredGeoJSON')

    let searchTerms = null
    if (filters.value.camidSearch) {
      searchTerms = filters.value.camidSearch
        .toUpperCase()
        .split(/[\s,\n]+/)
        .map(s => s.trim())
        .filter(s => s.length > 0)
      if (searchTerms.length === 0) searchTerms = null
    }

    const familySet = filters.value.family.length > 0 ? new Set(filters.value.family) : null
    const tribeSet = filters.value.tribe.length > 0 ? selectedTribes.value : null
    const genusSet = filters.value.genus.length > 0 ? new Set(filters.value.genus) : null
    const speciesSet = filters.value.species.length > 0 ? new Set(filters.value.species) : null
    const subspeciesSet = filters.value.subspecies.length > 0 ? new Set(filters.value.subspecies) : null
    const mimicrySet = filters.value.mimicry.length > 0 ? new Set(filters.value.mimicry) : null
    const statusSet = filters.value.status.length > 0 ? new Set(filters.value.status) : null
    const sourceSet = filters.value.source.length > 0 ? new Set(filters.value.source) : null
    const countrySet = filters.value.country.length > 0 ? new Set(filters.value.country) : null
    const collectionLocationSet = filters.value.collectionLocation.length > 0
      ? new Set(filters.value.collectionLocation)
      : null
    const scope = subspeciesScope.value

    const f = filters.value
    const bb = boundingBox.value
    const hasDateFilter = f.dateStart || f.dateEnd
    // Both ends are whole local days: from the start day's midnight up to (not including) the midnight after the end day.
    const dateStart = f.dateStart ? parseDate(f.dateStart) : null
    const endDay = f.dateEnd ? parseDate(f.dateEnd) : null
    const dateEnd = endDay ? new Date(endDay.getFullYear(), endDay.getMonth(), endDay.getDate() + 1) : null

    const hasGoatFilter = f.goatCoverage !== 'all' || f.goatDataSource.length > 0 ||
      f.goatChromosomeMin != null || f.goatChromosomeMax != null
    const goatDataSourceSet = f.goatDataSource.length > 0 ? new Set(f.goatDataSource) : null

    const filtered = datasetStore.allFeatures.filter(item => {
      if (searchTerms) {
        const itemId = (item.id || '').toUpperCase()
        if (!searchTerms.some(term => itemId.includes(term))) return false
      }

      const taxLevels = [
        { set: familySet, value: item.family, combinator: 'AND' },
        { set: tribeSet, value: item.tribe, combinator: f.taxonomyCombinators?.tribe || 'AND' },
        { set: genusSet, value: item.genus, combinator: f.taxonomyCombinators?.genus || 'AND' },
        { set: speciesSet, value: item.scientific_name, combinator: f.taxonomyCombinators?.species || 'AND' },
        { set: subspeciesSet, value: item.subspecies, combinator: f.taxonomyCombinators?.subspecies || 'AND',
          matches: () => matchesSubspeciesSelection(item, subspeciesSet, scope) },
      ].filter(L => L.set)
      if (taxLevels.length > 0) {
        const levelMatches = level => level.matches ? level.matches() : level.set.has(level.value)
        let taxResult = levelMatches(taxLevels[0])
        for (let i = 1; i < taxLevels.length; i++) {
          const match = levelMatches(taxLevels[i])
          taxResult = taxLevels[i].combinator === 'OR' ? (taxResult || match) : (taxResult && match)
        }
        if (!taxResult) return false
      }
      if (mimicrySet && !mimicrySet.has(item.mimicry_ring)) return false
      if (statusSet && !statusSet.has(item.sequencing_status)) return false
      if (sourceSet ? !sourceSet.has(item.source) : datasetStore.manifest?.version === 2) return false
      if (countrySet && !countrySet.has(item.country)) return false
      if (collectionLocationSet && !collectionLocationSet.has(item.collection_location)) return false
      if (f.sex !== 'all') {
        if (f.sex === 'male' && item.sex !== 'male') return false
        if (f.sex === 'female' && item.sex !== 'female') return false
      }

      if (hasDateFilter) {
        // A GBIF range (1997-11-07/1997-11-10) is kept when any of its days is inside the filter.
        const itemDateStr = item.observation_date || item.date || item.preservation_date
        if (!dateOverlaps(itemDateStr, dateStart, dateEnd)) return false
      }

      if (bb) {
        if (item.lng < bb.sw.lng || item.lng > bb.ne.lng ||
            item.lat < bb.sw.lat || item.lat > bb.ne.lat) return false
      }

      if (hasGoatFilter && datasetStore.goatLoaded) {
        const inGoat = datasetStore.hasGoatData(item.scientific_name)
        const hasDirect = datasetStore.hasDirectGoatData(item.scientific_name)

        if (f.goatCoverage === 'in_goat' && !inGoat) return false
        if (f.goatCoverage === 'not_in_goat' && inGoat) return false

        if (goatDataSourceSet) {
          const wantDirect = goatDataSourceSet.has('direct')
          const wantEstimated = goatDataSourceSet.has('estimated')
          const wantNone = goatDataSourceSet.has('none')

          let passes = false
          if (wantDirect && hasDirect) passes = true
          if (wantEstimated && inGoat && !hasDirect) passes = true
          if (wantNone && !inGoat) passes = true
          if (!passes) return false
        }

        if (f.goatChromosomeMin != null || f.goatChromosomeMax != null) {
          const chrData = datasetStore.getChromosomeNumber(item.scientific_name)
          if (!chromosomeOverlapsRange(chrData, f.goatChromosomeMin, f.goatChromosomeMax)) return false
        }
      }

      return true
    })

    const result = {
      type: 'FeatureCollection',
      features: filtered.map(getFeatureWrapper),
    }
    log.perf.end('filteredGeoJSON', `${datasetStore.allFeatures.length} → ${filtered.length} features`)
    return result
  })

  const appendFilterURLParams = (params) => {
    const f = filters.value

    if (f.family.length > 0) params.set('family', f.family.join(','))
    if (f.tribe.length > 0) params.set('tribe', f.tribe.some(t => t.includes(',')) ? JSON.stringify(f.tribe) : f.tribe.join(','))
    if (f.genus.length > 0) params.set('genus', f.genus.join(','))
    if (f.species.length > 0) params.set('sp', f.species.join(','))
    if (f.subspecies.length > 0) params.set('ssp', f.subspecies.join(','))
    if (f.mimicry.length > 0) params.set('mim', f.mimicry.join(','))
    if (f.status.length > 0) params.set('status', f.status.join(','))
    if (!f.source.length) params.set('source', 'none')
    else if (!(f.source.length === 1 && f.source[0] === 'Sanger Institute')) {
      params.set('source', f.source.join(','))
    }
    if (f.country.length > 0) params.set('country', f.country.join(','))
    if (f.collectionLocation.length > 0) params.set('locality', JSON.stringify(f.collectionLocation))
    if (f.sex !== 'all') params.set('sex', f.sex)
    if (f.camidSearch) params.set('cam', f.camidSearch)
    if (f.dateStart) params.set('from', f.dateStart)
    if (f.dateEnd) params.set('to', f.dateEnd)
    if (f.goatCoverage !== 'all') params.set('goat', f.goatCoverage)
    if (f.goatDataSource.length > 0) params.set('goat_src', f.goatDataSource.join(','))
    if (f.goatChromosomeMin != null) params.set('chr_min', f.goatChromosomeMin)
    if (f.goatChromosomeMax != null) params.set('chr_max', f.goatChromosomeMax)
    const c = f.taxonomyCombinators
    if (c && (c.tribe === 'OR' || c.genus === 'OR' || c.species === 'OR' || c.subspecies === 'OR')) {
      const code = [c.tribe, c.genus, c.species, c.subspecies].map(v => v === 'OR' ? 'O' : 'A').join('')
      params.set('tax_combo', code)
    }
  }

  watch(showAdvancedFilters, value => setStorage('app-show-advanced-filters', value))
  watch(showMimicryFilter, value => setStorage('app-show-mimicry-filter', value))
  watch(showGoatFilter, value => setStorage('app-show-goat-filter', value))

  return {
    filters,
    showAdvancedFilters,
    showMimicryFilter,
    showGoatFilter,
    focusPoint,
    gallerySelection,
    boundingBox,
    sourceRows,
    scopeCount,
    sourceCounts,
    uniqueFamilies,
    uniqueTribes,
    uniqueGenera,
    uniqueSpecies,
    speciesFilterOptions,
    filterSpeciesOptions,
    uniqueSubspecies,
    uniqueMimicry,
    availableMimicryRings,
    unavailableMimicryRings,
    uniqueStatuses,
    uniqueSources,
    uniqueCountries,
    uniqueCollectionLocations,
    subspeciesScope,
    taxonTargets,
    subspeciesOptionGroups,
    uniqueCamids,
    temporalDistribution,
    filteredGeoJSON,
    loadSourcesForFilters,
    restoreFiltersFromURL,
    resetAllFilters,
    appendFilterURLParams,
  }
})
