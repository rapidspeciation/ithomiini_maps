import { defineStore } from 'pinia'
import { computed, ref, shallowRef, watch } from 'vue'
import { ANY_BUTTERFLY, AREA_RADII, BUTTERFLIES_HERE, areaCells, plantRows, recordsWithin, speciesNames, summarisePlants, summariseSpecimens } from '../utils/areaSummary'
import { SANGER } from '../utils/sequencing'
import { placeLabel } from '../utils/popupFacts'
import { useFilterStore } from './filterStore'
import { useHostPlantStore } from './hostPlants'
import { useOfflinePacksStore } from './offlinePacksStore'
import { useViewStore } from './viewStore'
import { fetchLocal, isOffline } from '../utils/connectivity'

const DEFAULT_RADIUS = 15
const FOLDER = `${import.meta.env.BASE_URL || '/'}data/host_plants/`

export const useAreaSummaryStore = defineStore('areaSummary', () => {
  const filterStore = useFilterStore()
  const hostPlants = useHostPlantStore()
  const offlinePacks = useOfflinePacksStore()

  const centre = ref(null) // { lat, lng }; null while the summary is closed
  const radius = ref(DEFAULT_RADIUS)
  const picking = ref(false) // the next click on the map sets the centre
  const butterfly = ref(BUTTERFLIES_HERE) // or ANY_BUTTERFLY, or one butterfly's name
  const evidence = ref(['direct', 'literature'])
  const hideUncertain = ref(false)

  function open({ lat, lng }) {
    centre.value = { lat: Number(Number(lat).toFixed(5)), lng: Number(Number(lng).toFixed(5)) }
    picking.value = false
  }
  function close() {
    centre.value = null
    picking.value = false
    butterfly.value = BUTTERFLIES_HERE
  }
  function toggleEvidence(level) {
    const next = evidence.value.includes(level) ? evidence.value.filter(key => key !== level) : [...evidence.value, level]
    if (next.length) evidence.value = next
  }

  // ── Butterflies: the records on the map now ──
  const near = computed(() => centre.value
    ? recordsWithin((filterStore.filteredGeoJSON?.features || []).map(feature => feature.properties), centre.value, radius.value)
    : [])
  const nearSpecimens = computed(() => near.value.filter(({ row }) => row.source === SANGER).map(({ row }) => row))
  const specimens = computed(() => summariseSpecimens(nearSpecimens.value))
  const otherRecords = computed(() => near.value.length - nearSpecimens.value.length)
  const butterfliesHere = computed(() => speciesNames(near.value.map(({ row }) => row)))
  const butterflyChoice = computed(() => butterfly.value === ANY_BUTTERFLY || butterfliesHere.value.includes(butterfly.value)
    ? butterfly.value : BUTTERFLIES_HERE)
  /** The locality of the closest record, when it was made at this very place. */
  const place = computed(() => {
    const [closest] = near.value.filter(({ row, km }) => km < 1 && row.collection_location).sort((a, b) => a.km - b.km)
    return closest ? placeLabel(closest.row.collection_location, closest.row.country) : null
  })

  // ── Plants: at most four one-degree files ──
  const plantsState = ref('idle') // loading, ready, error, or offline when the place is in no installed pack
  const plantRecords = shallowRef([])
  const cells = new Map()
  let cellIndex = null
  let request = 0
  let controller = null

  async function read(path, signal) {
    const response = await fetchLocal(FOLDER + path, { signal })
    if (!response.ok) throw new Error(`Unable to load ${path}`)
    return response.json()
  }

  async function loadPlants() {
    const current = ++request
    controller?.abort()
    if (!centre.value) return
    controller = new AbortController()
    const { signal } = controller
    const names = areaCells(centre.value, radius.value)
    plantsState.value = 'loading'
    try {
      const [index] = await Promise.all([
        cellIndex ?? read('area_cells/index.json', signal),
        hostPlants.associations.length ? null : hostPlants.loadMetadata(),
      ])
      cellIndex = index
      const present = names.filter(name => name in index.cells)
      const packed = await offlinePacks.readAreaCells(present.filter(name => !cells.has(name)))
      for (const [name, cell] of packed) cells.set(name, plantRows(cell))
      const remote = present.filter(name => !cells.has(name))
      if (remote.length && isOffline()) {
        if (current === request) plantsState.value = 'offline'
        return
      }
      await Promise.all(remote.map(async name => {
        cells.set(name, plantRows(await read(`area_cells/${name}.json`, signal)))
      }))
      if (current !== request) return
      plantRecords.value = present.flatMap(name => cells.get(name))
      plantsState.value = 'ready'
      loadPhotos()
    } catch {
      if (current === request) plantsState.value = 'error'
    }
  }
  watch([centre, radius], loadPlants)

  const plants = computed(() => summarisePlants(
    centre.value && plantsState.value === 'ready' ? recordsWithin(plantRecords.value, centre.value, radius.value) : [], {
      associations: hostPlants.associations,
      taxaBySlug: hostPlants.taxaBySlug,
      butterflies: butterflyChoice.value === ANY_BUTTERFLY ? null
        : butterflyChoice.value === BUTTERFLIES_HERE ? butterfliesHere.value : [butterflyChoice.value],
      evidence: evidence.value,
      hideWiderThanKm: hideUncertain.value ? radius.value : null,
    }))

  // One photo per plant, from the gallery's preview file. Without it the list only lacks pictures.
  const photos = shallowRef(new Map())
  let photosAsked = false
  async function loadPhotos() {
    if (photosAsked || isOffline()) return
    photosAsked = true
    try {
      const { items } = await read('host_plant_gallery_preview.json')
      const bySlug = new Map()
      for (const item of items) {
        const known = bySlug.get(item.host_taxon_slug)
        if (item.image_url && (!known || (known.photo_context !== 'field' && item.photo_context === 'field'))) bySlug.set(item.host_taxon_slug, item)
      }
      photos.value = bySlug
    } catch { photosAsked = false }
  }

  function appendURLParams(params) {
    if (centre.value) params.set('area', [centre.value.lat, centre.value.lng, radius.value].join(','))
  }
  function restoreFromURL(params) {
    if (!params.has('area')) return
    const [lat, lng, km] = params.get('area').split(',').map(part => (part.trim() ? Number(part) : NaN))
    if (!(Math.abs(lat) <= 90 && Math.abs(lng) <= 180)) return
    radius.value = AREA_RADII.includes(km) ? km : DEFAULT_RADIUS
    open({ lat, lng })
  }
  watch([centre, radius], () => useViewStore().syncURLState())

  return {
    centre, radius, picking, butterfly, evidence, hideUncertain, open, close, toggleEvidence,
    specimens, otherRecords, butterfliesHere, butterflyChoice, place,
    plants, plantsState, loadPlants, photos, appendURLParams, restoreFromURL,
  }
})
