<script setup>
import { inject, ref, shallowRef, computed, watch, onMounted, onUnmounted, nextTick } from 'vue'
import maplibregl from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import { useDataStore } from '../stores/data'
import { useLegendStore } from '../stores/legend'
import PointPopup from './PointPopup.vue'
import PlantPopup from './PlantPopup.vue'
import { Legend } from './Legend'
import { CORNERS, figureChrome, figureColors, figureMargin, figureMetrics, frameInsets, groupBox, hidesOccurrences, isFigure, journalSizes, measureInsetContent, showsLegend } from '../utils/figureChrome'
import { markerSizeTiers, pagePies } from '../utils/figurePies'
import { anyOverlap, coversLess, legendColumn, legendCover } from '../utils/figurePlacement'
import {
  MAP_STYLES,
  getStylesByTheme,
  getBasemapPair,
  useLocationSearch,
  useDataLayer,
  createStyleRecovery,
  useStyleSwitcher,
  useCountryBoundaries,
  useBoundingBoxSelection
} from '../composables/useMapEngine'
import { useSDMLayer } from '../composables/useSDMLayer'
import { SDM_ZONE, SUITABILITY_RAMPS, suitabilityLabel } from '../utils/suitabilityRamp'
import { useHostPlantLayer } from '../composables/useHostPlantLayer'
import { useAreaCircle } from '../composables/useAreaCircle'
import { recoverEarlyContextLoss } from '../utils/mapContextRecovery'
import { usePlanningStore } from '../stores/planning'
import { trackNorthUp } from '../utils/mapHelpers'
import { parseSharedMapView } from '../utils/sharedMapView'
import { EXPORT_BBOX_MAX_ZOOM, EXPORT_BBOX_PADDING, EXPORT_FRAME, exportSites, exportTitle, occlusionScore, overlayRects, parseBbox } from '../utils/exportMetadata'
import { clusterCircleRadius } from '../utils/clusterComposition'
import { COMBINED_GROUP } from '../utils/colorPlan'
import { MERGED_SIZE_CAP, markerSizeFactor, siteKeyFor } from '../utils/sites'
import { imageExportDimensions, waitForMapIdle } from '../utils/mapImageExport'
import { readClusterLeaves } from '../utils/clusterLeaves'
import { useLocalityLayer } from '../composables/useLocalityLayer'
import { useClusterComposition } from '../composables/useClusterComposition'
import { figureBaseRadius, HEX_RAMP, resolveHeatmapRamp, resolveHexRamp, visibleSiteRadius } from '../composables/useDataLayer'
import { computeLogTicks } from '../utils/hexGrid'
import SiteComparison from './SiteComparison.vue'
import AreaSummary from './AreaSummary.vue'
import { useAreaSummaryStore } from '../stores/areaSummary'
import { recordsWithin } from '../utils/areaSummary'
import { useThemeStore } from '../stores/theme'
import { useSDMStore } from '../stores/sdm'
import ThemeMenu from './ThemeMenu.vue'
import ThemeToggleButton from './ThemeToggleButton.vue'
import InstallButton from './InstallButton.vue'
import OfflinePacksButton from './OfflinePacksButton.vue'
import { useOfflinePacksStore } from '../stores/offlinePacksStore'
import { isOffline, online } from '../utils/connectivity'
import { offlineStyleFor } from '../utils/mapStyles'
import { registerOfflineProtocol, setOfflineDetail } from '../utils/offlineBasemap'
import MapModeSwitch from './MapModeSwitch.vue'
import { CircleDot, Layers, MapPin, Scan, X } from 'lucide-vue-next'
import { onClickOutside, useMediaQuery } from '@vueuse/core'

const store = useDataStore()
const isPhoneLayout = useMediaQuery('(max-width: 768px)')
const northUp = ref(true)
const toolsOpen = ref(false)
const toolsRef = ref(null)
const toolsButton = ref(null)
const siteComparison = ref(null)
onClickOutside(toolsRef, () => { toolsOpen.value = false })

function closeTools() {
  toolsOpen.value = false
  toolsButton.value?.focus()
}

const legendStore = useLegendStore()
const planning = usePlanningStore()
const area = useAreaSummaryStore()
const themeStore = useThemeStore()
const offlinePacks = useOfflinePacksStore()
const openOfflinePacks = inject('openOfflinePacks', () => {})
registerOfflineProtocol(maplibregl)
const sdmStore = useSDMStore()
// The export preview (not the fixed ?export=1 picture).
const figureMode = computed(() => isFigure(store.exportSettings))
// The occurrence legend, on the live map or in the figure.
const legendShown = computed(() => !store.exportSettings.enabled || showsLegend(store.exportSettings))
const emit = defineEmits(['map-ready', 'open-gallery', 'figure-warning', 'figure-outside'])
const mapWrapper = ref(null) // Parent wrapper element
const mapContainer = ref(null)
const pointPopupContainer = ref(null)
// MapLibre owns its internal render state; Vue only observes replacement.
const map = shallowRef(null)
let popup = null
// Satellite imagery reads like a dark basemap for label contrast.
const isDarkBasemap = () => MAP_STYLES[currentStyle.value]?.theme === 'night' || currentStyle.value === 'satellite'
// ?export=1: site labels stay clear of the title strip, legend, scale bar and credits.
const localityLayer = useLocalityLayer(map, {
  isDarkBasemap,
  obstacles: () => (store.exportSettings.enabled ? exportOverlays() : area.centre ? controlBoxes() : []),
  overMarkers: () => Boolean(area.centre) && !store.exportSettings.enabled,
  // Around an area, only the sites it counts are named, so the names agree with its number of sites.
  named: ([lng, lat]) => !area.centre || store.exportSettings.enabled || recordsWithin([{ lng, lat }], area.centre, area.radius).length > 0,
  textScale: () => (figureLayout.value ? figureLayout.value.text(7) / 12
    : store.exportSettings.enabled ? Math.min(12.5 / 12, ((mapContainer.value?.clientWidth || 800) / 620) * (12.5 / 12)) : 1),
})
const clusterComposition = useClusterComposition(map)
const sharedView = parseSharedMapView(new URLSearchParams(window.location.search).get('map_view'))
// `bbox=w,s,e,n` frames the map once (it never filters); it wins over map_view.
const linkedBbox = parseBbox(new URLSearchParams(window.location.search).get('bbox'))
const frameFromLink = Boolean(sharedView || linkedBbox)
let mapLoaded = false
// The linked bbox keeps framing the map (e.g. once the hidden map gets its size) until the visitor moves it.
let bboxActive = Boolean(linkedBbox)
// True while fitLinkedBbox itself moves the camera, so its own moveend keeps the bbox.
let ownFit = false
const legendRef = ref(null)
let legendChoice = null
let siteRegistry = null
let drawnRecords = []
let layerUpdates = 0

// Wrapper size (the available space) for accurate export preview calculations
const wrapperSize = ref({ width: 1600, height: 900 })
let wrapperResizeObserver = null
let mapContainerResizeObserver = null

// Enhanced popup state for multi-point locations
const showEnhancedPopup = ref(false)
const showNoRecords = computed(() =>
  !store.loading && store.sourceLoading.size === 0 && !store.exportSettings.enabled &&
  store.filteredGeoJSON?.features?.length === 0
)
const popupDocked = ref(false)
const activeDock = computed(() => {
  if (store.exportSettings.enabled) return null
  if (planning.showComparison && !planning.comparisonMinimized) return 'comparison'
  if (popupDocked.value && showEnhancedPopup.value) return 'detail'
  // On a phone the summary makes room while its centre is chosen on the map.
  if (area.centre && !(isPhoneLayout.value && area.picking)) return 'area'
  return null
})
watch(activeDock, () => nextTick(() => map.value?.resize()))
/** What lies over the live map, in map pixels: the area's circle and the names around it stay clear of these. */
function controlBoxes() {
  const origin = mapContainer.value.getBoundingClientRect()
  return [...mapWrapper.value.querySelectorAll('.map-layer-controls > *, .map-mode-switch, .search-input-wrapper, .bbox-controls, .field-sites-tab, .maplibregl-ctrl-top-right > *, .maplibregl-ctrl-bottom-right > *, .legend-container, .density-legend')]
    .map(element => element.getBoundingClientRect()).filter(box => box.width && box.height)
    .map(box => ({ x: box.left - origin.left, y: box.top - origin.top, width: box.width, height: box.height }))
}
const areaCircle = useAreaCircle(map, {
  isDarkBasemap: () => isDarkBasemap(), visible: () => !store.exportSettings.enabled, phone: () => isPhoneLayout.value,
  controlBoxes,
})
// Names of field sites stay readable over the fade around the area.
watch([() => area.centre, () => area.radius, () => store.exportSettings.enabled], () => { localityLayer.invalidate(); if (mapLoaded) localityLayer.refresh() })
// A link that says where the map was keeps it there; later choices frame the circle.
let areaFramed = frameFromLink
watch([() => area.centre, () => area.radius], ([centre]) => {
  if (!centre) return
  closeEnhancedPopup()
  if (planning.showComparison) planning.comparisonMinimized = true
  if (!mapLoaded) return
  if (areaFramed) areaFramed = false
  else nextTick(() => { map.value.resize(); areaCircle.fit() })
})
watch([isPhoneLayout, activeDock, showEnhancedPopup], () => { toolsOpen.value = false })
const enhancedPopupData = ref({
  popupType: 'point',
  coordinates: { lat: 0, lng: 0 },
  points: [],
  occurrence: null,
  taxon: null,
  isCluster: false,
  clusterStats: null
})

// Initialize composables
const {
  searchQuery,
  searchResults,
  isSearching,
  searchHint,
  showSearchResults,
  activeIndex: activeSearchIndex,
  searchInputRef,
  onSearchInput,
  selectSearchResult,
  onSearchKeydown,
  handleClickOutside,
  clearSearch,
  cleanup: cleanupSearch
} = useLocationSearch(map)


