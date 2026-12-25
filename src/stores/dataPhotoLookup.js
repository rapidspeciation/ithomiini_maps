// Photo lookup management for species/subspecies image resolution
// Extracted from data.js for maintainability (~200 lines)

import { computed, ref } from 'vue'
import { isSpeciesLevelRecord } from '../utils/taxonRank'
import { log } from '../utils/logger'

/**
 * Composable for photo lookup management
 * @param {import('vue').Ref} allFeatures - All loaded feature data
 * @param {import('vue').Ref} imageSupplement - Image supplement data
 * @param {import('vue').Ref} [manifest] - Data manifest
 */
export function usePhotoLookup(allFeatures, imageSupplement, manifest) {

  const photoLookup = ref({})
  const mimicryPhotoLookup = ref({})
  const gbifCitation = ref(null)
  let hasRankedPhotos = false

  // Tribes that share each ring, and its records over all sources, loaded or not.
  // The photo catalog carries the same tables for older manifests.
  const catalogRingTribes = ref({})
  const mimicryRingTribes = computed(() => manifest?.value?.ring_tribes || catalogRingTribes.value)
  const catalogRingCounts = ref({})
  const atlasRingCounts = computed(() => manifest?.value?.ring_counts || catalogRingCounts.value)

  // This catalog covers all sources, including rings with no verified photo.
  // Use the map-based builders only when the catalog is unavailable.
  const loadMimicryRepresentatives = async () => {
    try {
      const response = await fetch(`${import.meta.env.BASE_URL || '/'}data/mimicry_representatives.json`)
      if (!response.ok) return
      const { schema_version, rings, ring_tribes, ring_counts } = await response.json()
      if (schema_version !== 1 || !rings || Array.isArray(rings)) return
      const entries = Object.entries(rings)
      if (!entries.length || !entries.every(([, reps]) => Array.isArray(reps))) return
      mimicryPhotoLookup.value = Object.fromEntries(entries.map(([ring, representatives]) =>
        [ring, { representatives, currentIndex: 0 }]
      ))
      catalogRingTribes.value = ring_tribes || {}
      catalogRingCounts.value = ring_counts || {}
      hasRankedPhotos = true
    } catch (error) {
      log.photo.warn('Mimicry representatives unavailable:', error)
    }
  }

  /**
   * Rebuild both photo lookups from allFeatures + imageSupplement.
   * Used only on initial load; subsequent sources use addPhotosFromData().
   */
  const rebuildPhotoLookups = () => {
    buildPhotoLookup(allFeatures.value, imageSupplement.value)
    buildMimicryPhotoLookup(allFeatures.value, imageSupplement.value)
  }

  const photoEntry = item => ({
    url: item.image_url, id: item.id, exact: false,
    ...(item.image_side && { image_side: item.image_side }),
    ...(item.ventral_image_url && { ventral_image_url: item.ventral_image_url }),
  })

  /**
   * Incrementally add photo entries from newly loaded data.
   */
  const addPhotosFromData = (data) => {
    const lookup = { ...photoLookup.value }
    let added = 0
    for (const item of data) {
      if (!item.image_url) continue
      const subspeciesKey = `${item.scientific_name || ''} ${item.subspecies || ''}`.toLowerCase().trim()
      const speciesKey = (item.scientific_name || '').toLowerCase().trim()
      if (subspeciesKey && !lookup[subspeciesKey]) {
        lookup[subspeciesKey] = photoEntry(item)
        added++
      }
      if (speciesKey && !lookup[speciesKey]) {
        lookup[speciesKey] = photoEntry(item)
        added++
      }
    }
    photoLookup.value = lookup

    log.photo.info(`Incremental photo update: +${added} entries`)
    if (hasRankedPhotos) return

    const mLookup = { ...mimicryPhotoLookup.value }
    for (const item of data) {
      const ring = item.mimicry_ring
      if (!ring || ring === 'Unknown' || !item.image_url) continue
      if (!mLookup[ring]) {
        mLookup[ring] = { representatives: [], currentIndex: 0 }
      }
      const key = `${item.scientific_name}|${item.subspecies || ''}`
      const existing = mLookup[ring].representatives.some(r =>
        `${r.scientific_name}|${r.subspecies || ''}` === key
      )
      if (!existing) {
        mLookup[ring].representatives.push({
          scientific_name: item.scientific_name,
          subspecies: item.subspecies,
          image_url: item.image_url,
          source: item.source,
          id: item.id,
        })
      }
    }
    mimicryPhotoLookup.value = mLookup
  }

  /**
   * Build photo lookup table for finding photos by species/subspecies
   */
  const buildPhotoLookup = (...dataSources) => {
    const lookup = {}

    for (const data of dataSources) {
      for (const item of data) {
        if (!item.image_url) continue

        const subspeciesKey = `${item.scientific_name || ''} ${item.subspecies || ''}`.toLowerCase().trim()
        const speciesKey = (item.scientific_name || '').toLowerCase().trim()

        if (subspeciesKey && !lookup[subspeciesKey]) {
          lookup[subspeciesKey] = photoEntry(item)
        }
        if (speciesKey && !lookup[speciesKey]) {
          lookup[speciesKey] = photoEntry(item)
        }
      }
    }

    photoLookup.value = lookup
    log.photo.info(`Built photo lookup with ${Object.keys(lookup).length} entries`)
  }

  /**
   * Build mimicry ring photo lookup for the visual selector
   */
  const buildMimicryPhotoLookup = (...dataSources) => {
    if (hasRankedPhotos) return
    const lookup = {}

    for (const data of dataSources) {
      for (const item of data) {
        const ring = item.mimicry_ring
        if (!ring || ring === 'Unknown' || !item.image_url) continue

        if (!lookup[ring]) {
          lookup[ring] = {
            representatives: [],
            currentIndex: 0
          }
        }

        lookup[ring].representatives.push({
          scientific_name: item.scientific_name,
          subspecies: item.subspecies,
          image_url: item.image_url,
          source: item.source,
          id: item.id
        })
      }
    }

    for (const ring of Object.keys(lookup)) {
      const reps = lookup[ring].representatives

      reps.sort((a, b) => {
        if (a.source === 'Sanger Institute' && b.source !== 'Sanger Institute') return -1
        if (a.source !== 'Sanger Institute' && b.source === 'Sanger Institute') return 1
        const nameA = `${a.scientific_name} ${a.subspecies || ''}`
        const nameB = `${b.scientific_name} ${b.subspecies || ''}`
        return nameA.localeCompare(nameB)
      })

      const seen = new Set()
      lookup[ring].representatives = reps.filter(rep => {
        const key = `${rep.scientific_name}|${rep.subspecies || ''}`
        if (seen.has(key)) return false
        seen.add(key)
        return true
      })
    }

    mimicryPhotoLookup.value = lookup
    log.photo.info(`Built mimicry photo lookup for ${Object.keys(lookup).length} rings`)
  }

  /**
   * Load GBIF citation data if available
   */
  const loadGbifCitation = async () => {
    try {
      const basePath = import.meta.env.BASE_URL || '/'
      const response = await fetch(`${basePath}data/gbif_citation.json`)

      if (response.ok) {
        gbifCitation.value = await response.json()
        log.photo.info('✓ Loaded GBIF citation data')
      }
    } catch (e) {
      gbifCitation.value = null
    }
  }

  /**
   * Get photo for an item. Returns object with url and whether it's the same individual.
   */
  const getPhotoForItem = (item) => {
    if (item.image_url) {
      return { url: item.image_url, sameIndividual: true }
    }
    if (!isSpeciesLevelRecord(item)) return null

    const subspeciesKey = `${item.scientific_name || ''} ${item.subspecies || ''}`.toLowerCase().trim()
    const speciesKey = (item.scientific_name || '').toLowerCase().trim()
    const match = photoLookup.value[subspeciesKey] || photoLookup.value[speciesKey]
    if (match) {
      return {
        url: match.url, sameIndividual: false, fromId: match.id,
        ...(match.image_side && { image_side: match.image_side }),
        ...(match.ventral_image_url && { ventral_image_url: match.ventral_image_url }),
      }
    }
    return null
  }

  return {
    photoLookup,
    mimicryPhotoLookup,
    mimicryRingTribes,
    atlasRingCounts,
    gbifCitation,
    rebuildPhotoLookups,
    addPhotosFromData,
    loadMimicryRepresentatives,
    loadGbifCitation,
    getPhotoForItem
  }
}
