import { ref } from 'vue'
import maplibregl from 'maplibre-gl'
import { useDataStore } from '../stores/data'
import { useLegendStore } from '../stores/legend'
import { generateSpeciesBorderColors } from '../utils/colors'
import {
  buildHeatmapIntensityExpression,
  buildHeatmapOpacityExpression,
  buildHeatmapRadiusExpression,
  HEATMAP_RAMPS,
  HEATMAP_STOPS,
  HEX_STOPS,
  resolveHeatmapRamp,
  resolveHexRamp,
  withHeatmapWeights,
} from '../utils/heatmap'
import { buildHexGrid } from '../utils/hexGrid'
import { readClusterLeaves } from '../utils/clusterLeaves'
import { computeClusterStats, haversineDistance } from '../utils/clusterStats'
import { OTHER_COLOR } from '../utils/colorPlan'
import { drawSitePie, foldMinorSegments, groupRecordsBySite, MERGED_SIZE_CAP, pieSignature, summarizeSites } from '../utils/sites'
import { PIE_STEPS, quantizePieSegments, resolveMergedPieSegments } from '../utils/siteQuantization'
import { buildFigurePies, drawFigurePie, FIGURE_STROKE_PT, figureRadiusPt, figureSlices, MIN_FIGURE_RADIUS_PT } from '../utils/figurePies'
import { figureColors } from '../utils/figureChrome'
import { getSingleSpeciesName } from '../utils/taxonRank'
import {
  generateColoredShapeImage,
  getColoredShapeImageName
} from '../utils/shapes'
import {
  removeLayerAndSource,
  generateCirclePolygon,
  getThemeAccentColor,
  colorToRgba
} from '../utils/mapHelpers'
import { generateRangePolygons, generateHexBins, invalidateRangeCache } from '../utils/rangePolygons'
import { DYNAMIC_COLORS } from '../utils/constants'
import { log } from '../utils/logger'
import { toPlainRangesProps } from '../utils/wbinDecode'

/** Resolve single-species stroke and shape for a site marker regardless of record order. */
export function resolveSiteMarkerStyle(site, {
  shapesEnabled = false,
  speciesBordersEnabled = false,
  speciesBorderColors = {},
  getGroupShape = () => 'circle',
  defaultBorderColor = '#ffffff',
} = {}) {
  const species = getSingleSpeciesName(site?.records)
  const stroke = species && (speciesBordersEnabled || shapesEnabled)
    ? speciesBorderColors[species] || defaultBorderColor
    : defaultBorderColor
  const shape = shapesEnabled && species ? getGroupShape(species) || 'circle' : 'circle'
  return { species, stroke, shape }
}

/** Category colours for range-mode record points (not aggregated into sites). */
export function buildPointColorExpression({ colorMap, colorAttribute, speciesColorMap, collapsedSpecies }) {
  const entries = Object.entries(colorMap)
  let expression = entries.length === 0
    ? OTHER_COLOR
    : ['match', ['get', colorAttribute], ...entries.flat(), OTHER_COLOR]

  if (collapsedSpecies.length > 0) {
    expression = ['case', ...collapsedSpecies.flatMap(species => [
      ['==', ['get', 'scientific_name'], species], speciesColorMap[species] || OTHER_COLOR
    ]), expression]
  }
  return expression
}

const CLUSTER_RADII = [12, 16, 20, 25, 32]
// Overlapping sites merge, so markers can stay legible at continental zooms.
export const POINT_CIRCLE_SCALE_STOPS = [[3, 0.55], [6, 0.75], [10, 1], [14, 1.5]]
export const BORDER_SCALE_STOPS = [[3, 0.33], [10, 1]]
// Site icons are 32 CSS px square, so icon-size 1 renders a 16 px radius.
export const SITE_ICON_RADIUS = 16
const clusterOutlineName = radius => `cluster-outline-${radius}`

/** Clusters sum the individuals of their sites; thresholds match clusterCircleRadius. */
export function buildClusterOutlineExpression() {
  return ['step', ['get', 'individuals'],
    clusterOutlineName(12), 20, clusterOutlineName(16),
    50, clusterOutlineName(20), 100, clusterOutlineName(25),
    500, clusterOutlineName(32)]
}

export function interpolateZoom(stops, zoom) {
  const upper = stops.findIndex(([at]) => zoom <= at)
  if (upper === -1) return stops[stops.length - 1][1]
  if (upper === 0) return stops[0][1]
  const [startZoom, startValue] = stops[upper - 1]
  const [endZoom, endValue] = stops[upper]
  return startValue + (endValue - startValue) * (zoom - startZoom) / (endZoom - startZoom)
}

/** The zoom that sets a marker's size. A figure reads it at the reference width, so it is the same on every screen. */
export const markerZoom = (style, zoom) => zoom - (style.zoomShift || 0)

/** Border width inside the marker icon. The icon is scaled to the paper as a whole, so its border must not be scaled before. */
export const iconBorderWidth = style => (style.borderWidth || 0) / (style.markerScale ?? 1)

/** Outer radius of a site marker in screen pixels, including half its border. */
export function visibleSiteRadius(style, mapZoom, sizeFactor = 1) {
  const zoom = markerZoom(style, mapZoom)
  const circleRadius = style.pointSize * 0.9 * interpolateZoom(POINT_CIRCLE_SCALE_STOPS, zoom) * sizeFactor
  const borderWidth = (style.borderWidth || 0) * interpolateZoom(BORDER_SCALE_STOPS, zoom)
  return circleRadius + borderWidth / 2
}

const SITE_SIZE = ['get', 'size_factor']

/** Radius expression shared by site icons and hover rings. */
function siteRadiusExpression(style, extra = 0, sizeFactor = SITE_SIZE) {
  const base = style.pointSize * 0.9
  return ['interpolate', ['linear'], ['zoom'],
    ...POINT_CIRCLE_SCALE_STOPS.flatMap(([zoom, scale]) => [
      zoom + (style.zoomShift || 0), ['+', ['*', base * scale, sizeFactor], extra],
    ])]
}

/** Pie or shape icons for site markers, scaled with zoom and site size. */
export function buildSiteIconSize(style, sizeFactor = SITE_SIZE) {
  const base = style.pointSize * 0.9
  return ['interpolate', ['linear'], ['zoom'],
    ...POINT_CIRCLE_SCALE_STOPS.map(([zoom, scale]) => {
      const border = style.borderWidth * interpolateZoom(BORDER_SCALE_STOPS, zoom) / 2
      return [zoom + (style.zoomShift || 0), ['/', ['+', ['*', base * scale, sizeFactor], border], SITE_ICON_RADIUS]]
    }).flat()]
}

/**
 * Sites closer on screen than about one marker width merge into one marker
 * (MapLibre clustering in point view); zooming in splits them again.
 */
export const mergeRadius = style => Math.round(style.pointSize * 2)

/** Radius of a one-record marker on a figure's page, in points; it grows with the zoom as on the live map. */
export const figureBaseRadius = (style, zoom, pt) => Math.max(MIN_FIGURE_RADIUS_PT, visibleSiteRadius(style, zoom) / pt)
const MERGE_MAX_ZOOM = 16