// Keep the popup card within the map while preserving its geographic anchor.
const fitPopupToMap = (currentPopup = popup) => {
  nextTick(() => requestAnimationFrame(() => {
    if (!currentPopup?.getElement() || popup !== currentPopup || isPhoneLayout.value) return // also when it closed meanwhile
    const bounds = currentPopup.getElement().getBoundingClientRect()
    const viewport = map.value.getContainer().getBoundingClientRect()
    const overflow = (start, end, min, max) => end > max ? end - max : start < min ? start - min : 0
    const x = overflow(bounds.left, bounds.right, viewport.left + 12, viewport.right - 12)
    // The card's top also clears the floating controls above it (toolbar row, map-mode switch, location search),
    // which sit over popups; a card that grows upward used to slide under the switch.
    const left = bounds.left - x, right = bounds.right - x
    let minTop = viewport.top + 12
    for (const el of mapWrapper.value?.querySelectorAll('.map-layer-controls > *, .map-mode-switch, .location-search .search-input-wrapper') || []) {
      const r = el.getBoundingClientRect()
      if (!r.width || r.top > viewport.top + 240 || r.right <= left || r.left >= right) continue
      minTop = Math.max(minTop, r.bottom + 8)
    }
    // The card is never taller than the room between those controls and the map's bottom edge: past that it
    // scrolls inside (a record with Genome open used to run off the screen with no way to reach its end).
    let box = bounds
    const card = currentPopup.getElement().querySelector('.point-popup')
    if (card) {
      const chrome = bounds.height - card.getBoundingClientRect().height // the tip under the card
      card.style.setProperty('--popup-room', `${Math.max(200, Math.floor(viewport.bottom - 12 - minTop - chrome))}px`)
      box = currentPopup.getElement().getBoundingClientRect()
    }
    let y = overflow(box.top, box.bottom, minTop, viewport.bottom - 12)
    // A card taller than the room left keeps its top (header, close button) in view.
    if (box.top - y < minTop) y = box.top - minTop
    if (x || y) map.value.panBy([x, y], { duration: 0 })
  }))
}

// Popup handler for data layer
const handleShowPopup = (data) => {
  if (popup) popup.remove()
  showEnhancedPopup.value = false
  if (popupDocked.value && planning.showComparison) planning.comparisonMinimized = true

  enhancedPopupData.value = {
    popupType: data.type === 'plant' ? 'plant' : 'point',
    coordinates: data.coordinates,
    points: data.points || [],
    occurrence: data.occurrence || null,
    occurrences: data.occurrences || null,
    taxon: data.taxon || null,
    initialSpecies: data.initialSpecies || null,
    initialSubspecies: data.initialSubspecies || null,
    isCluster: data.isCluster || false,
    clusterStats: data.clusterStats || null,
    spreadKm: data.spreadKm ?? null
  }

  nextTick(() => {
    showEnhancedPopup.value = true

    if (popupDocked.value) {
      // In docked mode, pan map to show the point (offset for panel width)
      const panelWidth = 400
      const mapWidth = map.value.getContainer().clientWidth
      const offsetX = -panelWidth / 2
      map.value.easeTo({
        center: data.lngLat,
        offset: [offsetX, 0],
        duration: 300,
      })
      return
    }

    nextTick(() => {
      if (pointPopupContainer.value) {
        popup = new maplibregl.Popup({
          closeButton: false,
          closeOnClick: true,
          maxWidth: '500px',
          className: 'custom-popup enhanced-popup'
        })
          .setLngLat(data.lngLat)
          .setDOMContent(pointPopupContainer.value)
          .addTo(map.value)

        fitPopupToMap(popup)
        popup.on('close', () => {
          showEnhancedPopup.value = false
          if (clearClusterExtentCircle) clearClusterExtentCircle()
        })
      }
    })
  })
}

const closeEnhancedPopup = () => {
  showEnhancedPopup.value = false
  if (popup) popup.remove()
  if (clearClusterExtentCircle) clearClusterExtentCircle()
}

const toggleDock = () => {
  popupDocked.value = !popupDocked.value

  if (popupDocked.value) {
    if (planning.showComparison) planning.comparisonMinimized = true
    if (popup) {
      popup.remove()
      popup = null
    }
    showEnhancedPopup.value = true

    nextTick(() => {
      if (map.value && enhancedPopupData.value.coordinates) {
        const panelWidth = 340
        map.value.easeTo({
          center: [enhancedPopupData.value.coordinates.lng, enhancedPopupData.value.coordinates.lat],
          offset: [-panelWidth / 2, 0],
          duration: 300,
        })
      }
    })
  } else {
    const data = enhancedPopupData.value
    showEnhancedPopup.value = false

    nextTick(() => {
      showEnhancedPopup.value = true
      nextTick(() => {
        if (pointPopupContainer.value && map.value) {
          popup = new maplibregl.Popup({
            closeButton: false,
            closeOnClick: true,
            maxWidth: '500px',
            className: 'custom-popup enhanced-popup'
          })
            .setLngLat([data.coordinates.lng, data.coordinates.lat])
            .setDOMContent(pointPopupContainer.value)
            .addTo(map.value)

          fitPopupToMap(popup)
          popup.on('close', () => {
            showEnhancedPopup.value = false
            if (clearClusterExtentCircle) clearClusterExtentCircle()
          })
        }
      })
    })
  }
}

const { addDataLayer, refreshFigurePies, fitBoundsToData, hexMaxCount, clearClusterExtentCircle, recreateClusterExtentCircle, updateClusterExtentColors, setStyleChanging } = useDataLayer(map, { onShowPopup: handleShowPopup, isDarkBasemap, figurePt: () => figureLayout.value?.pt ?? null, onDataChanged: (data, sites) => {
  siteRegistry = sites
  drawnRecords = data?.features || []
  layerUpdates++
  localityLayer.invalidate(data, sites)
  clusterComposition.invalidate(data, sites)
  if (figureMode.value) scheduleFigure()
} })
// Carto Positron or Dark Matter, as the page; without a connection, the map on this device.
const firstStyle = store.basemap || (themeStore.isDarkMode ? 'dark' : 'light')
// The basemap an offline one stands in for, until the connection returns.
let onlineStyle = isOffline() && !MAP_STYLES[firstStyle]?.offline ? firstStyle : null
const { currentStyle, switchStyle } = useStyleSwitcher(map, addDataLayer, {
  initialStyle: onlineStyle ? offlineStyleFor(onlineStyle) : firstStyle,
  recreateClusterExtentCircle,
  setStyleChanging,
  onStyleStart: () => invalidatePendingSDM(),
  onStyleReady: () => {
    hiddenLabels.clear() // they belonged to the previous style
    updateBasemapLabels()
    if (showBoundaries.value) {
      addBoundariesLayer()
    }
    recreateBboxVisualization()
    updateHostPlantLayer()
  },
  onStyleIdle: () => updateSDMLayer()
})
const { showBoundaries, boundariesFailed, toggleBoundaries, addBoundariesLayer } = useCountryBoundaries(map, currentStyle, {
  figureWidth: () => (figureLayout.value ? 0.5 * figureLayout.value.pt : null),
})
watch(currentStyle, () => { sdmStore.darkBasemap = isDarkBasemap() }, { immediate: true, flush: 'sync' })
const { updateLayer: updateSDMLayer, invalidatePending: invalidatePendingSDM, getSuitabilityAt, getVisibleExtents, cursorValue: sdmCursorValue, cursorPos: sdmCursorPos } = useSDMLayer(map)
const { updateLayer: updateHostPlantLayer } = useHostPlantLayer(map, { onShowPopup: handleShowPopup })
const {
  isDrawing: isBboxDrawing,
  enableDrawing: enableBboxDrawing,
  cancelDrawing: cancelBboxDrawing,
  clearBoundingBox,
  recreateBboxVisualization,
  clearBboxVisualization
} = useBoundingBoxSelection(map)

// Helper: check if map is operational (has a parsed style we can add layers to).
// Uses getStyle() instead of isStyleLoaded() because the latter returns false
// while GeoJSON source tiles are still being processed, blocking legitimate
// data updates even though the map can accept addSource/addLayer calls.
const isMapReady = () => {
  if (!map.value) return false
  try {
    return !!map.value.getStyle()
  } catch {
    return false
  }
}

// The basemap sizes its place names for the screen and the frame would cut them, so a figure hides them.
const hiddenLabels = new Map()
function updateBasemapLabels() {
  if (!isMapReady()) return
  const m = map.value
  if (!figureMode.value) {
    for (const [id, visibility] of hiddenLabels) if (m.getLayer(id)) m.setLayoutProperty(id, 'visibility', visibility)
    hiddenLabels.clear()
    return
  }
  for (const layer of m.getStyle().layers) {
    // The app's own symbols come from GeoJSON sources, without a source layer.
    if (layer.type !== 'symbol' || !layer['source-layer'] || hiddenLabels.has(layer.id)) continue
    hiddenLabels.set(layer.id, layer.layout?.visibility || 'visible')
    m.setLayoutProperty(layer.id, 'visibility', 'none')
  }
}

// Watch for theme/mode changes to update cluster extent circle colors
watch(
  () => [themeStore.currentTheme, themeStore.currentMode],
  () => {
    // Use nextTick to ensure CSS variables are updated
    nextTick(() => {
      if (updateClusterExtentColors) {
        updateClusterExtentColors()
      }
    })
  }
)

// The heatmap & hex density key reflects the active palette, metric, and basemap.
const isHeatmapHex = computed(() => store.visualizationMode === 'heatmap' && store.heatmapSettings.style === 'hex')
const isRangesHex = computed(() => store.visualizationMode === 'ranges' && store.rangeSettings.method === 'hexbin')
const showHexKey = computed(() => (isHeatmapHex.value || isRangesHex.value) && hexMaxCount.value > 0)
const activeHexRampStops = computed(() =>
  isHeatmapHex.value ? resolveHexRamp(store.heatmapSettings.palette, isDarkBasemap()) : HEX_RAMP
)
const hexRamp = computed(() => `linear-gradient(90deg, ${activeHexRampStops.value.join(', ')})`)
const hexLegendOpacity = computed(() =>
  isHeatmapHex.value ? store.heatmapSettings.opacity : store.rangeSettings.opacity
)
const hexLegendTitle = computed(() => {
  if (isHeatmapHex.value) {
    const size = store.heatmapSettings.hexSize
    return store.heatmapSettings.metric === 'species'
      ? `Species per ${size} km hex`
      : `Individuals per ${size} km hex`
  }
  return `Records per ${store.rangeSettings.hexSize} km hex`
})
const hexLegendTooltip = computed(() => {
  const size = isHeatmapHex.value ? store.heatmapSettings.hexSize : store.rangeSettings.hexSize
  return `Log scale · ${size} km hex cells`
})
const hexSingleLabel = computed(() => {
  if (isHeatmapHex.value) {
    return store.heatmapSettings.metric === 'species' ? '1 species' : '1 individual'
  }
  return '1 record'
})
const hexTicks = computed(() => computeLogTicks(hexMaxCount.value))
const densityRamp = computed(() => `linear-gradient(90deg, ${resolveHeatmapRamp(store.heatmapSettings.palette, isDarkBasemap()).slice(1).join(', ')})`)
const kdeLegendTitle = computed(() =>
  store.heatmapSettings.metric === 'species' ? 'Species richness' : 'Individual density'
)

// Map layer dropdown
const showMapLayerDropdown = ref(false)
const stylesByTheme = getStylesByTheme()
const mapLayerDropdownRef = ref(null)

// The basemap follows light/dark until the visitor picks one in the layers menu.
const basemapChosen = ref(Boolean(store.basemap))

