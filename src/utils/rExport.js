import { useDatasetStore } from '../stores/datasetStore'
import { imageExportDimensions } from './mapImageExport'
import { figureColors, figureFrame, isFigure, showsLegend } from './figureChrome'
import { collectCountryBoundaries, computePixelRatio } from './mapSvgExport'
import { zipSync, strToU8 } from 'fflate'
import { useDataStore } from '../stores/data'
import { useLegendStore } from '../stores/legend'
import { generateRScript } from './rExport/rScriptGenerator'
import { generateReadme } from './rExport/htmlReadmeGenerators'
import { resolveFigureFeatures, resolveHeatmapHexFeatures, resolvePointFeatures, resolveRangeFeatures, resolveSiteFeatures, snapshotDensityLegend, snapshotLegend, snapshotControls } from './rExport/snapshot'
import { resolveHexRamp } from './heatmap'
import { groupRecordsBySite, mergeSiteSummaries, summarizeSites } from './sites'
import { getSingleSpeciesName } from './taxonRank'
import { readClusterLeaves } from './clusterLeaves'
import { BORDER_SCALE_STOPS, iconBorderWidth, markerZoom, POINT_CIRCLE_SCALE_STOPS, SITE_ICON_RADIUS } from '../composables/useDataLayer'
import { withMapExport } from './mapExportQueue'
import { generateSpeciesBorderColors } from './colors'
import { displaySourceLabel, displayTribeLabel } from './constants'
import { useHostPlantStore } from '../stores/hostPlants'
import { useSDMStore } from '../stores/sdm'
import { materializeRow } from './wbinDecode'

/**
 * Build display-labeled copies of filters, loadedSources, and sourceManifest for R export
 * view_config.json without mutating live Pinia store state or URL keys.
 */
export function buildExportedManifestMetadata({ filters, sourceManifest = null, loadedSources = [] } = {}) {
  const exportedFilters = filters ? JSON.parse(JSON.stringify(filters)) : {}
  if (Array.isArray(exportedFilters.source)) {
    exportedFilters.source = exportedFilters.source.map(displaySourceLabel)
  }
  if (Array.isArray(exportedFilters.tribe)) {
    exportedFilters.tribe = exportedFilters.tribe.map(displayTribeLabel)
  }

  let exportedSourceManifest = null
  if (sourceManifest) {
    exportedSourceManifest = { ...sourceManifest }
    if (sourceManifest.sources && typeof sourceManifest.sources === 'object') {
      const remappedSources = {}
      for (const [key, val] of Object.entries(sourceManifest.sources)) {
        remappedSources[displaySourceLabel(key)] = val
      }
      exportedSourceManifest.sources = remappedSources
    }
    if (Array.isArray(sourceManifest.chunks)) {
      exportedSourceManifest.chunks = sourceManifest.chunks.map(chunk => ({
        ...chunk,
        ...(chunk?.source ? { source: displaySourceLabel(chunk.source) } : {}),
      }))
    }
  }

  return {
    filters: exportedFilters,
    sourceManifest: exportedSourceManifest,
    loadedSources: Array.from(loadedSources || []).map(displaySourceLabel),
  }
}

/** Resolve shapeFor / strokeFor callbacks for exported site markers using rank-aware single-species selection. */
export function sanitizeExportedRecords(features) {
  return (features || []).map(feature => ({
    ...feature,
    properties: {
      ...materializeRow(feature.properties),
      source: displaySourceLabel(feature.properties?.source),
      subspecies: feature.properties?.subspecies === feature.properties?.scientific_name
        ? null
        : (feature.properties?.subspecies ?? null),
    },
  }))
}

export function resolveExportSiteStyling({
  shapesEnabled = false,
  getGroupShape = () => 'circle',
  speciesBorderColors = {},
  shapeBorderColors = {},
  defaultBorderColor = '#ffffff',
} = {}) {
  return {
    shapeFor: site => {
      const species = getSingleSpeciesName(site?.records)
      return shapesEnabled && species ? getGroupShape(species) || 'circle' : 'circle'
    },
    strokeFor: site => {
      const species = getSingleSpeciesName(site?.records)
      if (!species) return defaultBorderColor
      if (shapesEnabled) return shapeBorderColors[species] || defaultBorderColor
      return speciesBorderColors[species] || defaultBorderColor
    },
  }
}

