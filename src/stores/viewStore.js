import { defineStore, storeToRefs } from 'pinia'
import { ref, shallowRef, computed, watch } from 'vue'
import { getStorage, setStorage } from '../utils/storageHelpers'
import { usePointGrouping } from './dataPointGrouping'
import { useColorMapping } from './dataColorPalette'
import { useLegendStore } from './legend'
import { useFilterStore } from './filterStore'
import { usePlanningStore } from './planning'
import { useHostPlantStore } from './hostPlants'
import { useAreaSummaryStore } from './areaSummary'
import { useSDMStore } from './sdm'
import { MAP_STYLES } from '../utils/mapStyles'
import { isMapMode } from '../utils/mapModes'
import { parseColorByParam, parseStyleParam } from '../utils/exportMetadata'
import {
  DEFAULT_HEATMAP_SETTINGS,
  HEATMAP_METRICS,
  HEATMAP_PALETTES,
  HEATMAP_STYLES,
  normalizeHeatmapSettings,
} from '../utils/heatmap'
import { hidesOccurrences, isFigure, journalSizes, showsLegend } from '../utils/figureChrome'
import { DEFAULT_SITE_GRID_KM, normalizeSiteGridKm, parseSiteGridParam, siteGridParamFor } from '../utils/sites'

export const useViewStore = defineStore('view', () => {
  const filterStore = useFilterStore()
  const initialParams = new URLSearchParams(window.location.search)
  // ?export=1: fixed picture settings for scripted exports (never stored).
  const exportMode = initialParams.get('export') === '1'
  // Any shared view/filter query params should reproduce canonical defaults for omitted
  // grid/heatmap parameters instead of inheriting the recipient's localStorage overrides.
  const hasSharedLinkParams = [...initialParams.keys()].some(k => !['view', 'export'].includes(k))
  // Basemap named by the link (`style=`) or chosen in the layers menu; null follows the theme.
  const basemap = ref(parseStyleParam(initialParams.get('style'), Object.keys(MAP_STYLES)) ?? (exportMode ? 'light' : null))
  const { filteredGeoJSON: filteredGeoJSONRef } = storeToRefs(filterStore)

  const clusteringEnabled = ref(getStorage('app-clustering-enabled', false))
  const clusterSettings = ref({
    compositionRings: true,
    ...getStorage('app-cluster-settings', {
      radiusPixels: 80,
      showClusterPoints: true,
    }),
  })

  const storedMode = getStorage('app-visualization-mode', 'points')
  const initialLinkedViz = isMapMode(initialParams.get('viz')) ? initialParams.get('viz') : null
  const visualizationMode = ref(
    initialLinkedViz ?? (exportMode || hasSharedLinkParams ? 'points' : (isMapMode(storedMode) ? storedMode : 'points'))
  )
  // Suppress writing link-derived settings back to localStorage so opening a shared URL
  // never overwrites the recipient's saved preferences.
  let restoringFromURL = false
  const heatmapSettings = ref(
    normalizeHeatmapSettings(
      exportMode || hasSharedLinkParams
        ? DEFAULT_HEATMAP_SETTINGS
        : getStorage('app-heatmap-settings', DEFAULT_HEATMAP_SETTINGS)
    )
  )

  const DEFAULT_RANGE_SETTINGS = {
    method: 'hexbin',
    groupBy: 'species',
    bufferKm: 50,
    minPoints: 5,
    opacity: 0.45,
    showPoints: true,
    hexSize: 50,
  }
  const rangeSettings = ref({ ...DEFAULT_RANGE_SETTINGS, ...getStorage('app-range-settings', DEFAULT_RANGE_SETTINGS) })
  // Site markers scale with individuals unless the user prefers equal sizes.
  const sizeByIndividuals = ref(getStorage('map-size-by-individuals', true))
  // Configurable geodesic grid cell size (km) for grouping nearby site markers (display only).
  const initialLinkedGrid = parseSiteGridParam(initialParams.get('grid'))
  const siteGridKm = ref(
    initialLinkedGrid ?? (
      exportMode || hasSharedLinkParams
        ? DEFAULT_SITE_GRID_KM
        : normalizeSiteGridKm(getStorage('map-site-grid-km', DEFAULT_SITE_GRID_KM))
    )
  )
  const storedColorBy = getStorage('map-color-by', null)
  const colorBy = ref(storedColorBy || 'species')
  // Species or subspecies follows the filters until the user picks a level;
  // that choice holds until Reset.
  const colorByChosen = ref(!!storedColorBy)
  const automaticColorBy = computed(() => {
    const { species = [], subspecies = [] } = filterStore.filters
    if (subspecies.length) return 'subspecies'
    if (species.length !== 1) return 'species'
    // A missing subspecies is normalized to the binomial at load time.
    // Avoid an empty legend if all visible records are species-level only.
    const features = filteredGeoJSONRef.value?.features
    if (features?.length && !features.some(({ properties: row }) =>
      row.subspecies && row.subspecies !== row.scientific_name)) return 'species'
    return 'subspecies'
  })
  // A colour level from a link (or any in export mode) applies to this visit only.
  let colorByFromLink = false
  function setColorBy(value, { fromLink = false } = {}) {
    colorByChosen.value = true
    colorByFromLink = fromLink
    colorBy.value = value
  }
  watch(automaticColorBy, level => { if (!colorByChosen.value) colorBy.value = level }, { immediate: true })

  // Site markers overlap at regional zooms; a translucent fill keeps stacked
  // sites readable while the border stays crisp.
  const DEFAULT_FILL_OPACITY = 0.75
  const mapStyle = ref(getStorage('map-style', {
    pointSize: 10,
    borderWidth: 2,
    borderColor: '#ffffff',
    fillOpacity: DEFAULT_FILL_OPACITY,
    borderOpacity: 0.85,
  }))
  // The previous default was 0.9; move untouched settings to the new default.
  if (mapStyle.value.fillOpacity === 0.9) mapStyle.value.fillOpacity = DEFAULT_FILL_OPACITY
  const styleVersion = ref(0)

  const legendSettings = ref({
    position: 'bottom-left',
    textSize: 0.8,
    showLegend: true,
    maxItems: 15,
  })

  const defaultExportSettings = {
    enabled: false,
    aspectRatio: 'two-column',
    customWidth: 1920,
    customHeight: 1080,
    // Custom sizes are pixels for slides or millimetres for print.
    customUnit: 'px',
    customWidthMm: 120,
    customHeightMm: 100,
    showCoordinates: true,
    showNeatline: true,
    includeNorthArrow: false,
    panelBadge: '',
    title: '',
    journalLight: true,
    includeOccurrences: true,
    includeLegend: true,
    includeMarkerSizes: false,
    includeSuitability: true,
    includeBorders: false,
    includeSiteLabels: false,
    includeScaleBar: true,
    includeAttribution: true,
    uiScale: 1.0,
    format: 'png',
    dpi: 300,
  }
  const FIGURE_LAYOUT = 2
  const saved = getStorage('app-export-settings', {}) || {}
  const storedExportSettings = { ...defaultExportSettings, ...saved, enabled: false, layout: FIGURE_LAYOUT }
  // Older versions stored an unused format and resolution next to their scale multipliers.
  if (saved.showNeatline === undefined) {
    storedExportSettings.format = 'png'
    storedExportSettings.dpi = 300
  }
  // Settings from before the axes moved outside the map start from the journal defaults.
  if (saved.layout !== FIGURE_LAYOUT) {
    storedExportSettings.showCoordinates = true
    storedExportSettings.includeNorthArrow = false
    storedExportSettings.journalLight = storedExportSettings.aspectRatio in journalSizes
  }
  // Export mode: 4:3 at 1600 x 1200, legend, scale bar and credits, no size knobs.
  const exportSettings = ref(exportMode ? {
    ...defaultExportSettings, enabled: true, scripted: true, showCoordinates: false, journalLight: false, aspectRatio: '4:3', dpi: 100, format: 'png', uiScale: 1,
    includeLegend: true, includeScaleBar: true, includeAttribution: true,
  } : storedExportSettings)

  // Journal presets start on the light basemap without exploration labels; each stays a toggle.
  watch(() => exportSettings.value.aspectRatio, ratio => {
    const journal = ratio in journalSizes
    exportSettings.value.journalLight = journal
    if (journal) exportSettings.value.includeSiteLabels = false
  }, { flush: 'sync' })

  // Markers as drawn: in a figure, sized for the paper and opaque, so category colours match the legend and nothing shows through.
  const markerScale = ref(1)
  // Markers of the exported figure ({ pies, pt, radiusOf, outline, strokePt, width, height }); the map lays them out and
  // the legend, SVG and R package read them. Null outside a figure of points.
  const figurePies = shallowRef(null)
  const markerStyle = computed(() => {
    const style = mapStyle.value
    if (!isFigure(exportSettings.value)) return style
    return { ...style, markerScale: markerScale.value, zoomShift: Math.log2(markerScale.value),
      pointSize: style.pointSize * markerScale.value, borderWidth: style.borderWidth * markerScale.value,
      fillOpacity: 1, borderOpacity: 1 }
  })

  // Corner of the suitability scale when no legend holds it; chosen by auto-placement, never stored.
  const suitabilityCorner = ref(null)
  const suitabilityScale = ref(1)
  // What the figure draws besides its settings: the same input for the preview, SVG and R.
  const figureContext = computed(() => {
    const sdm = useSDMStore()
    const species = sdm.activeSpecies
    if (!species.length) return { suitability: null }
    const recorded = new Set((displayGeoJSON.value?.features || []).map(f => f.properties?.scientific_name))
    const namedByLegend = showsLegend(exportSettings.value) && visualizationMode.value !== 'heatmap' &&
      species.length === 1 && recorded.size === 1 && recorded.has(species[0])
    return { suitability: { species: [...species], opacity: sdm.opacity, showNames: !namedByLegend, fullExtent: sdm.showFullExtent, novelty: sdm.hasNoveltyFlag, corner: suitabilityCorner.value, scale: suitabilityScale.value } }
  })

  const mapView = ref(getStorage('map-view', {
    center: [-60, -5],
    zoom: 4,
    bearing: 0,
    pitch: 0,
  }))

  watch(visualizationMode, mode => {
    clusteringEnabled.value = mode === 'clusters'
  })

  const {
    getPointsAtCoordinates,
    groupPointsBySpecies,
    getSpeciesWithPhotos,
    displayGeoJSON,
  } = usePointGrouping(filteredGeoJSONRef, () => hidesOccurrences(exportSettings.value))

  const colorByAttribute = computed(() => {
    const mapping = {
      status: 'sequencing_status',
      subspecies: 'subspecies',
      species: 'scientific_name',
      genus: 'genus',
      mimicry: 'mimicry_ring',
      source: 'source',
    }
    return mapping[colorBy.value] || 'sequencing_status'
  })

  const {
    speciesSubspeciesMap,
    colorPlan,
    speciesColorMap,
    baseColorMap,
    activeColorMap,
    coloredLabels,
    legendTitle,
  } = useColorMapping(colorBy, displayGeoJSON, colorByAttribute)

  const appendVisualizationURLParams = (params) => {
    if (visualizationMode.value !== 'points') params.set('viz', visualizationMode.value)
    if (siteGridKm.value !== DEFAULT_SITE_GRID_KM) params.set('grid', siteGridParamFor(siteGridKm.value))
    if (clusterSettings.value.compositionRings === false) params.set('cluster_style', 'plain')
    if (visualizationMode.value === 'heatmap') {
      const hs = heatmapSettings.value
      if (hs.style !== DEFAULT_HEATMAP_SETTINGS.style) params.set('heat_style', hs.style)
      if (hs.metric !== DEFAULT_HEATMAP_SETTINGS.metric) params.set('heat_metric', hs.metric)
      if (hs.palette !== DEFAULT_HEATMAP_SETTINGS.palette) params.set('heat_palette', hs.palette)
      if (Math.abs(hs.opacity - DEFAULT_HEATMAP_SETTINGS.opacity) > 0.001) {
        params.set('heat_opacity', String(Math.round(hs.opacity * 100)))
      }
      if (hs.style === 'hex' && hs.hexSize !== DEFAULT_HEATMAP_SETTINGS.hexSize) {
        params.set('heat_hex', String(hs.hexSize))
      }
      if (hs.style === 'kde') {
        if (Math.round(hs.radius) !== DEFAULT_HEATMAP_SETTINGS.radius) {
          params.set('heat_radius', String(Math.round(hs.radius)))
        }
        if (Math.abs(hs.intensity - DEFAULT_HEATMAP_SETTINGS.intensity) > 0.001) {
          params.set('heat_intensity', Number(hs.intensity).toFixed(1))
        }
        if (hs.showSitesOnZoom !== DEFAULT_HEATMAP_SETTINGS.showSitesOnZoom) {
          params.set('heat_sites', hs.showSitesOnZoom ? '1' : '0')
        }
      }
    }
    if (visualizationMode.value === 'ranges') {
      const rs = rangeSettings.value
      if (rs.method !== 'hexbin') params.set('range_method', rs.method)
      if (rs.method === 'hulls' && rs.groupBy !== 'species') params.set('range_group', rs.groupBy)
      if (rs.method === 'hulls' && rs.bufferKm !== 50) params.set('range_buffer', rs.bufferKm)
      if (rs.method === 'hulls' && rs.minPoints !== 5) params.set('range_min', rs.minPoints)
      if (rs.method === 'hexbin' && rs.hexSize !== 50) params.set('range_hex', rs.hexSize)
      if (rs.opacity !== 0.45) params.set('range_opacity', Math.round(rs.opacity * 100))
    }
  }

  const syncURLState = () => {
    const params = new URLSearchParams()
    const existing = new URLSearchParams(window.location.search)
    // bbox frames once and is dropped when the visitor moves the map (MapEngine).
    for (const key of ['view', 'map_view', 'bbox', 'export']) {
      if (existing.has(key)) params.set(key, existing.get(key))
    }
    if (basemap.value) params.set('style', basemap.value)
    if (colorByChosen.value) params.set('color_by', colorBy.value)
    const collapsed = useLegendStore().collapsedSpecies || []
    if (collapsed.length) params.set('legend_closed', JSON.stringify(collapsed))
    filterStore.appendFilterURLParams(params)
    appendVisualizationURLParams(params)
    // Resolve the planning store only when syncing, after both stores finish setup.
    const planning = usePlanningStore()
    planning.appendURLParams(params)
    // The layer is on by default; an explicit sites=1 in the link stays while it is on.
    if (existing.get('sites') === '1' && planning.localitySettings.enabled && !params.has('sites')) params.set('sites', '1')
    useHostPlantStore().appendURLParams(params)
    useAreaSummaryStore().appendURLParams(params)

    const newURL = params.toString()
      ? `${window.location.pathname}?${params}`
      : window.location.pathname
    window.history.replaceState({}, '', newURL)
  }

  const restoreVisualizationFromURL = () => {
    const params = new URLSearchParams(window.location.search)
    restoringFromURL = true
    try {
      const linkedColorBy = parseColorByParam(params.get('color_by'))
      if (linkedColorBy) setColorBy(linkedColorBy, { fromLink: true })
      usePlanningStore().restoreFromURL(params)
      useHostPlantStore().restoreFromURL(params)
      useAreaSummaryStore().restoreFromURL(params)
      if (params.get('cluster_style') === 'plain') clusterSettings.value.compositionRings = false
      else if (params.get('cluster_style') === 'composition') clusterSettings.value.compositionRings = true

      try {
        const closed = JSON.parse(params.get('legend_closed') || 'null')
        if (Array.isArray(closed)) useLegendStore().collapsedSpecies = closed.filter(s => typeof s === 'string').slice(0, 500)
      } catch { /* Ignore invalid shared display settings. */ }
      const hasLinkParams = [...params.keys()].some(k => !['view', 'export'].includes(k))
      // Only the four modes; an unknown value would leave the map with no data layer.
      if (isMapMode(params.get('viz'))) visualizationMode.value = params.get('viz')
      else if (hasLinkParams && !params.has('viz')) visualizationMode.value = 'points'

      const linkedGrid = parseSiteGridParam(params.get('grid'))
      if (linkedGrid !== null) siteGridKm.value = linkedGrid
      else if (hasLinkParams && !params.has('grid')) siteGridKm.value = DEFAULT_SITE_GRID_KM

      const heatStyle = params.get('heat_style')
      const heatMetric = params.get('heat_metric')
      const heatPalette = params.get('heat_palette')
      const heatHexRaw = params.get('heat_hex')
      const heatRadiusRaw = params.get('heat_radius')
      const heatIntensityRaw = params.get('heat_intensity')
      const heatOpacityRaw = params.get('heat_opacity')
      const heatSitesRaw = params.get('heat_sites')
      const resetMissingHeatDefaults = hasLinkParams && visualizationMode.value === 'heatmap'

      if (HEATMAP_STYLES.includes(heatStyle)) heatmapSettings.value.style = heatStyle
      else if (resetMissingHeatDefaults && !params.has('heat_style')) heatmapSettings.value.style = DEFAULT_HEATMAP_SETTINGS.style
      if (HEATMAP_METRICS.includes(heatMetric)) heatmapSettings.value.metric = heatMetric
      else if (resetMissingHeatDefaults && !params.has('heat_metric')) heatmapSettings.value.metric = DEFAULT_HEATMAP_SETTINGS.metric
      if (HEATMAP_PALETTES.includes(heatPalette)) heatmapSettings.value.palette = heatPalette
      else if (resetMissingHeatDefaults && !params.has('heat_palette')) heatmapSettings.value.palette = DEFAULT_HEATMAP_SETTINGS.palette

      if (heatHexRaw !== null && heatHexRaw.trim() !== '') {
        const heatHex = Number(heatHexRaw)
        if (Number.isFinite(heatHex) && heatHex >= 10 && heatHex <= 200) {
          heatmapSettings.value.hexSize = Math.round(heatHex)
        }
      } else if (resetMissingHeatDefaults && !params.has('heat_hex')) {
        heatmapSettings.value.hexSize = DEFAULT_HEATMAP_SETTINGS.hexSize
      }

      if (heatRadiusRaw !== null && heatRadiusRaw.trim() !== '') {
        const heatRadius = Number(heatRadiusRaw)
        if (Number.isFinite(heatRadius) && heatRadius >= 5 && heatRadius <= 50) {
          heatmapSettings.value.radius = Math.round(heatRadius)
        }
      } else if (resetMissingHeatDefaults && !params.has('heat_radius')) {
        heatmapSettings.value.radius = DEFAULT_HEATMAP_SETTINGS.radius
      }

      if (heatIntensityRaw !== null && heatIntensityRaw.trim() !== '') {
        const heatIntensity = Number(heatIntensityRaw)
        if (Number.isFinite(heatIntensity) && heatIntensity >= 0.1 && heatIntensity <= 3) {
          heatmapSettings.value.intensity = Math.round(heatIntensity * 10) / 10
        }
      } else if (resetMissingHeatDefaults && !params.has('heat_intensity')) {
        heatmapSettings.value.intensity = DEFAULT_HEATMAP_SETTINGS.intensity
      }

      if (heatOpacityRaw !== null && heatOpacityRaw.trim() !== '') {
        const heatOpacityPct = Number(heatOpacityRaw)
        if (Number.isFinite(heatOpacityPct) && heatOpacityPct >= 0 && heatOpacityPct <= 100) {
          heatmapSettings.value.opacity = Math.round(heatOpacityPct) / 100
        }
      } else if (resetMissingHeatDefaults && !params.has('heat_opacity')) {
        heatmapSettings.value.opacity = DEFAULT_HEATMAP_SETTINGS.opacity
      }

      if (heatSitesRaw === '0' || heatSitesRaw === 'false') heatmapSettings.value.showSitesOnZoom = false
      else if (heatSitesRaw === '1' || heatSitesRaw === 'true') heatmapSettings.value.showSitesOnZoom = true
      else if (resetMissingHeatDefaults && !params.has('heat_sites')) {
        heatmapSettings.value.showSitesOnZoom = DEFAULT_HEATMAP_SETTINGS.showSitesOnZoom
      }

      if (params.get('range_method')) rangeSettings.value.method = params.get('range_method')
      if (params.get('range_group')) rangeSettings.value.groupBy = params.get('range_group')
      if (params.get('range_buffer')) rangeSettings.value.bufferKm = Number(params.get('range_buffer'))
      if (params.get('range_min')) rangeSettings.value.minPoints = Number(params.get('range_min'))
      if (params.get('range_opacity')) rangeSettings.value.opacity = Number(params.get('range_opacity')) / 100
      if (params.get('range_hex')) rangeSettings.value.hexSize = Number(params.get('range_hex'))
    } finally {
      restoringFromURL = false
    }
  }

  const resetVisualizationState = () => {
    visualizationMode.value = 'points'
    heatmapSettings.value = { ...DEFAULT_HEATMAP_SETTINGS }
    rangeSettings.value = { ...DEFAULT_RANGE_SETTINGS }
    siteGridKm.value = DEFAULT_SITE_GRID_KM
    colorByChosen.value = false
    colorBy.value = automaticColorBy.value
  }

  watch(() => filterStore.filters, syncURLState, { deep: true })
  watch(() => useLegendStore().collapsedSpecies, syncURLState, { deep: true })
  watch(visualizationMode, syncURLState)
  watch(siteGridKm, syncURLState)
  watch(() => clusterSettings.value.compositionRings, syncURLState)
  watch(heatmapSettings, syncURLState, { deep: true })
  watch(rangeSettings, syncURLState, { deep: true })
  watch([basemap, colorBy, colorByChosen], syncURLState)

  watch(clusteringEnabled, value => { if (!exportMode && !restoringFromURL) setStorage('app-clustering-enabled', value) }, { flush: 'sync' })
  watch(clusterSettings, value => { if (!exportMode && !restoringFromURL) setStorage('app-cluster-settings', value) }, { deep: true, flush: 'sync' })
  watch(sizeByIndividuals, value => { if (!exportMode && !restoringFromURL) setStorage('map-size-by-individuals', value) }, { flush: 'sync' })
  watch(siteGridKm, value => { if (!exportMode && !restoringFromURL) setStorage('map-site-grid-km', value) }, { flush: 'sync' })
  watch(visualizationMode, value => { if (!exportMode && !restoringFromURL) setStorage('app-visualization-mode', value) }, { flush: 'sync' })
  watch(heatmapSettings, value => { if (!exportMode && !restoringFromURL) setStorage('app-heatmap-settings', value) }, { deep: true, flush: 'sync' })
  watch(rangeSettings, value => { if (!exportMode && !restoringFromURL) setStorage('app-range-settings', value) }, { deep: true, flush: 'sync' })
  watch(colorBy, value => { if (colorByChosen.value && !colorByFromLink && !exportMode) setStorage('map-color-by', value) })
  watch(mapStyle, value => setStorage('map-style', value), { deep: true })
  watch([colorBy, markerStyle, sizeByIndividuals, siteGridKm], () => { styleVersion.value++ }, { deep: true })
  watch(mapView, value => setStorage('map-view', value), { deep: true })
  watch(exportSettings, value => {
    if (exportMode) return
    const toStore = { ...value }
    toStore.enabled = false
    setStorage('app-export-settings', toStore)
  }, { deep: true })

  return {
    clusteringEnabled,
    clusterSettings,
    visualizationMode,
    DEFAULT_HEATMAP_SETTINGS,
    heatmapSettings,
    DEFAULT_RANGE_SETTINGS,
    rangeSettings,
    sizeByIndividuals,
    DEFAULT_SITE_GRID_KM,
    siteGridKm,
    colorBy,
    colorByChosen,
    setColorBy,
    mapStyle,
    markerScale,
    figurePies,
    markerStyle,
    figureContext,
    suitabilityCorner,
    suitabilityScale,
    styleVersion,
    legendSettings,
    exportSettings,
    exportMode: computed(() => exportMode),
    basemap,
    mapView,
    getPointsAtCoordinates,
    groupPointsBySpecies,
    getSpeciesWithPhotos,
    displayGeoJSON,
    colorByAttribute,
    speciesSubspeciesMap,
    colorPlan,
    speciesColorMap,
    baseColorMap,
    activeColorMap,
    coloredLabels,
    legendTitle,
    appendVisualizationURLParams,
    syncURLState,
    restoreVisualizationFromURL,
    resetVisualizationState,
  }
})