// Select a map style from dropdown
const selectMapStyle = (styleKey) => {
  basemapChosen.value = true
  store.basemap = styleKey
  styleRecovery.cancel()
  onlineStyle = isOffline() && !MAP_STYLES[styleKey].offline ? styleKey : null
  switchStyle(styleKey)
  showMapLayerDropdown.value = false
}

let priorStyle
watch(() => store.exportSettings.enabled && store.exportSettings.journalLight, light => {
  if (light) priorStyle = currentStyle.value
  const target = light ? 'light' : priorStyle
  if (target && target !== currentStyle.value) switchStyle(target)
})

const marks = shallowRef([])
let figureObserver
let figureFrameId = null
let scaleControl = null
const DEFAULT_SCALE_WIDTH = 200

/** MapLibre measures the scale bar; a figure asks for one in proportion to its map. */
function setScaleWidth(maxWidth) {
  if (!scaleControl || scaleControl.options.maxWidth === maxWidth) return
  scaleControl.options.maxWidth = maxWidth
  scaleControl.setUnit('metric')
}

function updateFigure() {
  if (!map.value || !store.exportSettings.enabled) return
  if (figureLayout.value) {
    setScaleWidth(Math.round(figureLayout.value.mapWidth * 0.28))
    // Not during a gesture: a wider margin would resize the map under the pointer.
    if (!map.value.isMoving()) {
      const content = measureInsetContent(map.value, store.exportSettings, figureLayout.value.width)
      if (JSON.stringify(content) !== JSON.stringify(insetContent.value)) insetContent.value = content
    }
  }
  const still = figureLayout.value && !map.value.isMoving()
  if (still) refreshFigurePies()
  marks.value = figureChrome(map.value, store.exportSettings, isDarkBasemap(), { ...store.figureContext, pies: store.figurePies?.pies })
  updateWarning()
  if (still) emit('figure-outside', recordsOutside())
}
// New markers (another filter or colour) move the gaps in the grid.
watch(() => store.figurePies, scheduleFigure)
/** The figure's markers that reach into the map frame, in map pixels. */
const drawnPies = computed(() => {
  const figure = store.figurePies
  if (!figure) return []
  return pagePies(figure.pies, figure).map(pie => ({ ...pie, x: pie.x * figure.pt, y: pie.y * figure.pt, radius: pie.rPt * figure.pt }))
})
/** Whether the frame leaves out some of the records drawn. */
function recordsOutside() {
  const { clientWidth, clientHeight } = mapContainer.value
  const sites = store.visualizationMode === 'points' || store.visualizationMode === 'clusters' ? siteRegistry?.list() : null
  return (sites?.map(site => site.coordinates) || drawnRecords.map(({ geometry }) => geometry.coordinates)).some(position => {
    const { x, y } = map.value.project(position)
    return x < 0 || y < 0 || x > clientWidth || y > clientHeight
  })
}
function scheduleFigure() {
  figureFrameId ??= requestAnimationFrame(() => { figureFrameId = null; updateFigure() })
}
function updateWarning() {
  if (!map.value || !store.exportSettings.enabled) return
  const warnings = []
  if (showsLegend(store.exportSettings) && legendTruncated(mapContainer.value)) warnings.push('Legend is cut off: try Auto-place Legend, or a lower Text & legend size')
  const covered = figureMode.value && !map.value.isMoving()
    ? legendCover(figureBoxes().legend, { markers: drawnPies.value.map(pie => ({ ...pie, records: { length: pie.records } })) }).sites : 0
  if (covered) warnings.push(`The legend covers ${covered} ${covered === 1 ? 'marker' : 'markers'}: try Auto-place Legend`)
  if (Math.abs(map.value.getPitch()) > 0.01) warnings.push('Reset the map tilt to export SVG')
  if (figureMode.value && showBoundaries.value && boundariesFailed.value) warnings.push('Borders could not load')
  if (figureMode.value && MAP_STYLES[currentStyle.value]?.labelsInImage) warnings.push('This basemap has its place names in the image: choose Journal Light to leave them out')
  emit('figure-warning', warnings.join(' · '))
}
watch([() => store.exportSettings, currentStyle, boundariesFailed, () => store.visualizationMode, () => store.heatmapSettings, () => store.figureContext], () => {
  figureObserver?.disconnect()
  if (!store.exportSettings.enabled) return
  if (showEnhancedPopup.value) closeEnhancedPopup()
  updateFigure()
  // The legend can move, resize or load rows on its own; what is placed around it follows.
  figureObserver = new MutationObserver(records => {
    if (records.some(record => !record.target.closest?.('.figure-overlay'))) scheduleFigure()
  })
  figureObserver.observe(mapContainer.value, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'class'] })
}, { deep: true, flush: 'post' })

const MIN_ZOOM = 2
// Borders and site labels have their own switches in a figure; exploring gets its state back on close.
let exploringBorders = false
watch(figureMode, on => {
  const settings = store.exportSettings
  updateBasemapLabels()
  // A phone's small frame needs to zoom out further to show what a laptop's does.
  map.value?.setMinZoom(on ? 0 : MIN_ZOOM)
  if (on) {
    settings.includeOccurrences = true
    exploringBorders = showBoundaries.value
    legendLayout.value = { scale: 1, columns: 1 }
    settings.includeBorders = exploringBorders || sdmStore.activeSpecies.length > 0
    settings.includeSiteLabels = !(settings.aspectRatio in journalSizes) && planning.localitySettings.enabled
  } else {
    setScaleWidth(DEFAULT_SCALE_WIDTH)
    showBoundaries.value = exploringBorders
    if (isMapReady()) addBoundariesLayer()
  }
  localityLayer.invalidate()
  if (map.value) localityLayer.refresh()
}, { flush: 'sync' })
watch(() => sdmStore.activeSpecies.length > 0, active => { if (active && figureMode.value) store.exportSettings.includeBorders = true })
watch(() => (figureMode.value ? [store.exportSettings.includeBorders, figureLayout.value.pt] : null), (now, before) => {
  if (!now || (before && now.join() === before.join())) return
  showBoundaries.value = now[0]
  if (isMapReady()) addBoundariesLayer()
})
watch(() => [store.exportSettings.includeSiteLabels, store.exportSettings.uiScale, store.exportSettings.aspectRatio], () => {
  if (!figureMode.value || !map.value) return
  localityLayer.invalidate()
  localityLayer.refresh()
})


// Whatever changed the mode (this button, the palette menu, Smart Search, the system), the basemap
// moves to its light or dark pair unless the visitor chose one (onStyleReady handles boundaries).
watch(() => themeStore.currentMode, (mode) => {
  if ((basemapChosen.value && !onlineStyle) || !map.value || (store.exportSettings.enabled && store.exportSettings.journalLight)) return
  const pairedBasemap = getBasemapPair(currentStyle.value, mode)
  if (onlineStyle && !basemapChosen.value) onlineStyle = getBasemapPair(onlineStyle, mode)
  if (pairedBasemap !== currentStyle.value) switchStyle(pairedBasemap)
})

// The connection comes and goes: the map on this device stands in, and the visitor's basemap returns with it.
function returnToOnlineStyle() {
  if (!map.value || store.exportMode || !onlineStyle) return
  const back = onlineStyle
  onlineStyle = null
  if (MAP_STYLES[currentStyle.value]?.offline) switchStyle(back)
}
const styleRecovery = createStyleRecovery({ target: () => onlineStyle, restore: returnToOnlineStyle })
watch(online, connected => {
  styleRecovery.cancel()
  if (!map.value || store.exportMode) return
  if (!connected && !MAP_STYLES[currentStyle.value]?.offline) {
    onlineStyle = currentStyle.value
    switchStyle(offlineStyleFor(onlineStyle))
  } else if (connected) returnToOnlineStyle()
})
watch(() => offlinePacks.basemapUrl, url => setOfflineDetail(url, map.value), { immediate: true })

// A basemap that never arrives (its server is down, or a connection in name only) must not leave the map blank.
const STYLE_PATIENCE = 8000
let firstStyleTimer = null
function guardFirstStyle(target) {
  const replace = () => {
    if (map.value !== target || isMapReady() || MAP_STYLES[currentStyle.value]?.offline) return
    stop()
    onlineStyle = currentStyle.value
    switchStyle(offlineStyleFor(onlineStyle))
    if (!isOffline()) styleRecovery.start()
  }
  const stop = () => {
    clearTimeout(firstStyleTimer)
    target.off('error', replace)
  }
  target.on('error', replace)
  target.once('style.load', stop)
  firstStyleTimer = setTimeout(replace, STYLE_PATIENCE)
}

// Get current style name
const currentStyleName = computed(() => {
  return MAP_STYLES[currentStyle.value]?.name || 'Dark'
})

// Close dropdown when clicking outside
const handleMapLayerClickOutside = (event) => {
  if (mapLayerDropdownRef.value && !mapLayerDropdownRef.value.contains(event.target)) {
    showMapLayerDropdown.value = false
  }
}

// Sync legendStore showLegend with dataStore legendSettings
watch(() => store.legendSettings.showLegend, (show) => {
  legendStore.showLegend = show
}, { immediate: true })

const REFERENCE_WIDTH = 970
const insetContent = ref({})
// The legend layout auto-placement chose: full or smaller text, one or two columns.
const legendLayout = ref({ scale: 1, columns: 1 })
watch(legendLayout, ({ scale }) => { store.suitabilityScale = scale }, { immediate: true, flush: 'sync' })

/** The paper that fits the free space at the output's proportions, and the map inside its margins. */
const figureLayout = computed(() => {
  if (!figureMode.value) return null
  let size
  try { size = imageExportDimensions(store.exportSettings) } catch { size = { width: 3, height: 2 } }
  const targetAspectRatio = size.width / size.height
  const wrapperWidth = Math.max(1, wrapperSize.value.width - (isPhoneLayout.value ? 16 : 40))
  const wrapperHeight = Math.max(1, wrapperSize.value.height - (isPhoneLayout.value ? 16 : 40))
  const wrapperAspectRatio = wrapperWidth / wrapperHeight

  let paperWidth, paperHeight
  if (targetAspectRatio >= wrapperAspectRatio) {
    // Target is wider - constrain by width, calculate height
    paperWidth = wrapperWidth
    paperHeight = wrapperWidth / targetAspectRatio
  } else {
    // Target is taller - constrain by height, calculate width
    paperHeight = wrapperHeight
    paperWidth = wrapperHeight * targetAspectRatio
  }

  const width = Math.round(paperWidth)
  const height = Math.round(paperHeight)
  const { left, right, top, bottom } = frameInsets(store.exportSettings, width, insetContent.value)
  return { width, height, left, top, mapWidth: Math.max(1, width - left - right), mapHeight: Math.max(1, height - top - bottom),
    ...figureMetrics(store.exportSettings, width) }
})