const commitHash = typeof __COMMIT_HASH__ !== 'undefined' ? __COMMIT_HASH__ : 'dev'
const shortHash = commitHash.substring(0, 7)
const SCIENTIFIC_LAYERS = [
  'points-halo', 'points-layer', 'points-hover', 'points-glow', 'points-highlight', 'clusters', 'cluster-count', 'cluster-composition-rings',
  'cluster-points-layer', 'cluster-extent-dynamic', 'cluster-extent-dynamic-outline',
  'heatmap-layer', 'heatmap-sites-layer', 'heatmap-hex-fill', 'heatmap-hex-outline', 'heatmap-hex-hover',
  'range-fill', 'range-outline', 'range-points'
]
const overlayLayer = id => id === 'host-plant-layer' || id.startsWith('sdm-layer')
async function renderedFrame(map) {
  map.triggerRepaint()
  await new Promise((resolve, reject) => {
    const done = () => { clearTimeout(timer); map.off('idle', done); resolve() }
    const timer = setTimeout(() => {
      map.off('idle', done)
      reject(new Error('The map did not finish rendering. Wait for tiles and overlays to load, then export again.'))
    }, 15000)
    map.on('idle', done)
  })
  return map.getCanvas().toDataURL('image/png')
}

async function captureWithoutLayers(map, hiddenIds) {
  const original = []
  try {
    for (const id of hiddenIds) {
      if (!map.getLayer(id)) continue
      original.push([id, map.getLayoutProperty(id, 'visibility')])
      map.setLayoutProperty(id, 'visibility', 'none')
    }
    return await renderedFrame(map)
  } finally {
    for (const [id, visibility] of original) {
      if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', visibility || 'visible')
    }
    await renderedFrame(map)
  }
}

const pngBytes = dataUrl => Uint8Array.from(atob(dataUrl.split(',')[1]), c => c.charCodeAt(0))
/**
 * Point view draws overlapping sites as one merged marker (source clustering);
 * export the markers as drawn, replacing each rendered merge by its sites.
 */
async function mergeRenderedSites(map, sites, options) {
  const source = map.getSource('points-source')
  if (!map.getLayer('points-layer')) return sites
  const clusters = new Map(map.queryRenderedFeatures({ layers: ['points-layer'] })
    .filter(feature => feature.properties.cluster)
    .map(feature => [feature.properties.cluster_id, feature]))
  if (!clusters.size) return sites
  const byKey = new Map(sites.map(site => [site.key, site]))
  const absorbed = new Set()
  const merged = []
  for (const cluster of clusters.values()) {
    const leaves = await readClusterLeaves(source, cluster.properties.cluster_id, cluster.properties.point_count)
    const members = leaves.map(leaf => byKey.get(leaf.properties.site_key)).filter(Boolean)
    if (members.length < 2) continue
    members.forEach(site => absorbed.add(site.key))
    merged.push(mergeSiteSummaries(members, cluster.geometry.coordinates, options))
  }
  return [...sites.filter(site => !absorbed.has(site.key)), ...merged]
}

async function sha256(bytes) {
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}
const interpolate = (zoom, stops) => {
  if (zoom <= stops[0][0]) return stops[0][1]
  for (let i = 1; i < stops.length; i++) {
    if (zoom <= stops[i][0]) {
      const [z0, v0] = stops[i - 1]
      const [z1, v1] = stops[i]
      return v0 + (v1 - v0) * (zoom - z0) / (z1 - z0)
    }
  }
  return stops.at(-1)[1]
}