/** Size factor of a merged marker: markerSizeFactor(individuals, MERGED_SIZE_CAP). */
export function mergedSizeFactorExpression(sizeByIndividuals) {
  return sizeByIndividuals
    ? ['min', MERGED_SIZE_CAP, ['+', 1, ['*', 0.35, ['log10', ['max', 1, ['get', 'individuals']]]]]]
    : 1
}

/**
 * Image name of a merged marker's pie: its colour-group counts in 24ths, so
 * the image can be drawn on demand (styleimagemissing) and shared.
 */
export function mergedPieNameExpression(prefix, groupCount) {
  const counts = Array.from({ length: groupCount }, (_, index) => ['get', `g${index}`])
  const total = ['max', 1, ['+', ...counts, 0]]
  const steps = counts.map(count => ['case', ['>', count, 0],
    ['max', 1, ['round', ['/', ['*', PIE_STEPS, count], total]]], 0])
  return ['concat', prefix, ...steps.flatMap((step, index) => index ? [',', step] : [step])]
}

export function buildRangePointCirclePaint({ radii, colorMap, colorAttribute,
  speciesColorMap, collapsedSpecies, opacity, strokeWidth, strokeOpacity }) {
  return {
    'circle-radius': ['interpolate', ['linear'], ['zoom'], ...radii.flat()],
    'circle-color': buildPointColorExpression({
      colorMap, colorAttribute, speciesColorMap, collapsedSpecies,
    }),
    'circle-opacity': opacity,
    'circle-stroke-width': strokeWidth,
    'circle-stroke-color': '#ffffff',
    'circle-stroke-opacity': strokeOpacity,
  }
}

/** GeoJSON for site markers; large sites sort first so small ones stay visible on top. */
export function siteFeatureCollection(sites, iconFor = null, groupCountsFor = null) {
  return {
    type: 'FeatureCollection',
    features: sites.map(site => ({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: site.coordinates },
      properties: {
        site_key: site.key,
        individuals: site.individuals,
        record_count: site.recordCount,
        species_count: site.speciesCount,
        size_factor: site.sizeFactor,
        sort_key: -site.individuals,
        fill: site.fill || OTHER_COLOR,
        collection_location: site.locality,
        country: site.country,
        ...(iconFor ? { marker_icon: iconFor(site) } : {}),
        ...(groupCountsFor ? groupCountsFor(site) : {}),
      },
    })),
  }
}

function drawClusterOutline(radius) {
  const pixelRatio = 2
  const size = (radius + 3) * 2 * pixelRatio
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const context = canvas.getContext('2d')
  context.beginPath()
  context.arc(size / 2, size / 2, (radius - 1) * pixelRatio, 0, Math.PI * 2)
  context.strokeStyle = '#ffffff'
  context.globalAlpha = 0.9
  context.lineWidth = 2 * pixelRatio
  context.stroke()
  return context.getImageData(0, 0, size, size)
}

export { HEATMAP_RAMPS, resolveHeatmapRamp, resolveHexRamp }

/** Ranges, hex density: fill by records per hexagon on a log scale (utils/rangePolygons.js `density`). */
export const HEX_RAMP = ['#FFE57F', '#FFCA28', '#FFA726', '#FF7043', '#F44336', '#C62828']

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function formatHexTooltipHtml(props, { hexSizeKm = 50, isClick = false } = {}) {
  const individuals = Number(props.individuals ?? props.count ?? 0)
  const speciesCount = Number(props.speciesCount ?? 0)
  const recordCount = Number(props.recordCount ?? props.count ?? 0)
  const metric = props.metric || 'records'

  let headline
  let secondary
  if (metric === 'species') {
    headline = `${speciesCount.toLocaleString()} ${speciesCount === 1 ? 'species' : 'species'}`
    secondary = `${individuals.toLocaleString()} ${individuals === 1 ? 'individual' : 'individuals'} · ${recordCount.toLocaleString()} ${recordCount === 1 ? 'record' : 'records'}`
  } else if (metric === 'individuals') {
    headline = `${individuals.toLocaleString()} ${individuals === 1 ? 'individual' : 'individuals'}`
    secondary = `${speciesCount.toLocaleString()} species · ${recordCount.toLocaleString()} ${recordCount === 1 ? 'record' : 'records'}`
  } else {
    headline = `${recordCount.toLocaleString()} ${recordCount === 1 ? 'record' : 'records'}`
    secondary = `${individuals.toLocaleString()} ${individuals === 1 ? 'individual' : 'individuals'} · ${speciesCount.toLocaleString()} species`
  }

  const parts = [
    `<div style="padding:8px 10px;font-size:0.82rem;line-height:1.4;">`,
    `<strong style="display:block;font-size:0.88rem;">${headline}</strong>`,
    `<div style="opacity:0.8;margin-top:2px;">${secondary}</div>`,
  ]
  if (props.topSpecies) {
    const countSuffix = isClick && props.topSpeciesCount ? ` (${Number(props.topSpeciesCount).toLocaleString()})` : ''
    parts.push(
      `<div style="margin-top:4px;opacity:0.9;">Top: <em>${escapeHtml(props.topSpecies)}</em>${countSuffix}</div>`
    )
  }
  if (isClick && hexSizeKm) {
    parts.push(`<div style="margin-top:4px;font-size:0.74rem;opacity:0.65;">${hexSizeKm} km hex cell</div>`)
  }
  parts.push(`</div>`)
  return parts.join('')
}

function computeSiteSpreadKm(site) {
  if (!site || site.allIdentical || !Array.isArray(site.records) || site.records.length < 2) return 0
  const [meanLng, meanLat] = site.coordinates
  let maxDist = 0
  for (const rec of site.records) {
    const [lng, lat] = rec.geometry.coordinates
    const d = haversineDistance(meanLat, meanLng, lat, lng)
    if (d > maxDist) maxDist = d
  }
  return maxDist
}

/** Marker halo on light basemaps: grey and pale markers keep >= 3:1 against Positron-like tiles. */
const LIGHT_BASEMAP_HALO = 'rgba(17, 24, 39, 0.8)'