// Markers keep their share of the picture on any screen: a laptop preview's width sets their size.
watch(() => (figureLayout.value ? +(figureLayout.value.width / REFERENCE_WIDTH).toFixed(3) : 1), scale => { store.markerScale = scale }, { immediate: true })

const figurePaperStyle = computed(() => (figureLayout.value ? {
  width: `${figureLayout.value.width}px`, height: `${figureLayout.value.height}px`,
  background: figureColors(isDarkBasemap()).paper,
} : {}))

const mapContainerStyle = computed(() => {
  // ?export=1 always uses one frame, so text has one size in every picture.
  if (store.exportMode) return { width: `${EXPORT_FRAME.width}px`, height: `${EXPORT_FRAME.height}px`, boxSizing: 'content-box' }
  const layout = figureLayout.value
  if (!layout) return {}
  return { position: 'absolute', left: `${layout.left}px`, top: `${layout.top}px`,
    width: `${layout.mapWidth}px`, height: `${layout.mapHeight}px`,
    '--pt': `${layout.pt}px`, '--figure-text': `${layout.text(7)}px`,
    '--scale-room': `${figureLegend.value.reserve ? figureLegend.value.reserve.height : 0}px` }
})

// Sizes the legend needs to match the rest of the figure: text at 7 pt, and room for the scale bar.
const figureLegend = computed(() => {
  const layout = figureLayout.value
  if (!layout) return null
  const bar = groupBox(marks.value, 'scale-bar')
  // Text never goes below 6 pt, also when auto-placement asks for less.
  const scale = Math.max(6 * layout.pt, layout.text(7) * legendLayout.value.scale) / 13
  const figure = store.figurePies
  const pies = drawnPies.value
  return {
    scale,
    columns: legendLayout.value.columns,
    margin: figureMargin(layout.pt),
    reserve: bar && { width: bar.width + 8 * layout.pt, height: bar.height + 3 * layout.pt },
    outline: figure && { color: figure.outline, width: figure.strokePt * layout.pt / scale },
    merged: pies.some(pie => pie.siteKeys.length > 1),
    combined: pies.some(pie => pie.slices.some(slice => slice.key === COMBINED_GROUP.key)),
    // Drawn at the size the markers have on the map, whatever the size of the legend's text.
    sizes: figure && store.exportSettings.includeMarkerSizes && store.sizeByIndividuals
      ? markerSizeTiers(pies, figure.radiusOf).map(tier => ({ ...tier, radius: tier.rPt * layout.pt / scale })) : [],
  }
})


// Lifecycle
onMounted(() => {
  initMap()
  document.addEventListener('click', handleClickOutside)
  document.addEventListener('click', handleMapLayerClickOutside)

  // Set up ResizeObserver on WRAPPER for calculating export preview dimensions
  if (mapWrapper.value) {
    wrapperSize.value = {
      width: mapWrapper.value.clientWidth,
      height: mapWrapper.value.clientHeight
    }

    wrapperResizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        wrapperSize.value = {
          width: entry.contentRect.width,
          height: entry.contentRect.height
        }
      }
    })
    wrapperResizeObserver.observe(mapWrapper.value)
  }

  // Set up ResizeObserver on MAP CONTAINER to trigger MapLibre resize when container dimensions change
  // This is critical: MapLibre needs to resize its canvas when the container size changes
  if (mapContainer.value) {
    mapContainerResizeObserver = new ResizeObserver(() => {
      // Tell MapLibre to resize its canvas to match the new container dimensions
      if (map.value) {
        map.value.resize()
      }
    })
    mapContainerResizeObserver.observe(mapContainer.value)
  }
})

onUnmounted(() => {
  figureObserver?.disconnect()
  if (figureFrameId !== null) cancelAnimationFrame(figureFrameId)
  clusterComposition.cleanup()
  localityLayer.cleanup()
  if (addDataLayerTimer) clearTimeout(addDataLayerTimer)
  clearTimeout(firstStyleTimer)
  styleRecovery.cancel()
  if (map.value) {
    map.value.remove()
    map.value = null
  }
  if (wrapperResizeObserver) {
    wrapperResizeObserver.disconnect()
    wrapperResizeObserver = null
  }
  if (mapContainerResizeObserver) {
    mapContainerResizeObserver.disconnect()
    mapContainerResizeObserver = null
  }
  document.removeEventListener('click', handleClickOutside)
  document.removeEventListener('click', handleMapLayerClickOutside)
  cleanupSearch()
})

// Map initialization
const initMap = () => {
  const styleConfig = MAP_STYLES[currentStyle.value]

  map.value = new maplibregl.Map({
    container: mapContainer.value,
    style: styleConfig.style,
    center: (!linkedBbox && sharedView?.center) || [-60, -5],
    zoom: (!linkedBbox && sharedView?.zoom) || 4,
    // A linked bbox is the starting camera, so tiles load once at that zoom
    // (jumping there right after the first data load broke symbol queries).
    ...(linkedBbox ? { bounds: [[linkedBbox[0], linkedBbox[1]], [linkedBbox[2], linkedBbox[3]]],
      fitBoundsOptions: linkedBboxFit() } : {}),
    attributionControl: false,
    maxZoom: 18,
    minZoom: MIN_ZOOM,
    canvasContextAttributes: {
      preserveDrawingBuffer: true
    }
  })

  guardFirstStyle(map.value)
  recoverEarlyContextLoss(map.value, mapContainer.value, () => MAP_STYLES[currentStyle.value].style)
  trackNorthUp(map.value, northUp)
  // MapLibre only resets pitch on compass clicks with visualizePitch enabled.
  map.value.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right')
  scaleControl = new maplibregl.ScaleControl({ maxWidth: DEFAULT_SCALE_WIDTH, unit: 'metric' })
  map.value.addControl(scaleControl, 'bottom-right')
  map.value.addControl(new maplibregl.AttributionControl({ compact: false }), 'bottom-right')
  map.value.addControl(new maplibregl.FullscreenControl(), 'top-right')

  map.value.on('move', updateFigure)
  map.value.on('moveend', updateFigure)
  map.value.on('resize', updateFigure)
  map.value.on('load', async () => {
    updateFigure()
    // Shape images are generated on-demand in addDataLayer
    localityLayer.attach()
    clusterComposition.attach()
    addDataLayer({ skipZoom: frameFromLink || !!area.centre })
    mapLoaded = true
    areaCircle.attach()
    if (area.centre && !areaFramed) areaCircle.fit()
    areaFramed = false
    updateHostPlantLayer()
    updateSDMLayer()
    emit('map-ready', map.value)
  })

  map.value.on('resize', () => { if (bboxActive) fitLinkedBbox({ resize: false }) })

  map.value.on('moveend', () => {
    const center = map.value.getCenter()
    const params = new URLSearchParams(window.location.search)
    // Any move but the bbox fit itself (the visitor, a fly-to, a search) ends the linked
    // frame: share where the map is now. A moveend that left the camera on the fitted
    // frame (a resize refitted by the handler above, a style switch) keeps it.
    if (bboxActive && !ownFit && !atLinkedFrame()) {
      params.delete('bbox')
      bboxActive = false
    }
    params.set('map_view', [center.lng.toFixed(5), center.lat.toFixed(5), map.value.getZoom().toFixed(2)].join(','))
    window.history.replaceState({}, '', `${window.location.pathname}?${params}`)
  })

  // Close cluster popup when cluster data is recalculated
  // When zooming, MapLibre fires sourcedata events with tile property - we detect when
  // new tiles are loaded at a different zoom level than when popup was opened
  let clusterPopupZoom = null

  map.value.on('sourcedata', (e) => {
    if (e.sourceId !== 'points-source') return

    // If clustering is on and we have a cluster popup open, check for tile zoom changes
    if (store.clusteringEnabled && showEnhancedPopup.value && enhancedPopupData.value.isCluster) {
      if (e.tile && e.isSourceLoaded) {
        const tileZoom = e.tile.tileID?.overscaledZ
        if (clusterPopupZoom !== null && tileZoom !== clusterPopupZoom) {
          closeEnhancedPopup()
          clusterPopupZoom = null
        }
      }
    }
  })

  // Track zoom level when cluster popup opens
  watch(showEnhancedPopup, (isOpen) => {
    if (isOpen && enhancedPopupData.value.isCluster) {
      clusterPopupZoom = Math.floor(map.value.getZoom())
    } else {
      clusterPopupZoom = null
    }
  })
}

// Track previous data length to detect actual data changes
let previousDataLength = 0

// Handle open gallery from popup
// The record popup stays open under the full-screen gallery, so closing the gallery returns to it.
const handleOpenGallery = (mode = 'butterflies') => {
  emit('open-gallery', mode)
}

// Debounced addDataLayer to batch rapid successive calls
let addDataLayerTimer = null
let pendingLayerOptions = null
const debouncedAddDataLayer = (options = {}) => {
  // Merge options: skipZoom is false if ANY call wants zoom
  if (pendingLayerOptions) {
    pendingLayerOptions.skipZoom = pendingLayerOptions.skipZoom && (options.skipZoom !== false)
  } else {
    pendingLayerOptions = { ...options }
  }
  if (addDataLayerTimer) clearTimeout(addDataLayerTimer)
  addDataLayerTimer = setTimeout(() => {
    const opts = pendingLayerOptions || {}
    pendingLayerOptions = null
    addDataLayerTimer = null
    if (!isMapReady()) return // A pending style switch will rebuild with the latest data.
    if (performance.PERF_DEBUG) console.time('[Perf] addDataLayer')
    addDataLayer(opts)
    if (performance.PERF_DEBUG) console.timeEnd('[Perf] addDataLayer')
  }, 50)
}

// Watch for displayGeoJSON changes
watch(
  () => store.displayGeoJSON,
  () => {
    // The filtered records: a figure without occurrences is not a new selection to frame.
    const newLength = store.filteredGeoJSON?.features?.length || 0

    if (!isMapReady()) return

    const dataLengthChanged = newLength !== previousDataLength
    previousDataLength = newLength

    const shouldSkipZoom = frameFromLink || !!area.centre || !dataLengthChanged || clusteringJustToggled

    // Reset the clustering flag after we've used it
    if (clusteringJustToggled) {
      clusteringJustToggled = false
    }

    debouncedAddDataLayer({ skipZoom: shouldSkipZoom })
  }
)

// Track clustering toggle to prevent zoom
let clusteringJustToggled = false

// Watch clusteringEnabled to toggle clustering on/off
// Since displayGeoJSON no longer changes when clustering toggles (no pre-aggregation),
// we need to explicitly call addDataLayer here
watch(
  () => store.clusteringEnabled,
  (enabled) => {
    clusteringJustToggled = true
    if (!isMapReady()) return
    debouncedAddDataLayer({ skipZoom: true })
  },
  { flush: 'sync' }
)