function pointStyle(map, store, legendStore, mapZoom, mode) {
  const style = store.markerStyle
  const zoom = mode === 'ranges' ? mapZoom : markerZoom(style, mapZoom)
  if (mode === 'ranges') {
    const hex = store.rangeSettings.method === 'hexbin'
    return {
      radius: interpolate(zoom, hex ? [[3, 1], [6, 2], [10, 3], [14, 5]] : [[3, 1.5], [6, 2.5], [10, 4], [14, 6]]),
      fillOpacity: hex ? 0.4 : 0.5, strokeWidth: hex ? 0 : 0.5,
      strokeColor: '#ffffff', strokeOpacity: hex ? 0 : 0.3,
      useShapes: false
    }
  }
  if (store.figurePies) {
    const { pt, strokePt, outline } = store.figurePies
    return { radius: store.figurePies.radiusOf(1) * pt, fillOpacity: 1, strokeWidth: strokePt * pt, singleOutline: true,
      strokeColor: outline, strokeOpacity: 1, halo: null, useShapes: legendStore.shapeSettings.enabled }
  }
  // Site markers share one radius rule; each site multiplies it by its size factor.
  const base = style.pointSize * 0.9
  return {
    radius: interpolate(zoom, POINT_CIRCLE_SCALE_STOPS.map(([stop, scale]) => [stop, base * scale])),
    fillOpacity: style.fillOpacity,
    strokeWidth: interpolate(zoom, BORDER_SCALE_STOPS.map(([stop, scale]) => [stop, style.borderWidth * scale])),
    // Border as a share of the marker's outer radius, as in the map's icons.
    rim: iconBorderWidth(style) / SITE_ICON_RADIUS,
    strokeColor: style.borderColor,
    strokeOpacity: style.borderOpacity,
    // The dark ring around each marker on light basemaps, drawn above the SDM as on the map.
    halo: map.getLayer('points-halo') ? {
      offset: style.borderWidth / 2 + 0.75 * (style.markerScale ?? 1),
      width: map.getPaintProperty('points-halo', 'circle-stroke-width'),
      color: map.getPaintProperty('points-halo', 'circle-stroke-color'),
    } : null,
    useShapes: legendStore.shapeSettings.enabled
  }
}

function exportSdmLayers(map, layerIds, project) {
  const style = map.getStyle()
  return layerIds.filter(id => id.startsWith('sdm-layer')).map((id, index) => {
    const layer = style.layers.find(item => item.id === id)
    const source = style.sources[layer?.source]
    if (source?.type !== 'image' || !source.url?.startsWith('data:image/png;base64,') || source.coordinates?.length !== 4) {
      throw new Error(`SDM layer ${id} has no self-contained georeferenced PNG source`)
    }
    const corners = source.coordinates.map(position => {
      const point = project(position)
      return [point.x, point.y]
    })
    return { id, filename: `sdm_${index + 1}.png`, corners, geoCorners: source.coordinates,
      opacity: map.getPaintProperty(id, 'raster-opacity') ?? 1, dataUrl: source.url }
  })
}

function exportHostPlants(hostPlantStore, project, zoom) {
  const taxa = hostPlantStore.activeTaxa.filter(taxon => taxon.occurrence_count > 0)
  const colors = ['#16a34a', '#f59e0b', '#06b6d4', '#ef4444', '#8b5cf6']
  const palette = Object.fromEntries(taxa.map((taxon, index) => [taxon.slug, colors[index % colors.length]]))
  const source = hostPlantStore.getOccurrenceCollectionForTaxa(taxa.map(taxon => taxon.slug))
  const iconSize = interpolate(zoom, [[2, 0.18], [8, 0.34], [12, 0.5]])
  return {
    type: 'FeatureCollection',
    style: { size: 32 * iconSize, opacity: hostPlantStore.opacity, borderColor: '#ffffff', borderWidth: 2 * iconSize },
    features: source.features.map(feature => {
      const point = project(feature.geometry.coordinates)
      return {
        ...feature,
        properties: {
          ...feature.properties,
          display_color: palette[feature.properties.host_taxon_slug] || colors[0],
          screen_x: point.x,
          screen_y: point.y
        }
      }
    })
  }
}

/** Capture displayed map state. Vector data is separate from the captured raster background. */
export function exportForR(map) {
  if (!map) throw new Error('Map not available. Please ensure you are on the Map view.')
  return withMapExport(map, () => exportForRLocked(map))
}

