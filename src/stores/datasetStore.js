import { createChunkLoader } from './atlasChunks'
import { createRecordReader, isCompactPath } from './recordFiles'
import { defineStore } from 'pinia'
import { ref, shallowRef, triggerRef, markRaw, reactive, computed, watch } from 'vue'
import { normalizeCountryName } from '../utils/clusterStats'
import { usePhotoLookup } from './dataPhotoLookup'
import { useGoatData } from './goatData'
import { log } from '../utils/logger'
import { OfflineError, online } from '../utils/connectivity'
import { isWbinRow } from '../utils/wbinDecode'

export const useDatasetStore = defineStore('dataset', () => {
  // shallowRef prevents Vue from deep-proxying 155k+ records (saves ~200MB RAM)
  const allFeatures = shallowRef([])
  const imageSupplement = shallowRef([])
  const taxonomySynonyms = shallowRef([])
  // Read-only old-name -> canonical-species aliases for search autocomplete, URL canonicalization, and GoaT fallback.
  const taxonomySearchAliases = shallowRef([])
  let searchAliasesLoad = null
  const loadedSources = reactive(new Set())
  const sourceLoading = reactive(new Set())
  const sourceProgress = reactive({})
  const loading = ref(true)
  const manifest = ref(null)

  const FALLBACK_SOURCES = {
    'Sanger Institute': { file: 'map_points_sanger.json', default: true },
    'Dore et al. (2022)': { file: 'map_points_dore.json', default: false },
    'iNaturalist': { file: 'map_points_inaturalist.json', default: false },
    'GBIF (Museums & other)': { file: 'map_points_gbif_other.json', default: false },
  }

  const sourceConfig = computed(() => {
    const raw = manifest.value?.sources ?? FALLBACK_SOURCES
    if (raw.GBIF && !raw['GBIF (Museums & other)']) {
      const migrated = { ...raw }
      migrated['GBIF (Museums & other)'] = { ...migrated.GBIF, file: migrated.GBIF.file }
      delete migrated.GBIF
      return migrated
    }
    return raw
  })

  const imageSupplementFile = computed(() => manifest.value?.image_supplement ?? 'map_points_images.json')
  const recordCount = computed(() => allFeatures.value.length)

  const {
    photoLookup,
    mimicryPhotoLookup,
    mimicryRingTribes,
    atlasRingCounts,
    gbifCitation,
    rebuildPhotoLookups,
    addPhotosFromData,
    loadMimicryRepresentatives,
    loadGbifCitation,
    getPhotoForItem,
  } = usePhotoLookup(allFeatures, imageSupplement, manifest)

  const {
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
  } = useGoatData(taxonomySearchAliases)

  let pendingBatchFeatures = []
  let activeBatchLoads = 0

  const setSearchAliases = (aliases) => {
    taxonomySearchAliases.value = Array.isArray(aliases) ? aliases : []
    triggerRef(taxonomySearchAliases)
  }

  /** Lazily loads read-only search aliases without blocking record loading or mutating records. */
  const loadSearchAliases = () => {
    if (!searchAliasesLoad) {
      const basePath = import.meta.env.BASE_URL || '/'
      searchAliasesLoad = fetch(`${basePath}data/taxonomy_search_aliases.json`)
        .then(res => (res?.ok ? res.json() : { aliases: [] }))
        .then(data => setSearchAliases(data?.aliases))
        .catch((e) => {
          log.data.warn('Taxonomy search aliases not loaded:', e)
          setSearchAliases([])
          searchAliasesLoad = null
        })
    }
    return searchAliasesLoad
  }

  const normalizeLoadedItem = (item, sourceName) => {
    // Compact records come normalized and are read-only.
    if (isWbinRow(item)) return item
    if (item.country) item.country = normalizeCountryName(item.country)
    if (item.source !== sourceName) item.source = sourceName
    if (!item.subspecies || item.subspecies === 'Unknown' || item.subspecies === 'NA') {
      item.subspecies = item.scientific_name || 'Unknown'
    }
    return markRaw(item)
  }

  // File entries (offline_packs.json) of the offline packs installed on this device.
  const installedPackDescriptors = shallowRef([])
  // The regions the shown records are limited to while offline: see summarizeCoverage; empty when complete.
  const regionalCoverage = shallowRef([])
  const readRecords = createRecordReader({ onManifest: fresh => { manifest.value = fresh } })

  const failedChunks = reactive(new Map())
  /** The failed files as "iNaturalist (Heliconiini, Haeterini)". */
  function missingParts() {
    const parts = new Map()
    for (const [id, source] of failedChunks) {
      const tribe = manifest.value?.chunks?.find(chunk => chunk.id === id)?.tribe
      parts.set(source, [...(parts.get(source) || []), ...(tribe ? [tribe] : [])])
    }
    return [...parts].map(([source, tribes]) => (tribes.length ? `${source} (${tribes.join(', ')})` : source)).join('; ')
  }
  const chunkError = computed(() => {
    const sources = [...new Set(failedChunks.values())].join(', ')
    if (sources && !online.value) return `Not on this device: ${missingParts()}. Choose other sources or tribes, or connect to load it.`
    return sources ? `Incomplete data for ${sources}. Retry or deselect the affected source or tribe before exporting.` : ''
  })
  const exportBlockReason = computed(() => chunkError.value ||
    (loading.value || sourceLoading.size ? 'Wait for the selected records to load before exporting.' : ''))
  const loadHint = ref('')
  let baseRows = []
  const syncChunks = createChunkLoader({
    normalize: normalizeLoadedItem,
    loading: sourceLoading,
    loaded: loadedSources,
    progress: sourceProgress,
    publish: rows => {
      allFeatures.value = baseRows.concat(rows)
      rebuildPhotoLookups()
    },
    failedChunks,
    readRecords,
    installed: () => installedPackDescriptors.value,
    onCoverage: coverage => { regionalCoverage.value = coverage },
    onStart: pending => {
      const count = pending.reduce((sum, c) => sum + (c.tribe ? c.count : 0), 0)
      const bytes = pending.reduce((sum, c) => sum + (c.gzip_bytes || 0), 0)
      const size = bytes ? ` (~${Math.round(bytes / 1e6)} MB)` : ''
      loadHint.value = count >= 50000 ? `Loading ${Math.round(count / 1000)}k GBIF records${size}` : ''
    },
    onError: error => (error instanceof OfflineError ? log.data.info(error.message) : log.data.error(error)),
  })

  let shownSelection = null
  const loadSelection = (sources, tribes) => {
    shownSelection = [sources, tribes]
    return syncChunks(manifest.value, sources, tribes)
  }
  watch(online, connected => { if (connected && failedChunks.size && shownSelection) loadSelection(...shownSelection) })
  /** Back online: replaces the records of a region's pack with the complete ones. */
  const loadFullRecords = () => shownSelection && syncChunks(manifest.value, ...shownSelection, { again: true })

  const loadMapData = async () => {
    loading.value = true
    try {
      const basePath = import.meta.env.BASE_URL || '/'

      // Fire non-blocking read-only alias load early for search & URL canonicalization.
      void loadSearchAliases()

      try {
        const manifestRes = await fetch(`${basePath}data/data_manifest.json`)
        if (manifestRes.ok) {
          manifest.value = await manifestRes.json()
        }
      } catch {
        // Manifest is optional
      }

      const config = sourceConfig.value
      const defaultSource = Object.entries(config).find(([, v]) => v.default)?.[0]
        ?? Object.keys(config)[0]
      const { compact_path: compactFile, file: defaultFile, records } = config[defaultSource] ?? {}

      const [defaultRes, imgRes, synonymsRes] = await Promise.all([
        compactFile ? readRecords({ path: compactFile, source: defaultSource, count: records })
          : fetch(`${basePath}data/${defaultFile}`),
        fetch(`${basePath}data/${imageSupplementFile.value}`),
        fetch(`${basePath}data/taxonomy_synonyms.json`).catch(() => null),
        loadMimicryRepresentatives(),
      ])

      if (!compactFile && !defaultRes.ok) {
        throw new Error(`Failed to load ${defaultSource} data: ${defaultRes.status}`)
      }

      const defaultData = compactFile ? defaultRes : await defaultRes.json()
      const imgData = imgRes.ok ? await imgRes.json() : []
      const synonymsData = synonymsRes?.ok ? await synonymsRes.json() : { synonyms: [] }

      for (const item of defaultData) normalizeLoadedItem(item, defaultSource)

      baseRows = defaultData
      allFeatures.value = defaultData
      triggerRef(allFeatures)

      for (const item of imgData) {
        markRaw(item)
      }
      imageSupplement.value = imgData
      triggerRef(imageSupplement)
      taxonomySynonyms.value = synonymsData.synonyms || []
      triggerRef(taxonomySynonyms)

      loadedSources.add(defaultSource)
      log.data.info(`✓ Loaded ${defaultData.length} ${defaultSource} records + ${imgData.length} image supplement`)

      rebuildPhotoLookups()
      loadGbifCitation()
      loadGoatData()
    } catch (e) {
      log.data.error('❌ Failed to load data:', e)
      allFeatures.value = []
    } finally {
      loading.value = false
    }
  }

  const readJsonWithProgress = async (fileName, sourceName) => {
    const basePath = import.meta.env.BASE_URL || '/'
    const response = await fetch(`${basePath}data/${fileName}`)
    if (!response.ok) throw new Error(`${response.status}`)

    // Stream-read so we can surface byte-level progress to the UI.
    // Content-Length is reliable here since we host static JSON on GitHub Pages.
    const contentLength = Number(response.headers.get('Content-Length')) || 0
    const reader = response.body?.getReader()
    let text = ''
    if (reader && contentLength > 0) {
      const decoder = new TextDecoder()
      let received = 0
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        received += value.length
        text += decoder.decode(value, { stream: true })
        sourceProgress[sourceName] = Math.min(0.99, received / contentLength)
      }
      text += decoder.decode()
    } else {
      // No Content-Length header → fall back to atomic read.
      text = await response.text()
    }
    return JSON.parse(text)
  }

  const loadSource = async (sourceName, { batch = false } = {}) => {
    if (loadedSources.has(sourceName)) return
    if (sourceLoading.has(sourceName)) return

    const info = sourceConfig.value[sourceName]
    const fileName = info?.compact_path || info?.file
    if (!fileName) return

    sourceLoading.add(sourceName)
    sourceProgress[sourceName] = 0
    if (batch) activeBatchLoads++

    try {
      const data = isCompactPath(fileName)
        ? await readRecords({ path: fileName, source: sourceName, count: info.records })
        : await readJsonWithProgress(fileName, sourceName)
      for (const item of data) normalizeLoadedItem(item, sourceName)

      loadedSources.add(sourceName)
      sourceProgress[sourceName] = 1

      if (batch) {
        pendingBatchFeatures.push(...data)
        log.data.info(`Loaded ${data.length} ${sourceName} records (batch pending: ${pendingBatchFeatures.length})`)
      } else {
        allFeatures.value.push(...data)
        triggerRef(allFeatures)
        log.data.info(`Loaded ${data.length} ${sourceName} records (total: ${allFeatures.value.length})`)
      }

      addPhotosFromData(data)
    } catch (e) {
      log.data.error(`Failed to load ${sourceName}:`, e)
    } finally {
      sourceLoading.delete(sourceName)
      // Keep 1.0 so the bar stays full briefly; schedule cleanup.
      if (sourceProgress[sourceName] !== 1) delete sourceProgress[sourceName]
      else setTimeout(() => { delete sourceProgress[sourceName] }, 400)
      if (batch) {
        activeBatchLoads--
        if (activeBatchLoads === 0 && pendingBatchFeatures.length > 0) {
          log.perf.start('batchFlush')
          allFeatures.value.push(...pendingBatchFeatures)
          triggerRef(allFeatures)
          log.perf.end('batchFlush', `${pendingBatchFeatures.length} records (total: ${allFeatures.value.length})`)
          pendingBatchFeatures = []
        }
      }
    }
  }

  return {
    loading,
    allFeatures,
    imageSupplement,
    taxonomySynonyms,
    taxonomySearchAliases,
    setSearchAliases,
    loadSearchAliases,
    loadedSources,
    sourceLoading,
    sourceProgress,
    manifest,
    FALLBACK_SOURCES,
    sourceConfig,
    imageSupplementFile,
    photoLookup,
    mimicryPhotoLookup,
    mimicryRingTribes,
    atlasRingCounts,
    gbifCitation,
    goatSpecies,
    goatLoaded,
    goatLoading,
    goatMeta,
    recordCount,
    rebuildPhotoLookups,
    addPhotosFromData,
    loadGbifCitation,
    getPhotoForItem,
    loadGoatData,
    getGoatForSpecies,
    hasGoatData,
    hasDirectGoatData,
    getChromosomeNumber,
    formatGenomeSize,
    chromosomeRange,
    chunkError,
    failedChunks,
    installedPackDescriptors,
    regionalCoverage,
    exportBlockReason,
    loadHint: computed(() => sourceLoading.size ? loadHint.value : ''),
    loadSelection,
    loadFullRecords,
    loadMapData,
    loadSource,
  }
})