// Watch for clustering settings changes (for radius, etc.)
watch(
  () => store.clusterSettings,
  () => {
    if (!isMapReady()) return
    debouncedAddDataLayer({ skipZoom: true })
  },
  { deep: true }
)

// Watch for visualization mode changes (points <-> heatmap)
watch(
  () => store.visualizationMode,
  () => {
    if (!isMapReady()) return
    debouncedAddDataLayer({ skipZoom: true })
  }
)

// Watch for heatmap settings changes
watch(
  () => store.heatmapSettings,
  () => {
    if (!isMapReady()) return
    if (store.visualizationMode === 'heatmap') {
      debouncedAddDataLayer({ skipZoom: true })
    }
  },
  { deep: true }
)

// Watch for range settings changes
watch(
  () => store.rangeSettings,
  () => {
    if (!isMapReady()) return
    if (store.visualizationMode === 'ranges') {
      debouncedAddDataLayer({ skipZoom: true })
    }
  },
  { deep: true }
)

// Watch for bounding box cleared externally (e.g., from sidebar reset)
watch(
  () => store.boundingBox,
  (val) => {
    if (!val) clearBboxVisualization()
  }
)

// Watch for styling/color/shape changes that require map layer rebuild
watch(
  [() => store.styleVersion, () => legendStore.styleVersion],
  () => {
    if (!isMapReady()) return
    debouncedAddDataLayer({ skipZoom: true })
  }
)

// Watch for focusPoint changes
watch(
  () => store.focusPoint,
  (point) => {
    if (!point || !map.value) return

    if (popup) popup.remove()
    showEnhancedPopup.value = false

    map.value.flyTo({
      center: [point.lng, point.lat],
      zoom: 12,
      duration: 1500
    })

    map.value.once('moveend', () => {
      // The gallery targets one specimen, even when filters hide it at a shared site.
      enhancedPopupData.value = {
        coordinates: { lat: point.lat, lng: point.lng },
        points: [point.properties],
        initialSpecies: point.properties?.scientific_name,
        initialSubspecies: point.properties?.subspecies,
        spreadKm: 0
      }

      showEnhancedPopup.value = true

      // Wait for the popup DOM element to render before attaching to map
      nextTick(() => {
        if (pointPopupContainer.value) {
          popup = new maplibregl.Popup({
            closeButton: false,
            closeOnClick: true,
            maxWidth: '500px',
            className: 'custom-popup enhanced-popup'
          })
            .setLngLat([point.lng, point.lat])
            .setDOMContent(pointPopupContainer.value)
            .addTo(map.value)

          fitPopupToMap(popup)
          popup.on('close', () => {
            showEnhancedPopup.value = false
          })
        }
      })

      store.focusPoint = null
    })
  }
)
watch([() => planning.localitySettings, () => planning.shortlistIds, () => planning.hiddenLabelIds, () => planning.selectedSiteId], () => {
  localityLayer.invalidate()
  localityLayer.refresh()
}, { deep: true })

// A site chosen in a cluster popup or the field sites panel: fly there, then open its popup, as a click on its
// marker would (it used to close the popup and leave the reader to find the marker).
watch(() => planning.focusRequestId, () => {
  const id = planning.selectedSiteId
  const site = planning.sites.find(s => s.id === id)
  if (!site || !map.value) return
  closeEnhancedPopup()
  const recorded = site.recordedPoints || []
  const lngLat = recorded.length === 1 ? recorded[0] : site.coordinates
  const gridKm = store.siteGridKm
  const keys = new Set(recorded.map(coords => siteKeyFor(coords, gridKm)))
  const points = (store.filteredGeoJSON?.features || [])
    .filter(f => Array.isArray(f.geometry?.coordinates) && keys.has(siteKeyFor(f.geometry.coordinates, gridKm)))
    .map(f => f.properties)
  const request = planning.focusRequestId
  let opened = false
  const open = () => {
    // Only once, and not if another site was chosen meanwhile.
    if (opened || request !== planning.focusRequestId || !points.length || !map.value) return
    opened = true
    handleShowPopup({ type: 'point', coordinates: { lat: lngLat[1], lng: lngLat[0] }, lngLat, points })
  }
  map.value.once('moveend', open)
  // A fly-to that does not move the camera may end without a moveend.
  setTimeout(open, 1200)
  map.value.flyTo({ center: lngLat, zoom: Math.max(map.value.getZoom(), 11), duration: 600 })
})

// Title strip of ?export=1, composed from the active filters only.
const exportTitleText = computed(() => exportTitle(store.filters))

function linkedBboxFit() {
  return { padding: EXPORT_BBOX_PADDING, maxZoom: EXPORT_BBOX_MAX_ZOOM }
}

function linkedBboxCamera() {
  const [w, s, e, n] = linkedBbox
  const camera = map.value.cameraForBounds([[w, s], [e, n]], linkedBboxFit())
  return camera ? { center: maplibregl.LngLat.convert(camera.center), zoom: camera.zoom } : null
}

/** The camera is the linked bbox's fit for the current size (true when that cannot be computed yet). */
function atLinkedFrame() {
  if (!linkedBbox || !map.value) return false
  const camera = linkedBboxCamera()
  if (!camera) return true
  const m = map.value
  const center = m.getCenter()
  return Math.abs(center.lng - camera.center.lng) < 1e-7 && Math.abs(center.lat - camera.center.lat) < 1e-7 &&
    Math.abs(m.getZoom() - camera.zoom) < 1e-4 && !m.getBearing()
}

/** Re-frame the linked bbox for the measured container, without animation, only if the camera differs. */
function fitLinkedBbox({ resize = true } = {}) {
  if (!linkedBbox || !map.value) return
  const m = map.value
  ownFit = true
  try {
    if (resize) m.resize()
    const camera = linkedBboxCamera()
    if (!camera || atLinkedFrame()) return
    m.jumpTo({ center: camera.center, zoom: camera.zoom, bearing: 0 })
  } finally {
    ownFit = false
  }
}

const nextFrame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
async function waitUntil(condition, deadline, message) {
  while (!condition()) {
    if (performance.now() > deadline) throw new Error(message)
    await new Promise(resolve => setTimeout(resolve, 50))
  }
}

/** A style switch halfway can leave MapLibre work unanswered; then report it instead of staying busy. */
function within(deadline, task) {
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('The map is still loading. Try again in a moment.')), Math.max(1000, deadline - performance.now()))
  })
  return Promise.race([task(), timeout]).finally(() => clearTimeout(timer))
}

/** Site labels laid out for the current view and overlays: two clean passes after the map is idle. */
async function settleLabels(deadline) {
  // MapLibre can throw from a symbol query while a source update is still being
  // placed, so a failed pass waits and retries.
  let clean = 0
  let lastError = null
  while (clean < 2) {
    if (performance.now() > deadline) throw new Error(`The site labels did not settle for export: ${lastError?.message || 'unknown error'}`)
    await waitForMapIdle(map.value, Math.max(1000, deadline - performance.now()))
    await nextFrame()
    try {
      await localityLayer.refresh()
      clean++
    } catch (error) {
      lastError = error
      clean = 0
      await new Promise(resolve => setTimeout(resolve, 250))
    }
  }
}

/** How many drawn markers (and their records) the overlays cover at the current placement. */
async function currentOcclusion() {
  const state = await collectExportState()
  const { sites } = exportSites(state.markers, state.labels, null, { frame: state.view.frame, overlays: state.overlays })
  return occlusionScore(sites)
}

const LEGEND_CORNERS = ['bottom-right', 'bottom-left']
const fewerHidden = (a, b) => a.records < b.records || (a.records === b.records && a.sites < b.sites)

/**
 * ?export=1: keep the legend where it is unless it covers a drawn marker or label;
 * then try the bottom corners (the top ones would cover the title strip) and keep the
 * placement that covers the fewest records. Labels are laid out again around it.
 */
async function chooseLegendPlacement(deadline) {
  const legend = legendRef.value
  const start = legend?.exportPlacement?.()
  if (!start) { legendChoice = null; return }
  let best = { placement: start, score: await currentOcclusion() }
  let tried = 1
  if (best.score.sites > 0) {
    for (const corner of LEGEND_CORNERS) {
      legend.setExportCorner(corner)
      await nextTick()
      localityLayer.invalidate()
      await settleLabels(deadline)
      const score = await currentOcclusion()
      tried++
      if (fewerHidden(score, best.score)) best = { placement: legend.exportPlacement(), score }
      if (!score.sites) break
    }
    const now = legend.exportPlacement()
    if (now.corner !== best.placement.corner || now.x !== best.placement.x || now.y !== best.placement.y) {
      legend.restoreExportPlacement(best.placement)
      await nextTick()
      localityLayer.invalidate()
      await settleLabels(deadline)
    }
  }
  legendChoice = { corner: best.placement.corner, placements_tried: tried,
    occluded_sites: best.score.sites, occluded_records: best.score.records }
}

// Tried in order until one shows every row and hides no site.
const LEGEND_LAYOUTS = [{ scale: 1, columns: 1 }, { scale: 1, columns: 2 }, { scale: 0.8, columns: 1 }, { scale: 0.8, columns: 2 }]

// The zone labels are long, so the tooltip opens to the left of the cursor in the right half of the map.
const sdmTooltipStyle = computed(() => {
  const { x, y } = sdmCursorPos.value
  const width = wrapperSize.value.width
  return { top: `${y - 10}px`, ...(width && x > width / 2 ? { right: `${width - x + 15}px` } : { left: `${x + 15}px` }) }
})

/** Boxes of the legend with the suitability scale, and of the other elements over the map. */
function figureBoxes() {
  const container = mapContainer.value
  const origin = container.getBoundingClientRect()
  const legend = legendShown.value ? container.querySelector('.legend-container')?.getBoundingClientRect() : null
  return {
    legend: [
      legend && { x: legend.left - origin.left, y: legend.top - origin.top, width: legend.width, height: legend.height },
      groupBox(marks.value, 'suitability-scale'),
    ].filter(Boolean),
    reserved: ['scale-bar', 'north-arrow'].map(id => groupBox(marks.value, id)).filter(Boolean),
  }
}

/** What the legend hides where it is now. */
function figureCover(markers, suitability) {
  const { legend, reserved } = figureBoxes()
  const cut = (legendShown.value && legendTruncated(mapContainer.value)) || anyOverlap([...legend, ...reserved])
  return { cut: cut ? 1 : 0, ...legendCover(legend, { markers, reserved, suitability }) }
}

/**
 * Figure legend: complete if it can be, in the corner that hides the fewest markers, then records, then
 * predicted habitat, together with the suitability scale placed around it.
 */