async function exportForRLocked(map) {
  const store = useDataStore()
  const legendStore = useLegendStore()
  const hostPlantStore = useHostPlantStore()
  const sdmStore = useSDMStore()
  const geo = store.filteredGeoJSON
  if (!geo?.features?.length) throw new Error('No data to export')

  const mode = store.visualizationMode
  const rangeMethod = store.rangeSettings.method
  const isHeatmapHex = mode === 'heatmap' && store.heatmapSettings?.style === 'hex'
  const rasterVisualization = (mode === 'heatmap' && !isHeatmapHex) || mode === 'clusters'
  const container = map.getContainer()
  // The basemap on screen, which Journal Light can change without touching the visitor's choice.
  const isDark = container.classList.contains('print-dark')
  const canvas = map.getCanvas()
  const width = container.clientWidth
  const height = container.clientHeight
  if (!width || !height) throw new Error('Map canvas has no visible size')
  const project = coordinates => map.project(coordinates)
  const zoom = map.getZoom()
  const bounds = map.getBounds()
  const center = map.getCenter()
  const displayedGeo = store.displayGeoJSON
  const captureSignature = () => JSON.stringify({
    center: map.getCenter(), zoom: map.getZoom(), bearing: map.getBearing(), pitch: map.getPitch(),
    width: container.clientWidth, height: container.clientHeight,
    style: map.getStyle().name, layerIds: map.getStyle().layers.map(layer => layer.id),
    filters: store.filters, colorBy: store.colorBy, activeColorMap: store.activeColorMap,
    mode: store.visualizationMode,
    heatmap: store.heatmapSettings,
    range: store.rangeSettings, mapStyle: store.markerStyle,
    colored: [...store.coloredLabels], hidden: legendStore.hiddenItems,
    sizeByIndividuals: store.sizeByIndividuals,
    siteGridKm: store.siteGridKm,
    shapes: legendStore.shapeSettings, groupShapes: legendStore.groupShapes,
    legendPosition: legendStore.position, legendSize: legendStore.size,
    host: { selected: hostPlantStore.selectedTaxonSlugs, opacity: hostPlantStore.opacity },
    sdm: { enabled: sdmStore.enabled, selected: sdmStore.selectedSpecies,
      opacity: sdmStore.opacity, showFullExtent: sdmStore.showFullExtent }
  })
  const initialSignature = captureSignature()
  const assertStable = () => {
    if (captureSignature() !== initialSignature || store.filteredGeoJSON !== geo || store.displayGeoJSON !== displayedGeo) {
      throw new Error('Map or filters changed while exporting. Keep this view still and retry the R export.')
    }
  }
  const layerIds = map.getStyle().layers.map(layer => layer.id)
  const overlays = layerIds.filter(overlayLayer)
  const scientific = layerIds.filter(id => SCIENTIFIC_LAYERS.includes(id))
  if (overlays.some(id => id.startsWith('sdm-layer')) && map.getPitch() > 0.01) {
    throw new Error('Editable R export of SDM rasters needs a flat map view. Reset map pitch to 0° and retry.')
  }
  const sdm = exportSdmLayers(map, overlays, project)
  const borders = collectCountryBoundaries(map, width, height)
  const frame = figureFrame(container, store.exportSettings)
  const hasHostLayer = overlays.includes('host-plant-layer')
  const hostPlants = hasHostLayer ? exportHostPlants(hostPlantStore, project, zoom) : null

  // Always include a clean basemap. For active scientific raster overlays, also
  // include a composite frame, labelled as such in the manifest and README.
  let basemap, background, pixelRatio
  const originalPixelRatio = map.getPixelRatio()
  try {
    map.setPixelRatio(computePixelRatio(map, store.exportSettings, frame.paperWidth, frame.paperHeight).pixelRatio)
    basemap = await captureWithoutLayers(map, [...overlays, ...scientific, 'country-boundaries-casing', 'country-boundaries-line'])
    background = rasterVisualization
      ? await captureWithoutLayers(map, overlays.filter(id => id === 'host-plant-layer'))
      : basemap
    pixelRatio = canvas.width / width
  } finally {
    map.setPixelRatio(originalPixelRatio)
  }
  assertStable()

  const speciesBorderColors = legendStore.speciesStyling.borderColor && store.colorBy === 'subspecies'
    ? generateSpeciesBorderColors(Object.keys(store.speciesSubspeciesMap).sort(), legendStore.speciesBorderColors)
    : {}
  const hidden = new Set(legendStore.hiddenItems)
  const visibleRecords = (displayedGeo?.features || geo.features)
    .filter(feature => !hidden.has(feature.properties[store.colorByAttribute]))
  const shapesEnabled = legendStore.shapeSettings.enabled
  let siteMarkers = []
  if (mode !== 'ranges') {
    siteMarkers = summarizeSites(groupRecordsBySite(visibleRecords, { gridKm: store.siteGridKm }), {
      plan: store.colorPlan,
      sizeByIndividuals: store.sizeByIndividuals,
    }).sites
    if (mode === 'points' && !store.figurePies) {
      siteMarkers = await mergeRenderedSites(map, siteMarkers, {
        order: new Map(store.colorPlan.groups.map((group, index) => [group.key, index])),
        sizeByIndividuals: store.sizeByIndividuals,
      })
      assertStable()
    }
  }
  const sitesByKey = new Map(siteMarkers.map(site => [site.key, site]))
  const { shapeFor, strokeFor } = resolveExportSiteStyling({
    shapesEnabled,
    getGroupShape: sp => legendStore.getGroupShape(sp),
    speciesBorderColors,
    shapeBorderColors: legendStore.speciesBorderColors,
    defaultBorderColor: store.mapStyle.borderColor,
  })
  const features = mode === 'ranges'
    // Range mode draws small record points beneath the polygons.
    ? resolvePointFeatures(visibleRecords, {
        attribute: store.colorByAttribute,
        palette: store.activeColorMap,
        hiddenItems: legendStore.hiddenItems,
        project
      }).map(feature => ({
        ...feature,
        properties: {
          ...feature.properties,
          ...(feature.properties?.source ? { source: displaySourceLabel(feature.properties.source) } : {}),
          display_shape: 'circle',
        },
      }))
    : store.figurePies && mode === 'points'
      ? resolveFigureFeatures(store.figurePies, key => sitesByKey.get(key))
    : resolveSiteFeatures(siteMarkers, {
        project,
        shapeFor,
        strokeFor,
      })

  const drawPoints = mode === 'points' || (mode === 'ranges' && store.rangeSettings.showPoints)
  const ranges = mode === 'ranges'
    ? resolveRangeFeatures(geo, store.rangeSettings, store.activeColorMap, project)
    : isHeatmapHex
      ? resolveHeatmapHexFeatures({ type: 'FeatureCollection', features: visibleRecords }, store.heatmapSettings, { isDark, project })
      : null
  const dataGeoJSON = {
    type: 'FeatureCollection',
    metadata: { appCommit: commitHash, colorBy: store.colorBy,
      features: mode === 'ranges' ? 'records' : 'sites' },
    features
  }
  const dataText = JSON.stringify(dataGeoJSON, null, 2)
  // Every filtered occurrence, independent of how the map groups them.
  const exportedRecords = sanitizeExportedRecords(geo.features)
  const recordsText = JSON.stringify({ type: 'FeatureCollection', features: exportedRecords }, null, 2)
  const dataSha256 = await sha256(new TextEncoder().encode(dataText))
  const {
    filters: exportedFilters,
    sourceManifest: exportedSourceManifest,
    loadedSources: exportedLoadedSources,
  } = buildExportedManifestMetadata({
    filters: store.filters,
    sourceManifest: store.manifest || null,
    loadedSources: store.loadedSources || [],
  })
  const manifest = {
    version: 2,
    generatedAt: new Date().toISOString(),
    appCommit: commitHash,
    pageUrl: window.location.href,
    source: 'https://rapidspeciation.github.io/ithomiini_maps/',
    sourceManifest: exportedSourceManifest,
    loadedSources: exportedLoadedSources,
    filters: exportedFilters,
    dataSha256,
    filteredRecordCount: geo.features.length,
    displayedRecordCount: visibleRecords.length,
    displayedMarkerCount: features.length,
    mode,
    heatmapStyle: mode === 'heatmap' ? store.heatmapSettings?.style || 'kde' : null,
    rangeMethod: mode === 'ranges' ? rangeMethod : (isHeatmapHex ? 'hexbin' : null),
    colorBy: store.colorBy,
    colorAttribute: store.colorByAttribute,
    // Sources that came from a region's offline pack instead of the complete files; empty when all are complete.
    regional_coverage: useDatasetStore().regionalCoverage,
    basemapStyle: map.getStyle().name || 'See source style in the web app',
    projection: 'MapLibre projected CSS pixel coordinates; geographic source data remain in data.geojson',
    canvas: { width, height, pixelRatio },
    // Where the map sits on the figure's paper; the axes and credit are drawn in the margin.
    paper: isFigure(store.exportSettings) ? { ...frame, color: figureColors(isDark).paper } : null,
    bounds: { west: bounds.getWest(), south: bounds.getSouth(), east: bounds.getEast(), north: bounds.getNorth() },
    center: { lng: center.lng, lat: center.lat },
    zoom,
    bearing: map.getBearing(),
    pitch: map.getPitch(),
    controls: snapshotControls(container, map, store.exportSettings, { ...store.figureContext, pies: store.figurePies?.pies }),
    output: store.exportSettings.enabled ? imageExportDimensions(store.exportSettings) : null,
    layers: {
      background: 'basemap.png',
      rasterComposite: rasterVisualization ? 'background.png' : null,
      rasterOverlayIds: sdm.map(layer => layer.id),
      rasterVisualizationIds: rasterVisualization ? scientific : [],
      sdmRasters: sdm.map(({ id, filename, corners, geoCorners, opacity }) => ({ id, filename, corners, geoCorners, opacity })),
      // Drawn after the SDM rasters, so borders stay on top of them as on the map.
      borders,
      editableHostPlants: hostPlants?.features.length || 0,
      hostPlantStyle: hostPlants?.style || null,
      editablePoints: drawPoints ? features.length : 0,
      editableRanges: ranges?.features.length || 0,
      pointStyle: pointStyle(map, store, legendStore, zoom, mode),
      rangeStyle: mode === 'ranges' ? {
        fillOpacity: store.rangeSettings.opacity,
        outlineWidth: rangeMethod === 'hexbin' ? 0.5 : interpolate(zoom, [[3, 0.3], [8, 0.8], [14, 1.5]]),
        outlineOpacity: rangeMethod === 'hexbin' ? 0.15 : Math.min(0.6, store.rangeSettings.opacity * 0.7)
      } : isHeatmapHex ? {
        fillOpacity: store.heatmapSettings.opacity,
        outlineWidth: 0.6,
        outlineOpacity: isDark ? 0.22 : 0.18,
        outlineColor: isDark ? '#ffffff' : '#0f172a',
        hexStops: [...resolveHexRamp(store.heatmapSettings.palette, isDark)],
      } : null
    }
  }
  const includeLegend = store.exportSettings.enabled ? showsLegend(store.exportSettings) : true
  const hexMaxCount = isHeatmapHex && ranges?.features?.length
    ? Math.max(0, ...ranges.features.map(f => Number(f.properties?.value ?? f.properties?.count) || 0))
    : (mode === 'ranges' && rangeMethod === 'hexbin' && ranges?.features?.length
      ? Math.max(0, ...ranges.features.map(f => Number(f.properties?.count) || 0))
      : 0)
  const legend = {
    ...(includeLegend ? snapshotLegend(container) : { visible: false, rows: [] }),
    density: snapshotDensityLegend(container, {
      mode,
      isDark,
      hexMaxCount,
      heatmapSettings: store.heatmapSettings,
      includeLegend,
    }),
  }
  const files = {
    'data.geojson': strToU8(dataText),
    'records.geojson': strToU8(recordsText),
    'view_config.json': strToU8(JSON.stringify(manifest, null, 2)),
    'legend.json': strToU8(JSON.stringify(legend, null, 2)),
    'generate_map.R': strToU8(generateRScript(store.exportSettings.enabled ? store.exportSettings.dpi : 300)),
    'README.txt': strToU8(generateReadme(manifest)),
    'basemap.png': pngBytes(basemap)
  }
  if (rasterVisualization) files['background.png'] = pngBytes(background)
  for (const layer of sdm) files[layer.filename] = pngBytes(layer.dataUrl)
  if (hostPlants) files['host_plants.geojson'] = strToU8(JSON.stringify(hostPlants, null, 2))
  if (ranges) files['range_polygons.geojson'] = strToU8(JSON.stringify(ranges, null, 2))
  const checksums = {}
  for (const [filename, bytes] of Object.entries(files)) checksums[filename] = await sha256(bytes)
  files['checksums.json'] = strToU8(JSON.stringify({ algorithm: 'SHA-256', files: checksums }, null, 2))
  assertStable()
  const zipped = zipSync(files)
  const url = URL.createObjectURL(new Blob([zipped], { type: 'application/zip' }))
  const link = document.createElement('a')
  link.href = url
  link.download = `ithomiini_r_export_${shortHash}_${Date.now()}.zip`
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