export function useDataLayer(map, options = {}) {
  const store = useDataStore()
  const legendStore = useLegendStore()
  // `figurePt()`: preview pixels per printed point while the figure preview is open, otherwise null.
  const { onShowPopup, onDataChanged, isDarkBasemap = () => true, figurePt = () => null } = options
  // Most records in one hexagon of the Ranges hex layer (0 when it is not drawn), for the map's colour key.
  const hexMaxCount = ref(0)
  let dataGeneration = 0
  let clusterClickGeneration = 0

  // Delegated listeners belong to the map and survive style replacement.
  const modeSubscriptions = []
  const bindModeLayer = (id, click) => {
    modeSubscriptions.push(
      map.value.on('click', id, click),
      map.value.on('mouseenter', id, () => { map.value.getCanvas().style.cursor = 'pointer' }),
      map.value.on('mouseleave', id, () => { map.value.getCanvas().style.cursor = '' })
    )
  }
  let pointsHandlersRegistered = false
  let pointClickHandler = null
  let lastHoveredPoint = null
  // Cluster and site ids can coincide, so hover keys include the feature kind.
  const hoverKey = feature => `${feature.properties.cluster ? 'c' : 's'}:${feature.id}`
  /** The raised marker stays hovered while the cursor is still over it. */
  const hoveredOrTop = features => features?.find(feature => hoverKey(feature) === lastHoveredPoint) || features?.[0] || null
  let rangePopup = null
  let hexHoverPopup = null
  let lastSourceSignature = null
  const registeredMarkerImages = new Set()
  // Merged-marker pies are drawn when MapLibre first asks for them.
  let mergeContext = null
  const mergedImages = new Set()
  let imageMissingRegistered = false
  const drawMissingMergedPie = event => {
    const id = event.id
    if (!mergeContext || !id?.startsWith(mergeContext.prefix) || map.value?.hasImage(id)) return
    const steps = id.slice(mergeContext.prefix.length).split(',').map(Number)
    const folded = resolveMergedPieSegments(steps, mergeContext.colors, { alreadyQuantized: true })
    map.value.addImage(id, drawSitePie(folded, mergeContext.pieStyle), { pixelRatio: 2 })
    mergedImages.add(id)
  }
  // Site key → summary with its records; replaced on every data or style change.
  let sitesByKey = new Map()

  const siteRegistry = {
    get: key => sitesByKey.get(key),
    list: () => [...sitesByKey.values()],
    /** Expand rendered site features (e.g. cluster leaves) back to their records. */
    records: features => features.flatMap(feature => sitesByKey.get(feature.properties?.site_key)?.records || []),
    /** Site features of a merged figure marker, in the form of cluster leaves; null for a MapLibre cluster. */
    figureLeaves: id => store.figurePies?.pies.find(pie => pie.id === id)?.siteKeys
      .map(key => ({ type: 'Feature', geometry: { type: 'Point', coordinates: sitesByKey.get(key).coordinates },
        properties: { site_key: key } })) || null,
  }

  let figureViewKey = null
  let staleFigureImages = []
  /** Markers of the exported figure at this camera and paper size, shared by every output through the store. */
  const buildFigureMarkers = pt => {
    const container = map.value.getContainer()
    const center = map.value.getCenter()
    const style = store.markerStyle
    const basePt = figureBaseRadius(style, map.value.getZoom(), pt)
    const radiusOf = records => figureRadiusPt(records, basePt, store.sizeByIndividuals)
    const groups = store.colorPlan.groups
    const outline = figureColors(isDarkBasemap()).outline
    const shapesEnabled = legendStore.shapeSettings.enabled
    const speciesBordersEnabled = legendStore.speciesStyling.borderColor && store.colorBy === 'subspecies'
    const styled = shapesEnabled || speciesBordersEnabled
    const borderColors = speciesBordersEnabled
      ? generateSpeciesBorderColors(Object.keys(store.speciesSubspeciesMap).sort(), legendStore.speciesBorderColors)
      : legendStore.speciesBorderColors
    const pies = buildFigurePies([...sitesByKey.values()], {
      project: position => { const { x, y } = map.value.project(position); return { x: x / pt, y: y / pt } },
      unproject: ([x, y]) => map.value.unproject([x * pt, y * pt]),
      radiusPt: radiusOf,
      centerLng: center.lng,
    }).map(pie => {
      const slices = figureSlices(pie.counts, groups)
      // A species keeps its own shape and border while its marker holds nothing else.
      const { stroke, shape } = styled ? resolveSiteMarkerStyle({ records: pie.siteKeys.flatMap(key => sitesByKey.get(key).records) }, {
        shapesEnabled, speciesBordersEnabled, speciesBorderColors: borderColors,
        getGroupShape: species => legendStore.getGroupShape(species), defaultBorderColor: outline,
      }) : { stroke: outline, shape: 'circle' }
      return { ...pie, slices, stroke, shape: slices.length > 1 ? 'circle' : shape }
    })
    store.figurePies = { pies, pt, radiusOf, outline, strokePt: FIGURE_STROKE_PT,
      width: container.clientWidth / pt, height: container.clientHeight / pt }
    figureViewKey = [center.lng, center.lat, map.value.getZoom(), map.value.getBearing(), pt, style.pointSize,
      container.clientWidth, container.clientHeight].join()
    const images = new Set()
    const features = pies.map(pie => {
      const name = `figure-pie:${pie.shape}:${(pie.rPt * pt).toFixed(2)}:${pie.stroke}:${pie.slices.map(({ color, count }) => `${color}*${count}`).join()}`
      if (!map.value.hasImage(name)) {
        map.value.addImage(name, drawFigurePie(pie.slices, { rPx: pie.rPt * pt, stroke: pie.stroke, shape: pie.shape, strokePx: FIGURE_STROKE_PT * pt }), { pixelRatio: 4 })
      }
      images.add(name)
      const single = pie.siteKeys.length === 1 ? sitesByKey.get(pie.siteKeys[0]) : null
      const individuals = pie.siteKeys.reduce((sum, key) => sum + sitesByKey.get(key).individuals, 0)
      return { type: 'Feature', geometry: { type: 'Point', coordinates: [pie.lng, pie.lat] }, properties: {
        individuals, record_count: pie.records, marker_icon: name, marker_radius: pie.rPt * pt,
        // Merged markers answer clicks and labels as the clusters of the live map do.
        ...(single ? { site_key: single.key } : { cluster: true, cluster_id: pie.id, point_count: pie.siteKeys.length }),
      } }
    })
    return { data: { type: 'FeatureCollection', features }, images }
  }

  /** Lay the figure's markers out again after the camera or the paper changed; nothing to do otherwise. */
  const refreshFigurePies = () => {
    const pt = figurePt()
    const source = map.value?.getSource('points-source')
    if (!pt || !store.figurePies || !source || !map.value.getLayer('points-layer')) return
    const container = map.value.getContainer()
    const center = map.value.getCenter()
    const key = [center.lng, center.lat, map.value.getZoom(), map.value.getBearing(), pt, store.markerStyle.pointSize,
      container.clientWidth, container.clientHeight].join()
    if (key === figureViewKey) return
    const { data, images } = buildFigureMarkers(pt)
    source.setData(data)
    // Images of the markers on screen stay until the next layout has replaced them.
    for (const image of staleFigureImages) if (!images.has(image) && map.value.hasImage(image)) map.value.removeImage(image)
    staleFigureImages = [...registeredMarkerImages].filter(image => !images.has(image))
    images.forEach(image => registeredMarkerImages.add(image))
    staleFigureImages.forEach(image => registeredMarkerImages.delete(image))
  }

  const addShapeImage = ({ shape, fill, stroke, width, fillOpacity, strokeOpacity }) => {
    const name = getColoredShapeImageName(shape, fill, stroke, width, fillOpacity, strokeOpacity)
    if (!map.value.hasImage(name)) {
      map.value.addImage(name,
        generateColoredShapeImage(shape, fill, stroke, width, 64, fillOpacity, strokeOpacity),
        { pixelRatio: 2 })
    }
    return name
  }

  const addPieImage = (segments, pieStyle) => {
    const name = `site-pie:${pieSignature(segments)}:${pieStyle.stroke}:${pieStyle.strokeWidth}:${pieStyle.fillOpacity}:${pieStyle.strokeOpacity}`
    if (!map.value.hasImage(name)) {
      map.value.addImage(name, drawSitePie(quantizePieSegments(segments), pieStyle), { pixelRatio: 2 })
    }
    return name
  }

  // Store current cluster extent parameters for recreation after style change
  const currentExtentParams = ref(null)
  let lastParamsUpdateTime = 0

  // Store cluster features for the selected cluster
  const currentClusterFeatures = ref(null)

  const updateClusterPointsLayer = (features) => {
    if (!map.value || !map.value.isStyleLoaded()) return

    removeLayerAndSource(map.value, 'cluster-points-layer', 'cluster-points-source')

    if (!store.clusterSettings.showClusterPoints || !features || features.length === 0) {
      currentClusterFeatures.value = null
      return
    }

    currentClusterFeatures.value = features

    const geojson = {
      type: 'FeatureCollection',
      features: features.map(f => ({
        type: 'Feature',
        geometry: f.geometry,
        properties: f.properties || {}
      }))
    }

    map.value.addSource('cluster-points-source', {
      type: 'geojson',
      data: geojson
    })

    const accentColor = getThemeAccentColor()
    const hasClustersLayer = map.value.getLayer('clusters')

    map.value.addLayer({
      id: 'cluster-points-layer',
      type: 'circle',
      source: 'cluster-points-source',
      paint: {
        'circle-radius': [
          'interpolate', ['linear'], ['zoom'],
          3, 3, 6, 4, 10, 6, 14, 8
        ],
        'circle-color': accentColor,
        'circle-opacity': 0.8,
        'circle-stroke-width': 1.5,
        'circle-stroke-color': '#ffffff',
        'circle-stroke-opacity': 0.9
      }
    }, hasClustersLayer ? 'clusters' : undefined)
  }

  const clearClusterPointsLayer = () => {
    currentClusterFeatures.value = null
    if (!map.value) return
    removeLayerAndSource(map.value, 'cluster-points-layer', 'cluster-points-source')
  }

  const recreateClusterPointsLayer = () => {
    if (currentClusterFeatures.value && store.clusterSettings.showClusterPoints) {
      updateClusterPointsLayer(currentClusterFeatures.value)
    }
  }

  const updateClusterExtentCircle = (centerLat, centerLng, radiusKm, clusterFeatures = null) => {
    if (!map.value || !map.value.isStyleLoaded()) return

    currentExtentParams.value = { centerLat, centerLng, radiusKm }
    lastParamsUpdateTime = Date.now()

    if (clusterFeatures) {
      updateClusterPointsLayer(clusterFeatures)
    }

    removeLayerAndSource(map.value, 'cluster-extent-dynamic')
    removeLayerAndSource(map.value, 'cluster-extent-dynamic-outline', 'cluster-extent-dynamic-source')

    if (radiusKm < 0.1) return

    const circleCoords = generateCirclePolygon(centerLng, centerLat, radiusKm)
    const circleGeoJSON = {
      type: 'FeatureCollection',
      features: [{
        type: 'Feature',
        properties: {},
        geometry: {
          type: 'Polygon',
          coordinates: [circleCoords]
        }
      }]
    }

    map.value.addSource('cluster-extent-dynamic-source', {
      type: 'geojson',
      data: circleGeoJSON
    })

    const accentColor = getThemeAccentColor()
    const fillColor = colorToRgba(accentColor, 0.1)
    const lineColor = colorToRgba(accentColor, 0.5)
    const hasClustersLayer = map.value.getLayer('clusters')

    try {
      map.value.addLayer({
        id: 'cluster-extent-dynamic',
        type: 'fill',
        source: 'cluster-extent-dynamic-source',
        paint: { 'fill-color': fillColor, 'fill-opacity': 1 }
      }, hasClustersLayer ? 'clusters' : undefined)

      map.value.addLayer({
        id: 'cluster-extent-dynamic-outline',
        type: 'line',
        source: 'cluster-extent-dynamic-source',
        paint: { 'line-color': lineColor, 'line-width': 2 }
      }, hasClustersLayer ? 'clusters' : undefined)
    } catch (err) {
      log.map.error('[ClusterExtent] Error adding layers:', err)
    }
  }

  let isStyleChanging = false

  const updateClusterExtentColors = () => {
    if (!map.value || !map.value.isStyleLoaded()) return false
    if (!map.value.getLayer('cluster-extent-dynamic')) return false

    const accentColor = getThemeAccentColor()
    const fillColor = colorToRgba(accentColor, 0.1)
    const lineColor = colorToRgba(accentColor, 0.5)

    try {
      map.value.setPaintProperty('cluster-extent-dynamic', 'fill-color', fillColor)
      map.value.setPaintProperty('cluster-extent-dynamic-outline', 'line-color', lineColor)
      return true
    } catch (err) {
      log.map.error('[ClusterExtent] Error updating colors:', err)
      return false
    }
  }

  const recreateClusterExtentCircle = () => {
    if (!currentExtentParams.value) return

    if (map.value?.getLayer('cluster-extent-dynamic')) {
      if (updateClusterExtentColors()) {
        recreateClusterPointsLayer()
        return
      }
    }

    const { centerLat, centerLng, radiusKm } = currentExtentParams.value
    updateClusterExtentCircle(centerLat, centerLng, radiusKm)
    recreateClusterPointsLayer()
  }

  const setStyleChanging = (value) => {
    isStyleChanging = value
  }

  const clearClusterExtentCircle = () => {
    const timeSinceUpdate = Date.now() - lastParamsUpdateTime

    if (isStyleChanging) return
    if (timeSinceUpdate < 200) return

    currentExtentParams.value = null
    clearClusterPointsLayer()

    if (!map.value) return
    removeLayerAndSource(map.value, 'cluster-extent-dynamic')
    removeLayerAndSource(map.value, 'cluster-extent-dynamic-outline', 'cluster-extent-dynamic-source')
  }

  const addDataLayer = (layerOptions = {}) => {
    const { skipZoom = false } = layerOptions

    if (!map.value) return

    const geojson = store.displayGeoJSON
    if (!geojson) return
    log.perf.start('addDataLayer')

    // Filter out hidden legend items from map data
    let mapData = geojson
    if (legendStore.hiddenItems.length > 0) {
      const colorAttrKey = store.colorByAttribute
      const hiddenSet = new Set(legendStore.hiddenItems)
      const visibleFeatures = geojson.features.filter(
        f => !hiddenSet.has(f.properties[colorAttrKey])
      )
      mapData = { type: 'FeatureCollection', features: visibleFeatures }
    }

    const isHeatmap = store.visualizationMode === 'heatmap'
    const isRanges = store.visualizationMode === 'ranges'
    const collapsedSpecies = store.colorBy === 'subspecies' ? legendStore.collapsedSpecies || [] : []
    const shouldCluster = store.visualizationMode === 'clusters'
    const settings = store.clusterSettings
    const clusterRadiusPixels = settings.radiusPixels
    const style = store.markerStyle
    const colorMap = store.activeColorMap
    const colorAttr = store.colorByAttribute
    const plan = store.colorPlan
    const shapesEnabled = legendStore.shapeSettings.enabled
    const speciesBordersEnabled = legendStore.speciesStyling.borderColor && store.colorBy === 'subspecies'
    const speciesBorderColors = speciesBordersEnabled
      ? generateSpeciesBorderColors(Object.keys(store.speciesSubspeciesMap).sort(), legendStore.speciesBorderColors)
      : legendStore.speciesBorderColors
    const activeMarkerImages = new Set()
    let sourceData = mapData

    // Points and clusters draw one marker per site; heatmap and ranges keep records.
    const siteMode = !isHeatmap && !isRanges
    const mergeSites = siteMode && !shouldCluster
    // A figure has its own merged markers, laid out on the page instead of by MapLibre's clustering.
    const pagePt = mergeSites ? figurePt() : null
    if (!pagePt) store.figurePies = null
    // Merged markers sum record counts per colour group: g0…gN-1 coloured, gN "Other".
    const groupCount = plan.colored.length + 1
    const groupIndex = new Map(plan.colored.map((group, index) => [group.key, index]))
    const groupCountsFor = site => {
      const counts = Object.fromEntries(Array.from({ length: groupCount }, (_, index) => [`g${index}`, 0]))
      for (const segment of site.segments) counts[`g${groupIndex.get(segment.key) ?? groupCount - 1}`] += segment.count
      return counts
    }
    sitesByKey = new Map()
    const gridKm = store.siteGridKm
    const isHeatmapHex = isHeatmap && store.heatmapSettings.style === 'hex'
    if (isHeatmap) {
      if (isHeatmapHex) {
        sourceData = { type: 'FeatureCollection', features: [] }
      } else {
        sourceData = withHeatmapWeights(mapData, {
          gridKm,
          metric: store.heatmapSettings.metric,
          sitesOut: sitesByKey,
        })
      }
    } else if (isRanges) {
      sourceData = { type: 'FeatureCollection', features: mapData.features.map(feature => (
        { ...feature, properties: toPlainRangesProps(feature.properties) })) }
    } else if (siteMode) {
      const { sites } = summarizeSites(groupRecordsBySite(mapData.features, { gridKm }), {
        plan,
        sizeByIndividuals: store.sizeByIndividuals,
      })
      sitesByKey = new Map(sites.map(site => [site.key, site]))
      if (pagePt) {
        const figure = buildFigureMarkers(pagePt)
        figure.images.forEach(image => activeMarkerImages.add(image))
        sourceData = figure.data
      }
      const iconFor = site => {
        const { stroke, shape } = resolveSiteMarkerStyle(site, {
          shapesEnabled,
          speciesBordersEnabled,
          speciesBorderColors,
          getGroupShape: sp => legendStore.getGroupShape(sp),
          defaultBorderColor: style.borderColor,
        })
        const segments = foldMinorSegments(site.segments)
        const name = shape !== 'circle' && segments.length === 1
          ? addShapeImage({ shape, fill: segments[0].color, stroke, width: iconBorderWidth(style),
              fillOpacity: style.fillOpacity, strokeOpacity: style.borderOpacity })
          : addPieImage(segments.length ? segments : [{ color: OTHER_COLOR, fraction: 1 }], {
              stroke, strokeWidth: iconBorderWidth(style), fillOpacity: style.fillOpacity, strokeOpacity: style.borderOpacity,
            })
        activeMarkerImages.add(name)
        return name
      }
      if (!pagePt) sourceData = siteFeatureCollection(sites, iconFor, mergeSites ? groupCountsFor : null)
    }

    dataGeneration++
    siteRegistry.merged = mergeSites
    const mapMerges = mergeSites && !pagePt
    mergeContext = mapMerges ? {
      prefix: `merged-pie:${dataGeneration}:`,
      colors: [...plan.colored.map(group => group.color), OTHER_COLOR],
      pieStyle: { stroke: style.borderColor, strokeWidth: iconBorderWidth(style), fillOpacity: style.fillOpacity,
        strokeOpacity: style.borderOpacity, merged: true },
    } : null
    if (!imageMissingRegistered) {
      map.value.on('styleimagemissing', drawMissingMergedPie)
      imageMissingRegistered = true
    }
    onDataChanged?.(mapData, siteRegistry)
    hexMaxCount.value = 0

    if (shouldCluster) {
      for (const radius of CLUSTER_RADII) {
        const image = clusterOutlineName(radius)
        if (!map.value.hasImage(image)) map.value.addImage(image, drawClusterOutline(radius), { pixelRatio: 2 })
        activeMarkerImages.add(image)
      }
    }

    // Check if we can update the existing source instead of full rebuild
    const existingSource = map.value.getSource('points-source')
    const nextPointLayerType = siteMode ? 'symbol' : null
    // A circle-to-symbol change cannot reuse tile buckets under the same layer ID.
    const pointLayerTypeChanged = (map.value.getLayer('points-layer')?.type || null) !== nextPointLayerType
    const clusterProperties = shouldCluster || mapMerges
      ? { individuals: ['+', ['get', 'individuals']],
          ...(mapMerges ? Object.fromEntries(Array.from({ length: groupCount }, (_, index) =>
            [`g${index}`, ['+', ['get', `g${index}`]]])) : {}) }
      : null
    const sourceOptions = {
      cluster: shouldCluster || mapMerges,
      clusterMaxZoom: shouldCluster ? 14 : MERGE_MAX_ZOOM,
      clusterRadius: shouldCluster ? clusterRadiusPixels : mergeRadius(style),
      clusterMinPoints: 2,
      // Cluster markers report individuals, not the number of sites.
      ...(clusterProperties ? { clusterProperties } : {}),
    }
    const sourceSignature = JSON.stringify([sourceOptions.cluster, sourceOptions.clusterMaxZoom,
      sourceOptions.clusterRadius, Object.keys(clusterProperties || {})])
    // New data while tiles of the old data still load (the startup layer followed at once by a pack) can leave MapLibre 5.16
    // with new markers over the old feature list, and hovering or clicking them then fails. A new source cannot mix the two.
    const stillLoading = Boolean(existingSource) && map.value.isSourceLoaded?.('points-source') === false
    const needsSourceRebuild = !existingSource ||
      sourceSignature !== lastSourceSignature ||
      pointLayerTypeChanged || stillLoading

    for (const subscription of modeSubscriptions.splice(0)) subscription?.unsubscribe?.()
    if (hexHoverPopup) { hexHoverPopup.remove(); hexHoverPopup = null }
    if (rangePopup && (!layerOptions.fromStyleSwitch || (!isRanges && !isHeatmapHex))) { rangePopup.remove(); rangePopup = null }

    const DATA_LAYER_IDS = [
      'clusters', 'cluster-count', 'cluster-extent-dynamic',
      'cluster-extent-dynamic-outline', 'cluster-points-layer',
      'points-halo', 'points-layer', 'points-hover', 'points-highlight',
      'heatmap-layer', 'heatmap-sites-layer',
      'heatmap-hex-fill', 'heatmap-hex-outline', 'heatmap-hex-hover',
      'range-fill', 'range-outline', 'range-points'
    ]

    if (needsSourceRebuild) {
      // Full rebuild: remove everything and recreate
      DATA_LAYER_IDS.forEach(id => removeLayerAndSource(map.value, id))
      ;['points-source', 'cluster-extent-dynamic-source', 'cluster-points-source',
        'heatmap-hex-source', 'range-source'
      ].forEach(id => removeLayerAndSource(map.value, null, id))

      log.perf.start('addSource (full rebuild)')
      map.value.addSource('points-source', {
        type: 'geojson',
        data: sourceData,
        ...sourceOptions,
        generateId: true
      })
      log.perf.end('addSource (full rebuild)')
      lastSourceSignature = sourceSignature
    } else {
      // Site colours, sizes and icons are baked into the source, so every
      // rebuild sends it; there is one feature per site, not per record.
      log.perf.start('setData (fast update)')
      existingSource.setData(sourceData)
      log.perf.end('setData (fast update)')

      // Still need to rebuild layers for styling changes
      DATA_LAYER_IDS.forEach(id => {
        if (map.value.getLayer(id)) map.value.removeLayer(id)
      })
      removeLayerAndSource(map.value, null, 'heatmap-hex-source')
      removeLayerAndSource(map.value, null, 'range-source')
    }

    for (const image of [...registeredMarkerImages, ...staleFigureImages.splice(0)]) {
      if (!activeMarkerImages.has(image) && map.value.hasImage(image)) map.value.removeImage(image)
    }
    registeredMarkerImages.clear()
    for (const image of mergedImages) {
      if (image.startsWith(mergeContext?.prefix ?? '\0')) continue
      if (map.value.hasImage(image)) map.value.removeImage(image)
      mergedImages.delete(image)
    }
    activeMarkerImages.forEach(image => registeredMarkerImages.add(image))

    // Heatmap visualization mode (Smooth KDE or Interactive Hex Grid)
    if (isHeatmap) {
      const heatSettings = store.heatmapSettings
      const dark = isDarkBasemap()

      if (isHeatmapHex) {
        const hexGeoJSON = buildHexGrid(mapData, {
          hexSizeKm: heatSettings.hexSize,
          metric: heatSettings.metric,
        })
        hexMaxCount.value = hexGeoJSON.features.length ? (hexGeoJSON._maxValue || 0) : 0

        if (hexGeoJSON.features.length > 0) {
          const hexRamp = resolveHexRamp(heatSettings.palette, dark)
          map.value.addSource('heatmap-hex-source', {
            type: 'geojson',
            data: hexGeoJSON,
          })

          map.value.addLayer({
            id: 'heatmap-hex-fill',
            type: 'fill',
            source: 'heatmap-hex-source',
            paint: {
              'fill-color': ['interpolate', ['linear'], ['get', 'density'], ...HEX_STOPS.flatMap((stop, i) => [stop, hexRamp[i]])],
              'fill-opacity': heatSettings.opacity,
            },
          })

          map.value.addLayer({
            id: 'heatmap-hex-outline',
            type: 'line',
            source: 'heatmap-hex-source',
            paint: {
              'line-color': dark ? '#ffffff' : '#0f172a',
              'line-width': 0.6,
              'line-opacity': dark ? 0.22 : 0.18,
            },
          })

          map.value.addLayer({
            id: 'heatmap-hex-hover',
            type: 'line',
            source: 'heatmap-hex-source',
            filter: ['==', ['get', 'hex_id'], ''],
            paint: {
              'line-color': dark ? '#ffffff' : '#0f172a',
              'line-width': 2,
              'line-opacity': 0.9,
            },
          })

          let hoveredHexId = ''
          modeSubscriptions.push(
            map.value.on('mousemove', 'heatmap-hex-fill', (e) => {
              const feat = e.features?.[0]
              if (!feat) return
              map.value.getCanvas().style.cursor = 'pointer'
              const props = feat.properties || {}
              const hexId = props.hex_id || ''
              if (hexId !== hoveredHexId) {
                hoveredHexId = hexId
                if (map.value.getLayer('heatmap-hex-hover')) {
                  map.value.setFilter('heatmap-hex-hover', ['==', ['get', 'hex_id'], hexId])
                }
              }
              if (rangePopup) return
              const html = formatHexTooltipHtml(props, { hexSizeKm: heatSettings.hexSize, isClick: false })
              if (!hexHoverPopup) {
                hexHoverPopup = new maplibregl.Popup({
                  closeButton: false,
                  closeOnClick: false,
                  offset: 12,
                  maxWidth: '240px',
                  className: 'custom-popup hex-hover-popup',
                })
                hexHoverPopup.setLngLat(e.lngLat).setHTML(html).addTo(map.value)
              } else {
                hexHoverPopup.setLngLat(e.lngLat).setHTML(html)
              }
            }),
            map.value.on('mouseleave', 'heatmap-hex-fill', () => {
              map.value.getCanvas().style.cursor = ''
              hoveredHexId = ''
              if (map.value.getLayer('heatmap-hex-hover')) {
                map.value.setFilter('heatmap-hex-hover', ['==', ['get', 'hex_id'], ''])
              }
              if (hexHoverPopup) {
                hexHoverPopup.remove()
                hexHoverPopup = null
              }
            }),
            map.value.on('click', 'heatmap-hex-fill', (e) => {
              const feat = e.features?.[0]
              if (!feat) return
              const props = feat.properties || {}
              if (hexHoverPopup) {
                hexHoverPopup.remove()
                hexHoverPopup = null
              }
              if (rangePopup) rangePopup.remove()
              rangePopup = new maplibregl.Popup({ maxWidth: '260px', className: 'custom-popup range-popup' })
                .setLngLat(e.lngLat)
                .setHTML(formatHexTooltipHtml(props, { hexSizeKm: heatSettings.hexSize, isClick: true }))
                .addTo(map.value)
              rangePopup.on('close', () => { rangePopup = null })
            })
          )
        }
      } else {
        hexMaxCount.value = 0
        const ramp = resolveHeatmapRamp(heatSettings.palette, dark)
        const showSitesOnZoom = heatSettings.showSitesOnZoom !== false

        map.value.addLayer({
          id: 'heatmap-layer',
          type: 'heatmap',
          source: 'points-source',
          paint: {
            'heatmap-weight': ['get', 'heat_weight'],
            'heatmap-intensity': buildHeatmapIntensityExpression(heatSettings.intensity),
            'heatmap-radius': buildHeatmapRadiusExpression(heatSettings.radius),
            'heatmap-color': [
              'interpolate', ['linear'], ['heatmap-density'],
              ...HEATMAP_STOPS.flatMap((stop, i) => [stop, ramp[i]])
            ],
            'heatmap-opacity': buildHeatmapOpacityExpression(heatSettings.opacity, showSitesOnZoom),
          }
        })

        if (showSitesOnZoom) {
          map.value.addLayer({
            id: 'heatmap-sites-layer',
            type: 'circle',
            source: 'points-source',
            minzoom: 11.5,
            paint: {
              'circle-radius': ['interpolate', ['linear'], ['zoom'], 11.5, 3, 14, 6, 16, 8],
              'circle-color': ramp[ramp.length - 1],
              'circle-opacity': ['interpolate', ['linear'], ['zoom'], 11.5, 0, 14, 0.88],
              'circle-stroke-width': 1.5,
              'circle-stroke-color': dark ? '#0f172a' : '#ffffff',
              'circle-stroke-opacity': ['interpolate', ['linear'], ['zoom'], 11.5, 0, 14, 0.9],
            },
          })

          bindModeLayer('heatmap-sites-layer', (e) => {
            if (map.value.getZoom() < 12) return
            const feat = e.features?.[0]
            if (!feat || !onShowPopup) return
            const site = sitesByKey.get(feat.properties?.site_key)
            if (!site) return
            const [lng, lat] = site.coordinates
            onShowPopup({
              type: 'point',
              coordinates: { lat, lng },
              lngLat: site.coordinates,
              points: site.records.map(record => record.properties),
              spreadKm: computeSiteSpreadKm(site),
            })
          })
        }
      }

      if (!skipZoom) {
        fitBoundsToData(geojson)
      }
      log.perf.end('addDataLayer', `${mapData.features.length} features, heatmap=${heatSettings.style}`)
      return
    }

    const addRangePointCircles = (radii, opacity, strokeWidth, strokeOpacity) => map.value.addLayer({
      id: 'range-points',
      type: 'circle',
      source: 'points-source',
      paint: buildRangePointCirclePaint({ radii, opacity, strokeWidth, strokeOpacity,
        colorMap, colorAttribute: colorAttr, speciesColorMap: store.speciesColorMap, collapsedSpecies }),
    })

    // Range polygon visualization mode
    if (isRanges) {
      const rangeSettings = store.rangeSettings
      const isHexBin = rangeSettings.method === 'hexbin'

      if (isHexBin) {
        const hexGeoJSON = generateHexBins(geojson, rangeSettings)
        hexMaxCount.value = hexGeoJSON.features.length ? hexGeoJSON._maxCount || 0 : 0

        if (hexGeoJSON.features.length > 0) {
          map.value.addSource('range-source', {
            type: 'geojson',
            data: hexGeoJSON
          })

          map.value.addLayer({
            id: 'range-fill',
            type: 'fill',
            source: 'range-source',
            paint: {
              'fill-color': ['interpolate', ['linear'], ['get', 'density'], ...HEX_STOPS.flatMap((stop, i) => [stop, HEX_RAMP[i]])],
              'fill-opacity': rangeSettings.opacity
            }
          })

          map.value.addLayer({
            id: 'range-outline',
            type: 'line',
            source: 'range-source',
            paint: {
              'line-color': '#000000',
              'line-width': 0.5,
              'line-opacity': 0.15
            }
          })
        }

        if (rangeSettings.showPoints) {
          addRangePointCircles([[3, 1], [6, 2], [10, 3], [14, 5]], 0.4, 0, 0)
        }

        // Hex click popup
        bindModeLayer('range-fill', (e) => {
          if (!e.features?.length) return
          const props = e.features[0].properties

          if (rangePopup) rangePopup.remove()
          rangePopup = new maplibregl.Popup({ maxWidth: '260px', className: 'custom-popup range-popup' })
            .setLngLat(e.lngLat)
            .setHTML(formatHexTooltipHtml(props, { hexSizeKm: rangeSettings.hexSize || 50, isClick: true }))
            .addTo(map.value)
          rangePopup.on('close', () => { rangePopup = null })
        })

      } else {
        hexMaxCount.value = 0
        // Hull polygon method
        const groupBy = rangeSettings.groupBy

        // Build color map keyed by the groupBy attribute (not the legend's colorBy)
        const GROUP_ATTR = { species: 'scientific_name', subspecies: 'subspecies', genus: 'genus', mimicry: 'mimicry_ring' }
        const rangeAttr = GROUP_ATTR[groupBy] || 'scientific_name'
        const uniqueGroups = [...new Set(
          geojson.features.map(f => f.properties[rangeAttr]).filter(v => v && v !== 'Unknown' && v !== 'NA')
        )].sort()
        const rangeColorMap = {}
        uniqueGroups.forEach((name, i) => {
          rangeColorMap[name] = DYNAMIC_COLORS[i % DYNAMIC_COLORS.length]
        })

        const rangeGeoJSON = generateRangePolygons(geojson, rangeSettings, rangeColorMap)

        if (rangeGeoJSON.features.length > 0) {
          map.value.addSource('range-source', {
            type: 'geojson',
            data: rangeGeoJSON
          })

          const fillColorExpr = ['get', 'color']

          map.value.addLayer({
            id: 'range-fill',
            type: 'fill',
            source: 'range-source',
            paint: {
              'fill-color': fillColorExpr,
              'fill-opacity': rangeSettings.opacity
            }
          })

          map.value.addLayer({
            id: 'range-outline',
            type: 'line',
            source: 'range-source',
            paint: {
              'line-color': fillColorExpr,
              'line-width': [
                'interpolate', ['linear'], ['zoom'],
                3, 0.3, 8, 0.8, 14, 1.5
              ],
              'line-opacity': Math.min(0.6, rangeSettings.opacity * 0.7)
            }
          })
        }

        if (rangeSettings.showPoints) {
          addRangePointCircles([[3, 1.5], [6, 2.5], [10, 4], [14, 6]], 0.5, 0.5, 0.3)
        }

        // Hull polygon click handler
        if (rangeGeoJSON.features.length > 0) {
          bindModeLayer('range-fill', (e) => {
            if (!e.features?.length) return
            const props = e.features[0].properties

            if (rangePopup) rangePopup.remove()
            rangePopup = new maplibregl.Popup({ maxWidth: '280px', className: 'custom-popup range-popup' })
              .setLngLat(e.lngLat)
              .setHTML(
                `<div style="padding:8px;font-size:0.85rem;">` +
                `<strong style="font-style:italic;">${props.group_name}</strong><br/>` +
                `<span style="opacity:0.7;">${props.point_count.toLocaleString()} records</span><br/>` +
                `<span style="opacity:0.7;">${props.area_km2.toLocaleString()} km²</span>` +
                `</div>`
              )
              .addTo(map.value)
          })
        }
      }

      if (!skipZoom) {
        fitBoundsToData(geojson)
      }
      log.perf.end('addDataLayer', `${mapData.features.length} features, shapes=${legendStore.shapeSettings.enabled}`)
      return
    }

    hexMaxCount.value = 0

    if (shouldCluster) {
      // Keep the circle as the existing hit target and fill; its visible
      // outline is a symbol so locality text collides with the whole marker.
      map.value.addLayer({
        id: 'clusters',
        type: 'circle',
        source: 'points-source',
        filter: ['has', 'point_count'],
        paint: {
          'circle-radius': [
            'step', ['get', 'individuals'],
            12, 20, 16, 50, 20, 100, 25, 500, 32
          ],
          'circle-color': '#34404b',
          'circle-opacity': 0.9,
          // A light ring keeps the dark disc apart from dark tiles.
          'circle-stroke-width': isDarkBasemap() ? 1.5 : 0,
          'circle-stroke-color': 'rgba(255, 255, 255, 0.75)'
        }
      })

      map.value.addLayer({
        id: 'cluster-count',
        type: 'symbol',
        source: 'points-source',
        filter: ['has', 'point_count'],
        layout: {
          'icon-image': buildClusterOutlineExpression(),
          'icon-padding': 0,
          'icon-allow-overlap': true,
          'icon-ignore-placement': false,
          'text-field': ['to-string', ['get', 'individuals']],
          'text-font': ['Open Sans Bold', 'Arial Unicode MS Bold'],
          'text-size': 13,
          'text-allow-overlap': true
        },
        paint: { 'text-color': '#ffffff' }
      })
    }

    const unclustered = shouldCluster ? ['!', ['has', 'point_count']] : ['all']
    const sizeFactor = mapMerges
      ? ['case', ['has', 'point_count'], mergedSizeFactorExpression(store.sizeByIndividuals), SITE_SIZE]
      : SITE_SIZE
    const markerLayout = {
      'icon-image': mapMerges
        ? ['case', ['has', 'point_count'], mergedPieNameExpression(mergeContext.prefix, groupCount), ['get', 'marker_icon']]
        : ['get', 'marker_icon'],
      'icon-padding': 0,
      // Figure markers are drawn at their size.
      'icon-size': pagePt ? 1 : buildSiteIconSize(style, sizeFactor),
      'icon-allow-overlap': true,
      'icon-ignore-placement': style.fillOpacity === 0 && style.borderOpacity === 0,
    }
    // A figure marker has a single outline.
    if (!isDarkBasemap() && !pagePt) {
      map.value.addLayer({
        id: 'points-halo',
        type: 'circle',
        source: 'points-source',
        filter: unclustered,
        paint: {
          'circle-radius': siteRadiusExpression(style, style.borderWidth / 2 + 0.75 * (style.markerScale ?? 1), sizeFactor),
          'circle-color': 'transparent',
          'circle-stroke-width': 1.5 * (style.markerScale ?? 1),
          'circle-stroke-color': LIGHT_BASEMAP_HALO,
        },
      })
    }
    map.value.addLayer({
      id: 'points-layer',
      type: 'symbol',
      source: 'points-source',
      filter: unclustered,
      // Larger markers first, so smaller ones stay visible on top.
      layout: { ...markerLayout, 'symbol-sort-key': ['-', 0, ['get', 'individuals']] },
    })

    // The hovered marker is drawn again on top, with a ring just outside it.
    const noHover = ['==', ['id'], -1]
    map.value.addLayer({
      id: 'points-hover',
      type: 'symbol',
      source: 'points-source',
      filter: noHover,
      layout: markerLayout,
    })
    map.value.addLayer({
      id: 'points-highlight',
      type: 'circle',
      source: 'points-source',
      filter: noHover,
      paint: {
        'circle-radius': pagePt ? ['+', ['get', 'marker_radius'], 3] : siteRadiusExpression(style, style.borderWidth / 2 + 3, sizeFactor),
        'circle-color': 'transparent',
        'circle-stroke-width': 2,
        'circle-stroke-color': '#ffffff'
      }
    })
    lastHoveredPoint = null

    /** Popup listing the sites of a cluster or merged marker. */
    const showClusterPopup = async (cluster, { extent }) => {
      const coords = cluster.geometry.coordinates
      const clusterId = cluster.properties.cluster_id
      const pointCount = cluster.properties.point_count
      const clusterLng = coords[0]
      const clusterLat = coords[1]

      const source = map.value.getSource('points-source')
      const generation = dataGeneration
      const click = ++clusterClickGeneration
      let clusterFeatures
      try {
        clusterFeatures = siteRegistry.figureLeaves(clusterId) || await readClusterLeaves(source, clusterId, pointCount)
      } catch (error) {
        log.map.warn('Cluster membership is no longer available. Select the cluster again.', error)
        return
      }
      if (generation !== dataGeneration || click !== clusterClickGeneration ||
          map.value?.getSource('points-source') !== source || !clusterFeatures.length) return

      const clusterRecords = siteRegistry.records(clusterFeatures)
      const clusterPoints = clusterRecords.map(f => f.properties)

      if (clusterPoints.length > 0 && onShowPopup) {
        const clusterStats = computeClusterStats(clusterRecords, clusterLat, clusterLng, { gridKm: store.siteGridKm })
        if (extent) updateClusterExtentCircle(clusterLat, clusterLng, clusterStats?.radiusKm || 0, clusterFeatures)

        onShowPopup({
          type: 'cluster',
          coordinates: { lat: clusterLat, lng: clusterLng },
          lngLat: coords,
          points: clusterPoints,
          isCluster: true,
          clusterStats
        })
      }
    }

    // Cluster event handlers
    hexMaxCount.value = 0

    if (shouldCluster) {
      bindModeLayer('clusters', (e) => {
        const features = map.value.queryRenderedFeatures(e.point, { layers: ['clusters'] })
        if (features.length) showClusterPopup(features[0], { extent: true })
      })
    }

    // Site click; a merged marker lists its sites like a cluster.
    if (pointClickHandler) map.value.off('click', 'points-layer', pointClickHandler)
    pointClickHandler = (e) => {
      const feature = hoveredOrTop(e.features)
      if (!feature) return
      if (feature.properties.cluster) {
        showClusterPopup(feature, { extent: false })
        return
      }
      const site = sitesByKey.get(feature.properties.site_key)
      if (!site || !onShowPopup) return
      const [lng, lat] = site.coordinates
      onShowPopup({
        type: 'point',
        coordinates: { lat, lng },
        lngLat: site.coordinates,
        points: site.records.map(record => record.properties),
        spreadKm: site.spreadKm ?? 0,
      })
    }
    map.value.on('click', 'points-layer', pointClickHandler)

    // Points layer hover: the marker under the cursor is raised and ringed.
    if (!pointsHandlersRegistered) {
      pointsHandlersRegistered = true
      const setHover = feature => {
        const key = feature ? hoverKey(feature) : null
        if (key === lastHoveredPoint) return
        lastHoveredPoint = key
        const filter = feature
          ? ['all', feature.properties.cluster ? ['has', 'point_count'] : ['!', ['has', 'point_count']],
              ['==', ['id'], feature.id]]
          : ['==', ['id'], -1]
        for (const id of ['points-hover', 'points-highlight']) {
          if (map.value.getLayer(id)) map.value.setFilter(id, filter)
        }
      }

      map.value.on('mousemove', 'points-layer', (e) => {
        map.value.getCanvas().style.cursor = 'pointer'
        setHover(hoveredOrTop(e.features))
      })

      map.value.on('mouseleave', 'points-layer', () => {
        map.value.getCanvas().style.cursor = ''
        setHover(null)
      })
    }

    if (!skipZoom) {
      fitBoundsToData(geojson)
    }
    log.perf.end('addDataLayer', `${mapData.features.length} features, shapes=${legendStore.shapeSettings.enabled}`)
  }

  const fitBoundsToData = (geojson) => {
    if (!geojson || !geojson.features || geojson.features.length === 0) return

    if (geojson.features.length === 1) {
      const coords = geojson.features[0].geometry.coordinates
      map.value.flyTo({ center: coords, zoom: 8, duration: 1000 })
      return
    }

    const bounds = new maplibregl.LngLatBounds()
    geojson.features.forEach(f => bounds.extend(f.geometry.coordinates))

    map.value.fitBounds(bounds, {
      padding: { top: 50, bottom: 50, left: 50, right: 50 },
      maxZoom: 12,
      duration: 1000
    })
  }

  return {
    addDataLayer,
    refreshFigurePies,
    fitBoundsToData,
    hexMaxCount,
    clearClusterExtentCircle,
    recreateClusterExtentCircle,
    updateClusterExtentColors,
    setStyleChanging
  }
}