async function placeFigureLegend() {
  const { markers } = await collectExportState()
  const place = async ({ corner, layout }) => {
    legendLayout.value = layout
    store.suitabilityCorner = corner
    legendRef.value?.setExportCorner?.(corner)
    await nextTick()
    // The legend counts the rows that fit over two double frames.
    await nextFrame()
    await nextFrame()
    updateFigure()
  }
  const suitability = (x, y) => {
    const { lng, lat } = map.value.unproject([x, y])
    return Math.max(0, ...(getSuitabilityAt(lng, lat) || []).filter(item => item.zone !== SDM_ZONE.NOVEL).map(item => item.value))
  }
  const start = legendRef.value?.exportPlacement?.().corner
  let best = null
  for (const layout of LEGEND_LAYOUTS) {
    if (best && (!legendShown.value || !(best.cover.cut || best.cover.sites))) break
    for (const corner of [start, ...CORNERS].filter((value, i, all) => CORNERS.includes(value) && all.indexOf(value) === i)) {
      await place({ corner, layout })
      const cover = figureCover(markers, suitability)
      if (!best || coversLess(cover, best.cover)) best = { corner, layout, cover }
    }
  }
  await place(best)
  localityLayer.invalidate()
  await localityLayer.refresh()
  return { corner: best.corner, cut: best.cover.cut, occluded_sites: best.cover.sites, occluded_records: best.cover.records }
}

/**
 * Frame everything the prediction draws, for a figure without occurrences, and move its scale off the habitat.
 */
async function fitToPrediction() {
  const extents = getVisibleExtents()
  if (!extents.length) throw new Error('No suitability map to fit yet. Turn on Occurrences, or wait for the map to load.')
  const bounds = new maplibregl.LngLatBounds()
  for (const [west, south, east, north] of extents) bounds.extend([west, south]).extend([east, north])
  const camera = map.value.cameraForBounds(bounds, { padding: 6 * figureLayout.value.pt, bearing: map.value.getBearing() })
  if (camera) map.value.jumpTo(camera)
  await waitForVisualReady()
  return placeFigureLegend()
}

/**
 * Frame the drawn records so that no marker, at its size for the new zoom, touches the map edge. The legend
 * moves only if it hides something; if no corner is free, the records make room for it beside them.
 */
async function fitToRecords() {
  const m = map.value
  if (!m) return
  if (hidesOccurrences(store.exportSettings)) return fitToPrediction()
  const hidden = new Set(legendStore.hiddenItems || [])
  const bounds = new maplibregl.LngLatBounds()
  const located = (store.displayGeoJSON?.features || []).filter(({ geometry }) => geometry?.coordinates?.every(Number.isFinite))
  const shown = located.filter(({ properties }) => !hidden.has(properties?.[store.colorByAttribute]))
  // With every legend entry hidden, the records still set the region.
  for (const { geometry } of shown.length ? shown : located) bounds.extend(geometry.coordinates)
  if (bounds.isEmpty()) throw new Error('No records to fit. Change the filters first.')
  const spare = 6 * (figureLayout.value?.pt ?? 1)
  let camera = null
  let zoom = m.getZoom()
  let padding
  let pad
  const fit = sides => m.cameraForBounds(bounds, { padding: { ...padding, ...sides }, maxZoom: 10, bearing: m.getBearing() })
  // Marker size depends on the zoom being computed; three rounds settle it.
  for (let i = 0; i < 3; i++) {
    const style = { pointSize: 10, borderWidth: 0, ...store.markerStyle }
    const radius = store.visualizationMode === 'clusters' ? drawnMarkerRadius('cluster', { individuals: 1e6 })
      : figureLayout.value ? figureBaseRadius(style, zoom, figureLayout.value.pt) * MERGED_SIZE_CAP * figureLayout.value.pt
        : visibleSiteRadius(style, zoom, MERGED_SIZE_CAP) + 1.5
    pad = radius + spare
    // The scale bar keeps the bottom strip.
    padding = { top: pad, left: pad, right: pad, bottom: pad + (figureLegend.value?.reserve?.height || 0) }
    camera = fit()
    if (!camera) return
    zoom = camera.zoom
  }
  m.jumpTo(camera)
  await waitForVisualReady()
  const { markers } = await collectExportState()
  const cover = figureCover(markers)
  if (!cover.cut && !cover.sites) return
  const placed = await placeFigureLegend()
  if ((!placed.cut && !placed.occluded_sites) || !legendShown.value || m.getBearing()) return placed
  const gaps = { left: m.project(bounds.getSouthWest()).x, right: mapContainer.value.clientWidth - m.project(bounds.getNorthEast()).x }
  legendLayout.value = { scale: 0.8, columns: 1 }
  await nextTick()
  await nextFrame()
  await nextFrame()
  const width = Math.max(...figureBoxes().legend.map(box => box.width))
  const beside = legendColumn(gaps, width + figureLegend.value.margin + pad, pad)
  const aside = beside && fit(beside)
  // Down to half the size; past that the corner that hides least is the better figure.
  if (aside && aside.zoom >= zoom - 1) {
    m.jumpTo(aside)
    await waitForVisualReady()
  }
  return placeFigureLegend()
}

/**
 * Before a scripted export: style and data layer in place, linked bbox framed in
 * the current frame size, the map idle, the legend placed and site labels laid
 * out for this view.
 */
async function prepareExport({ timeoutMs = 30000 } = {}) {
  const deadline = performance.now() + timeoutMs
  await waitUntil(() => mapLoaded && isMapReady() && map.value.isStyleLoaded() && layerUpdates > 0 &&
    !addDataLayerTimer, deadline, 'The map layers did not finish loading for export.')
  fitLinkedBbox()
  await waitUntil(() => !map.value.isMoving(), deadline, 'The map did not stop moving for export.')
  // Labels avoid the overlays as they are now.
  localityLayer.invalidate()
  await settleLabels(deadline)
  if (store.exportMode) await chooseLegendPlacement(deadline)
  await nextFrame()
  await waitForMapIdle(map.value, Math.max(1000, deadline - performance.now()))
}

const OVERLAY_SELECTORS = [
  ['title', '.export-title-strip'],
  ['legend', '.legend-container'],
  ['legend', '.density-legend'],
  ['scale', '.maplibregl-ctrl-scale, #scale-bar'],
  ['title', '#north-arrow'],
  ['legend', '#suitability-scale'],
  ['attribution', '.maplibregl-ctrl-attrib'],
]

/** Title strip, legend, scale bar and credits as boxes in CSS px of the canvas (export metadata). */
function exportOverlays() {
  const m = map.value
  if (!m) return []
  const container = m.getContainer()
  const settings = store.exportSettings
  const boxes = []
  for (const [kind, selector] of OVERLAY_SELECTORS) {
    if (kind === 'legend' && selector !== '#suitability-scale' && !legendShown.value) continue
    if (kind === 'scale' && !settings.includeScaleBar) continue
    if (kind === 'attribution' && !settings.includeAttribution) continue
    for (const node of container.querySelectorAll(selector)) {
      if (getComputedStyle(node).visibility === 'hidden') continue
      boxes.push({ kind, rect: node.getBoundingClientRect() })
    }
  }
  return overlayRects(boxes, m.getCanvas().getBoundingClientRect())
}

/** Outer radius (CSS px) of a drawn marker, as the data layer draws it, with its light halo or ring. */
function drawnMarkerRadius(kind, { sizeFactor = 1, individuals = 1 } = {}) {
  const zoom = map.value.getZoom()
  const style = { pointSize: 10, borderWidth: 0, ...store.markerStyle }
  if (kind === 'cluster') return clusterCircleRadius(individuals) + 4
  const factor = kind === 'merged'
    ? (store.sizeByIndividuals === false ? 1 : markerSizeFactor(individuals, MERGED_SIZE_CAP))
    : (Number(sizeFactor) || 1)
  return visibleSiteRadius(style, zoom, factor) + 1.5
}

/**
 * Everything the captured picture depends on that the map owns, as one string:
 * data layer updates, basemap, camera, frame, overlays, title and placed labels.
 * A different value after the capture means the picture may not match its metadata.
 */
function exportStateVersion() {
  const m = map.value
  if (!m) return ''
  const center = m.getCenter()
  const container = m.getContainer()
  return JSON.stringify([layerUpdates, currentStyle.value, center.lng, center.lat, m.getZoom(), m.getBearing(), m.getPitch(),
    container.clientWidth, container.clientHeight, exportOverlays(), exportTitleState(), localityLayer.placedLabels()])
}

function exportTitleState() {
  const strip = map.value?.getContainer().querySelector('.export-title-strip')
  if (!strip) return { title: null, truncated: false }
  return { title: strip.textContent.trim() || null, truncated: strip.scrollWidth > strip.clientWidth + 1 }
}

/** Rows hidden behind "+ N more" or the legend's scrollbar are not in the picture. */
function legendTruncated(container) {
  if (container.querySelector('.legend-container .legend-more--button')) return true
  if ([...container.querySelectorAll('.legend-container .legend-label')].some(el => el.scrollWidth > el.clientWidth + 1)) return true
  const content = container.querySelector('.legend-container .legend-content')
  return Boolean(content && content.scrollHeight > content.clientHeight + 1)
}

/** The drawn camera, markers and labels; called by the capture once the map is settled. */
async function collectExportState() {
  const m = map.value
  const bounds = m.getBounds()
  const center = m.getCenter()
  const container = m.getContainer()
  const view = {
    bbox: [bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth()],
    center: [center.lng, center.lat],
    zoom: m.getZoom(),
    frame: { width: container.clientWidth, height: container.clientHeight },
    fit: { padding: EXPORT_BBOX_PADDING, max_zoom: EXPORT_BBOX_MAX_ZOOM },
    bbox_requested: linkedBbox,
  }
  const figure = figureMode.value ? store.figurePies : null
  const layers = figure ? [] : ['points-layer', 'clusters'].filter(id => m.getLayer(id))
  const rendered = layers.length ? m.queryRenderedFeatures({ layers }) : []
  const source = m.getSource('points-source')
  const seen = new Set()
  const markers = figure ? drawnPies.value.map(({ id, siteKeys, lng, lat, x, y, radius }) => ({
    kind: siteKeys.length > 1 ? 'merged' : 'site', id: siteKeys.length > 1 ? id : siteKeys[0], lng, lat, x, y, radius,
    records: siteKeys.flatMap(key => siteRegistry.get(key).records) })) : []
  for (const feature of rendered) {
    const props = feature.properties || {}
    const isCluster = Boolean(props.cluster)
    const key = isCluster ? `c:${props.cluster_id}` : `s:${props.site_key}`
    if (seen.has(key)) continue
    seen.add(key)
    if (isCluster) {
      const leaves = await readClusterLeaves(source, props.cluster_id, props.point_count)
      const [lng, lat] = feature.geometry.coordinates
      const kind = siteRegistry?.merged ? 'merged' : 'cluster'
      const point = m.project([lng, lat])
      markers.push({ kind, id: props.cluster_id, lng, lat, x: point.x, y: point.y,
        radius: drawnMarkerRadius(kind, { individuals: Number(props.individuals ?? props.point_count) || 1 }),
        records: siteRegistry ? siteRegistry.records(leaves) : [] })
    } else {
      const site = siteRegistry?.get(props.site_key)
      if (!site) continue
      const point = m.project(site.coordinates)
      markers.push({ kind: 'site', id: site.key, lng: site.coordinates[0], lat: site.coordinates[1], x: point.x, y: point.y,
        radius: drawnMarkerRadius('site', { sizeFactor: site.sizeFactor }), records: site.records })
    }
  }
  const title = exportTitleState()
  return {
    view,
    basemap: currentStyle.value,
    markers,
    labels: localityLayer.placedLabels(),
    legendTruncated: legendTruncated(container),
    overlays: exportOverlays(),
    title: title.title,
    titleTruncated: title.truncated,
    legendPlacement: legendChoice,
    // Recorded lng/lat to CSS px of the canvas, at this camera.
    project: lngLat => m.project(lngLat),
  }
}

/**
 * Non-reframing readiness check for interactive Hybrid SVG export: waits for
 * pending debounced data rebuilds, camera motion, locality labels, and cluster
 * composition rings without panning, zooming, or moving the legend.
 */
async function waitForVisualReady({ timeoutMs = 15000 } = {}) {
  const deadline = performance.now() + timeoutMs
  await nextTick() // a camera move just made may still ask for a new marker layer
  await waitUntil(() => mapLoaded && isMapReady() && map.value.isStyleLoaded() && !addDataLayerTimer,
    deadline, 'The map layers did not finish loading for export.')
  await waitUntil(() => !map.value.isMoving(), deadline, 'The map did not stop moving for export.')
  refreshFigurePies()
  await waitForMapIdle(map.value, Math.max(1000, deadline - performance.now()))
  await within(deadline, async () => {
    await clusterComposition.refresh()
    await clusterComposition.whenReady()
    await localityLayer.whenReady()
  })
  await waitForMapIdle(map.value, Math.max(1000, deadline - performance.now()))
  updateFigure()
  await nextFrame()
}

defineExpose({
  async autoPlaceLegend() {
    await waitForVisualReady()
    if (figureMode.value) return placeFigureLegend()
    await chooseLegendPlacement(performance.now() + 15000)
    return legendChoice
  },
  fitToRecords,
  prepareExport,
  collectExportState,
  exportStateVersion,
  waitForVisualReady,
  getLocalityLabels: () => localityLayer.placedLabelDetails(),
  getCurrentStyleKey: () => currentStyle.value,
  getHexMaxCount: () => hexMaxCount.value,
})
</script>

<template>
  <div ref="mapWrapper" class="map-wrapper" :class="{ 'export-mode': store.exportSettings.enabled, 'figure-mode': figureMode, 'panel-docked': !!activeDock, 'comparison-docked': activeDock === 'comparison', 'area-docked': activeDock === 'area', 'area-picking': area.picking, 'popup-open': showEnhancedPopup && !popupDocked }">
    <!-- The paper of an exported figure: the map plus the margin that holds its axes, title and credit. -->
    <div class="figure-paper" :style="figurePaperStyle">
    <div
      ref="mapContainer"
      class="map"
      :class="{ 'figure-map': figureMode, 'map-export-preview': store.exportSettings.enabled, 'north-up': northUp,
        'print-dark': isDarkBasemap(), 'no-credits': !store.exportSettings.includeAttribution,
        'no-scale': !store.exportSettings.includeScaleBar }"
      :style="mapContainerStyle"
    >
      <svg v-if="store.exportSettings.enabled" class="figure-overlay" width="100%" height="100%" aria-hidden="true">
        <g v-for="group in marks" :id="group.id" :key="group.id">
          <linearGradient v-for="gradient in group.gradients" :id="gradient.id" :key="gradient.id">
            <stop v-for="(stop, i) in gradient.stops" :key="i" :offset="stop.offset" :stop-color="stop.color" />
          </linearGradient>
          <component v-for="(mark, i) in group.marks" :key="i" :is="mark.tag" v-bind="mark.attrs">{{ mark.text }}</component>
        </g>
      </svg>
      <div v-if="store.visualizationMode === 'heatmap' && !isHeatmapHex && legendShown" class="density-legend" role="note" title="Relative density of filtered records">
        <strong>{{ kdeLegendTitle }}</strong>
        <div class="density-ramp" :style="{ background: densityRamp }"></div><div class="density-scale"><span>Low</span><span>High</span></div>
      </div>
      <!-- Interactive Hex Grid (Heatmap Hex or Ranges Hex Density): exact log-scale numeric ticks. -->
      <div v-else-if="showHexKey && legendShown" class="density-legend" role="note" :title="hexLegendTooltip">
        <strong>{{ hexLegendTitle }}</strong>
        <!-- Ramp and swatch at the layer's fill opacity, so they match the hexagons. -->
        <template v-if="hexMaxCount > 1">
          <div class="density-ramp" :style="{ background: hexRamp, opacity: hexLegendOpacity }"></div><div class="density-scale"><span v-for="tick in hexTicks" :key="tick">{{ tick.toLocaleString() }}</span></div>
        </template>
        <!-- Single maximum value: one swatch instead of a 1-to-1 gradient. -->
        <div v-else class="density-single"><span class="density-swatch" :style="{ background: activeHexRampStops[activeHexRampStops.length - 1], opacity: hexLegendOpacity }"></span>{{ hexSingleLabel }}</div>
      </div>
      <div v-if="store.exportMode" class="export-title-strip">{{ exportTitleText }}</div>
      <!-- Legend Component (customizable, draggable; hidden in heatmap mode where density colorbar is the key) -->
      <Legend
        v-if="legendShown && store.visualizationMode !== 'heatmap'"
        ref="legendRef"
        :container-ref="mapContainer"
        :figure="figureLegend"
      />
    </div>
    </div>

    <SiteComparison
      v-if="!store.exportSettings.enabled"
      ref="siteComparison"
      :export-block-reason="store.exportBlockReason"
      @collapse="toolsButton?.focus()"
    />

    <div v-if="showNoRecords" class="map-empty-notice" role="status">
      <span>No records match these filters.</span>
      <button type="button" @click="store.resetAllFilters">Reset filters</button>
    </div>

    <!-- Popup: rendered via MapLibre popup (undocked) or right panel (docked) -->
    <div v-show="!popupDocked">
      <div ref="pointPopupContainer">
        <PointPopup
          v-if="showEnhancedPopup && !popupDocked && enhancedPopupData.popupType !== 'plant'"
          :coordinates="enhancedPopupData.coordinates"
          :points="enhancedPopupData.points"
          :initial-species="enhancedPopupData.initialSpecies"
          :initial-subspecies="enhancedPopupData.initialSubspecies"
          :is-cluster="enhancedPopupData.isCluster"
          :cluster-stats="enhancedPopupData.clusterStats"
          :spread-km="enhancedPopupData.spreadKm"
          @close="closeEnhancedPopup"
          @open-gallery="handleOpenGallery"
          @toggle-dock="toggleDock"
          @focus-site="planning.focusSite"
          @layout-change="fitPopupToMap()"
        />
        <PlantPopup
          v-else-if="showEnhancedPopup && !popupDocked"
          :coordinates="enhancedPopupData.coordinates"
          :occurrence="enhancedPopupData.occurrence"
          :occurrences="enhancedPopupData.occurrences"
          :taxon="enhancedPopupData.taxon"
          @close="closeEnhancedPopup"
          @open-gallery="handleOpenGallery"
          @toggle-dock="toggleDock"
          @focus-site="planning.focusSite"
        />
      </div>
    </div>

    <!-- Docked detail panel (right sidebar) -->
    <Transition name="panel-slide">
      <div v-if="activeDock === 'detail'" class="detail-panel-dock">
        <div class="detail-panel-header">
          <span>Detail Panel</span>
          <div class="detail-panel-actions">
            <button @click="toggleDock" class="detail-panel-btn" title="Undock to popup">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14">
                <rect x="3" y="3" width="18" height="18" rx="2"/>
                <path d="M9 3v18"/>
              </svg>
            </button>
            <button @click="closeEnhancedPopup" class="detail-panel-btn" title="Close">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14">
                <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
              </svg>
            </button>
          </div>
        </div>
        <div class="detail-panel-body">
          <PointPopup
            v-if="enhancedPopupData.popupType !== 'plant'"
            :coordinates="enhancedPopupData.coordinates"
            :points="enhancedPopupData.points"
            :initial-species="enhancedPopupData.initialSpecies"
            :initial-subspecies="enhancedPopupData.initialSubspecies"
            :is-cluster="enhancedPopupData.isCluster"
            :cluster-stats="enhancedPopupData.clusterStats"
            :spread-km="enhancedPopupData.spreadKm"
            @close="closeEnhancedPopup"
            @open-gallery="handleOpenGallery"
            @toggle-dock="toggleDock"
            @focus-site="planning.focusSite"
          />
          <PlantPopup
            v-else
            :coordinates="enhancedPopupData.coordinates"
            :occurrence="enhancedPopupData.occurrence"
            :occurrences="enhancedPopupData.occurrences"
            :taxon="enhancedPopupData.taxon"
            @close="closeEnhancedPopup"
            @open-gallery="handleOpenGallery"
            @toggle-dock="toggleDock"
            @focus-site="planning.focusSite"
          />
        </div>
      </div>
    </Transition>




    <Transition name="panel-slide">
      <AreaSummary v-if="activeDock === 'area'" />
    </Transition>
    <div v-if="area.picking && !store.exportSettings.enabled" class="area-pick-notice" role="status">
      {{ isPhoneLayout ? 'Tap' : 'Click' }} the map to summarise the area around a point
      <button type="button" aria-label="Stop choosing a point" @click="area.picking = false"><X :size="16" aria-hidden="true" /></button>
    </div>

    <!-- Location Search -->
    <div v-show="!store.exportSettings.enabled" ref="searchInputRef" class="location-search" :class="{ 'has-results': showSearchResults && searchResults.length > 0 }">
      <div class="search-input-wrapper">
        <svg class="search-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <circle cx="11" cy="11" r="8"/>
          <path d="m21 21-4.35-4.35"/>
        </svg>
        <input
          v-model="searchQuery"
          type="text"
          placeholder="Search location..."
          aria-label="Search location"
          role="combobox"
          aria-autocomplete="list"
          aria-controls="location-search-results"
          :aria-expanded="showSearchResults && searchResults.length > 0"
          :aria-activedescendant="showSearchResults && activeSearchIndex >= 0 ? `location-result-${activeSearchIndex}` : undefined"
          @input="onSearchInput"
          @focus="showSearchResults = searchResults.length > 0"
          @keydown.escape="clearSearch"
          @keydown="onSearchKeydown"
        />
        <svg
          v-if="isSearching"
          class="search-spinner"
          viewBox="0 0 24 24"
        >
          <circle cx="12" cy="12" r="10" stroke="currentColor" stroke-width="2" fill="none" stroke-dasharray="31.4" stroke-dashoffset="10"/>
        </svg>
        <button
          v-else-if="searchQuery"
          class="search-clear"
          @click="clearSearch"
          title="Clear search"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <line x1="18" y1="6" x2="6" y2="18"/>
            <line x1="6" y1="6" x2="18" y2="18"/>
          </svg>
        </button>
      </div>

      <p v-if="searchHint" class="search-results search-hint" role="status">{{ searchHint }}</p>
      <!-- Search Results Dropdown -->
      <div v-if="showSearchResults && searchResults.length > 0" id="location-search-results" class="search-results" role="listbox" aria-label="Places">
        <button
          v-for="(result, index) in searchResults"
          :id="`location-result-${index}`"
          :key="index"
          type="button"
          role="option"
          :aria-selected="index === activeSearchIndex"
          class="search-result-item"
          :class="{ 'is-active': index === activeSearchIndex }"
          tabindex="-1"
          @mouseenter="activeSearchIndex = index"
          @click="selectSearchResult(result)"
        >
          <svg class="result-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/>
            <circle cx="12" cy="10" r="3"/>
          </svg>
          <span class="result-name">{{ result.name }}</span>
        </button>
      </div>
    </div>

    <!-- Bounding Box Controls -->
    <div v-if="!isPhoneLayout && !store.exportSettings.enabled" class="bbox-controls">
      <button
        v-if="!store.boundingBox"
        class="bbox-draw-btn"
        :class="{ drawing: isBboxDrawing }"
        @click="enableBboxDrawing"
        :title="isBboxDrawing ? 'Drawing...' : 'Draw bounding box to filter area'"
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <rect x="3" y="3" width="18" height="18" rx="0" ry="0" stroke-dasharray="4 2"/>
        </svg>
      </button>
      <button
        v-else
        class="bbox-clear-btn"
        @click="clearBoundingBox"
        title="Clear spatial filter"
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <line x1="18" y1="6" x2="6" y2="18"/>
          <line x1="6" y1="6" x2="18" y2="18"/>
        </svg>
        <span>Clear Area</span>
      </button>
      <button
        type="button" class="bbox-draw-btn" :class="{ drawing: area.picking }" :aria-pressed="area.picking"
        title="Summarise the area around a point" aria-label="Summarise the area around a point"
        @click="area.picking = !area.picking"
      ><CircleDot :size="18" aria-hidden="true" /></button>
    </div>

    <!-- SDM cursor value tooltip -->
    <div
      v-if="sdmCursorValue"
      class="sdm-cursor-tooltip"
      :style="sdmTooltipStyle"
    >
      <div
        v-for="item in sdmCursorValue"
        :key="item.species"
        class="sdm-cursor-row"
        :class="SUITABILITY_RAMPS[item.speciesIndex]"
      >
        <span class="sdm-cursor-dot"></span>
        <span class="sdm-cursor-species">{{ item.species }}</span>
        <span class="sdm-cursor-value">{{ suitabilityLabel(item) }}</span>
      </div>
    </div>

    <!-- Map Layer Controls -->
    <div v-if="!isPhoneLayout && !store.exportSettings.enabled" ref="mapLayerDropdownRef" class="map-layer-controls">
      <!-- Base Map Dropdown -->
      <div class="map-layer-dropdown">
        <button
          class="dropdown-trigger"
          :aria-label="`Basemap: ${currentStyleName}`"
          :aria-expanded="showMapLayerDropdown"
          @click.stop="showMapLayerDropdown = !showMapLayerDropdown"
        >
          <svg class="layer-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <polygon points="12 2 2 7 12 12 22 7 12 2"/>
            <polyline points="2 17 12 22 22 17"/>
            <polyline points="2 12 12 17 22 12"/>
          </svg>
          <span>{{ currentStyleName }}</span>
          <svg class="chevron" :class="{ open: showMapLayerDropdown }" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <polyline points="6 9 12 15 18 9"/>
          </svg>
        </button>

        <Transition name="dropdown">
          <div v-if="showMapLayerDropdown" class="dropdown-menu">
            <!-- Day Themes -->
            <div class="theme-group">
              <div class="theme-label">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                  <circle cx="12" cy="12" r="5"/>
                  <line x1="12" y1="1" x2="12" y2="3"/>
                  <line x1="12" y1="21" x2="12" y2="23"/>
                  <line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/>
                  <line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/>
                  <line x1="1" y1="12" x2="3" y2="12"/>
                  <line x1="21" y1="12" x2="23" y2="12"/>
                  <line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/>
                  <line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/>
                </svg>
                Day
              </div>
              <button
                v-for="style in stylesByTheme.day"
                :key="style.key"
                :class="{ active: currentStyle === style.key }"
                @click="selectMapStyle(style.key)"
              >
                {{ style.name }}
              </button>
            </div>

            <!-- Night Themes -->
            <div class="theme-group">
              <div class="theme-label">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                  <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>
                </svg>
                Night
              </div>
              <button
                v-for="style in stylesByTheme.night"
                :key="style.key"
                :class="{ active: currentStyle === style.key }"
                @click="selectMapStyle(style.key)"
              >
                {{ style.name }}
              </button>
            </div>

            <!-- Divider -->
            <div class="dropdown-divider"></div>

            <!-- Overlays -->
            <div class="overlay-section">
              <label class="overlay-toggle">
                <input
                  type="checkbox"
                  :checked="showBoundaries"
                  @change="toggleBoundaries"
                />
                <span>Country Borders</span>
              </label>
            </div>
          </div>
        </Transition>
      </div>

      <!-- Theme Dropdown -->
      <ThemeMenu variant="map" />

      <!-- Light/Dark Mode Toggle -->
      <ThemeToggleButton class="mode-toggle-btn" />
      <InstallButton v-if="online" />
      <OfflinePacksButton @open="openOfflinePacks" />

      <!-- Points / Clusters / Heatmap / Ranges -->
      <MapModeSwitch class="map-mode-switch--toolbar" />
    </div>

    <template v-else-if="!store.exportSettings.enabled && !activeDock && !showEnhancedPopup">
      <button
        v-if="isBboxDrawing"
        class="mobile-record-count is-filtered"
        aria-label="Cancel area selection"
        @click="cancelBboxDrawing"
      >
        Drag to select an area <X :size="16" aria-hidden="true" />
      </button>
      <slot v-else-if="!toolsOpen" name="phone-count" />
      <div
        v-if="!isBboxDrawing"
        ref="toolsRef"
        class="map-tools"
        @keydown.esc="closeTools"
      >
        <button
          ref="toolsButton"
          class="map-tools-button"
          aria-label="Map layers and tools"
          aria-controls="map-tools-panel"
          :aria-expanded="toolsOpen"
          @click="toolsOpen = !toolsOpen"
        >
          <X v-if="toolsOpen" :size="21" aria-hidden="true" />
          <Layers v-else :size="21" aria-hidden="true" />
        </button>
        <section v-if="toolsOpen" id="map-tools-panel" class="map-tools-panel" aria-label="Map layers and tools">
          <MapModeSwitch stacked />
          <label class="basemap-choice">
            Basemap
            <select :value="currentStyle" @change="selectMapStyle($event.target.value)">
              <optgroup v-for="(styles, group) in stylesByTheme" :key="group" :label="group === 'day' ? 'Day' : 'Night'">
                <option v-for="style in styles" :key="style.key" :value="style.key">{{ style.name }}</option>
              </optgroup>
            </select>
          </label>
          <label class="overlay-toggle">
            <input type="checkbox" :checked="showBoundaries" @change="toggleBoundaries" />
            Country borders
          </label>
          <button @click="closeTools(); siteComparison.openPanel()">
            <MapPin :size="18" aria-hidden="true" /> Field sites
          </button>
          <button v-if="store.boundingBox" @click="clearBoundingBox(); closeTools()">
            <X :size="18" aria-hidden="true" /> Clear area
          </button>
          <button v-else @click="enableBboxDrawing(); closeTools()">
            <Scan :size="18" aria-hidden="true" /> Select area
          </button>
          <button @click="area.picking = true; closeTools()">
            <CircleDot :size="18" aria-hidden="true" /> Summarise an area
          </button>
        </section>
      </div>
    </template>
  </div>
</template>


<style scoped src="./map-container-styles.css"></style>

<style scoped>
.search-hint { padding: 10px 12px; color: var(--color-text-secondary); font-size: 13px; }
.density-legend { position: absolute; z-index: 3; bottom: 64px; right: 10px; width: 176px; padding: 8px 10px; border-radius: 8px; color: var(--color-text-primary); background: var(--color-bg-secondary); border: 1px solid var(--color-border); font-size: 12px; pointer-events: auto; }
.density-legend strong { display: block; margin-bottom: 8px; }
.density-ramp { height: 9px; border-radius: 3px; }
.density-scale { display: flex; justify-content: space-between; margin-top: 4px; font-variant-numeric: tabular-nums; font-size: 11px; }
:deep(.hex-hover-popup) { pointer-events: none; }
.density-single { display: flex; align-items: center; gap: 8px; }
.density-swatch { width: 14px; height: 14px; border-radius: 3px; }
/* Docked panel on a laptop (the map is about 340 px wide): the key goes up under the Field sites tab, clear of the
   species legend at the bottom left. */
@media (min-width: 601px) and (max-width: 1279px) { .map-wrapper.panel-docked .density-legend { top: 268px; bottom: auto; } }
@media (max-width: 600px) { .density-legend { right: 8px; width: 144px; } }
.map-empty-notice { position: absolute; z-index: 3; top: 50%; left: 50%; transform: translate(-50%, -50%); display: flex; align-items: center; gap: 12px; width: max-content; max-width: calc(100% - 32px); padding: 10px 12px 10px 16px; border-radius: 8px; color: var(--color-text-primary); background: var(--color-bg-secondary); border: 1px solid var(--color-border); box-shadow: 0 4px 16px rgba(0,0,0,.25); font-size: 13px; }
.map-empty-notice button { flex: none; padding: 6px 10px; border-radius: 6px; color: var(--color-accent-text); background: transparent; border: 1px solid var(--color-accent); font: inherit; cursor: pointer; }
.map-empty-notice button:hover { background: rgb(var(--color-accent-rgb) / 0.12); }
</style>
