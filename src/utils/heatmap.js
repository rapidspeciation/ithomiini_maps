import { getIndividualKey } from './clusterStats'
import { DEFAULT_SITE_GRID_KM, siteKeyFor } from './siteGrid'
import { isSpeciesLevelRecord } from './taxonRank'

// Peak weight for sites at or above the 95th percentile. Tuned below raw single-kernel
// saturation so clustered hotspots preserve clear orange-to-crimson gradient variation.
export const PEAK_HEAT_WEIGHT = 1.65

// Visible minimum weight floor so isolated single-record sites always clear
// the first non-transparent color stop even when a dataset has extreme hotspots.
export const MIN_HEAT_WEIGHT = 0.28

// Reference denominator floor: prevents sparse datasets (all 1–2 record sites)
// from saturating to maximum crimson intensity.
export const P95_FLOOR_COUNT = 5

export const HEATMAP_STYLES = Object.freeze(['kde', 'hex'])
export const HEATMAP_METRICS = Object.freeze(['individuals', 'species'])
export const HEATMAP_PALETTES = Object.freeze(['auto', 'viridis'])

export const DEFAULT_HEATMAP_SETTINGS = Object.freeze({
  style: 'kde',
  metric: 'individuals',
  palette: 'auto',
  radius: 28,
  intensity: 1,
  opacity: 0.8,
  hexSize: 50,
  showSitesOnZoom: true,
})

/**
 * Perceptually uniform, high-contrast smooth KDE color ramps (6 stops, stop 0 transparent).
 * - Light default: YlOrRd warm thermal ramp (high contrast against Carto Positron).
 * - Dark default: Inferno (luminous dynamic range against Dark Matter & Satellite).
 * - Viridis: strictly monotonic luminance (light-reversed on light tiles so peaks stay dark).
 */
export const HEATMAP_RAMPS = Object.freeze({
  dark: Object.freeze(['rgba(0, 0, 4, 0)', 'rgba(87, 16, 110, 0.55)', '#bc3754', '#f98e09', '#f6d746', '#fcffa4']),
  light: Object.freeze(['rgba(255, 255, 178, 0)', 'rgba(254, 217, 118, 0.58)', '#feb24c', '#fd8d3c', '#e31a1c', '#800026']),
  viridisDark: Object.freeze(['rgba(68, 1, 84, 0)', 'rgba(65, 68, 135, 0.58)', '#2a788e', '#22a884', '#7ad151', '#fde725']),
  viridisLight: Object.freeze(['rgba(253, 231, 37, 0)', 'rgba(181, 222, 43, 0.60)', '#5ec962', '#21918c', '#3b528b', '#440154']),
})

export const HEATMAP_STOPS = Object.freeze([0, 0.08, 0.25, 0.5, 0.78, 1])

/**
 * Perceptually uniform 6-stop solid ramps for the interactive Hex Grid (opacity controlled by fill-opacity).
 */
export const HEX_GRID_RAMPS = Object.freeze({
  dark: Object.freeze(['#420a68', '#932667', '#dd513a', '#f98e09', '#f6d746', '#fcffa4']),
  light: Object.freeze(['#fed976', '#feb24c', '#fd8d3c', '#fc4e2a', '#e31a1c', '#800026']),
  viridisDark: Object.freeze(['#440154', '#414487', '#2a788e', '#22a884', '#7ad151', '#fde725']),
  viridisLight: Object.freeze(['#b5de2b', '#6ece58', '#22a884', '#2a788e', '#414487', '#440154']),
})

export const HEX_STOPS = Object.freeze([0, 0.2, 0.4, 0.6, 0.8, 1])

/** Resolve the active 6-stop smooth KDE ramp for a palette preset and basemap theme. */
export function resolveHeatmapRamp(palette = 'auto', isDark = false) {
  if (palette === 'viridis') {
    return isDark ? HEATMAP_RAMPS.viridisDark : HEATMAP_RAMPS.viridisLight
  }
  return isDark ? HEATMAP_RAMPS.dark : HEATMAP_RAMPS.light
}

/** Resolve the active 6-stop hex polygon ramp for a palette preset and basemap theme. */
export function resolveHexRamp(palette = 'auto', isDark = false) {
  if (palette === 'viridis') {
    return isDark ? HEX_GRID_RAMPS.viridisDark : HEX_GRID_RAMPS.viridisLight
  }
  return isDark ? HEX_GRID_RAMPS.dark : HEX_GRID_RAMPS.light
}

export function normalizeHeatmapSettings(raw = null) {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_HEATMAP_SETTINGS }
  }
  const merged = { ...DEFAULT_HEATMAP_SETTINGS, ...raw }
  // Migrate untouched pre-Slice-3 stored settings (`{ radius: 40, intensity: 1, opacity: 0.7 }`)
  // to the upgraded zoom-adaptive defaults.
  if (raw.style === undefined && raw.radius === 40 && raw.opacity === 0.7 && raw.intensity === 1) {
    merged.radius = DEFAULT_HEATMAP_SETTINGS.radius
    merged.opacity = DEFAULT_HEATMAP_SETTINGS.opacity
  }
  const style = HEATMAP_STYLES.includes(merged.style) ? merged.style : DEFAULT_HEATMAP_SETTINGS.style
  const metric = HEATMAP_METRICS.includes(merged.metric) ? merged.metric : DEFAULT_HEATMAP_SETTINGS.metric
  const palette = HEATMAP_PALETTES.includes(merged.palette) ? merged.palette : DEFAULT_HEATMAP_SETTINGS.palette
  const radius = Number.isFinite(Number(merged.radius))
    ? Math.max(5, Math.min(60, Math.round(Number(merged.radius))))
    : DEFAULT_HEATMAP_SETTINGS.radius
  const intensity = Number.isFinite(Number(merged.intensity))
    ? Math.max(0.1, Math.min(3, Number(merged.intensity)))
    : DEFAULT_HEATMAP_SETTINGS.intensity
  const opacity = Number.isFinite(Number(merged.opacity))
    ? Math.max(0, Math.min(1, Number(merged.opacity)))
    : DEFAULT_HEATMAP_SETTINGS.opacity
  const hexSize = Number.isFinite(Number(merged.hexSize))
    ? Math.max(10, Math.min(200, Math.round(Number(merged.hexSize))))
    : DEFAULT_HEATMAP_SETTINGS.hexSize
  const showSitesOnZoom = typeof merged.showSitesOnZoom === 'boolean'
    ? merged.showSitesOnZoom
    : DEFAULT_HEATMAP_SETTINGS.showSitesOnZoom
  return { style, metric, palette, radius, intensity, opacity, hexSize, showSitesOnZoom }
}

/** Build MapLibre zoom-adaptive heatmap-radius expression around user radius `r` (default 28). */
export function buildHeatmapRadiusExpression(radius = DEFAULT_HEATMAP_SETTINGS.radius) {
  const r = Number.isFinite(radius) && radius > 0 ? radius : DEFAULT_HEATMAP_SETTINGS.radius
  return [
    'interpolate', ['exponential', 1.4], ['zoom'],
    3, Math.max(2, Math.round(r * 0.45)),
    6, Math.max(4, Math.round(r * 0.75)),
    10, Math.round(r),
    14, Math.round(r * 1.45),
  ]
}

/** Build MapLibre zoom-adaptive heatmap-intensity expression around user `intensity`. */
export function buildHeatmapIntensityExpression(intensity = DEFAULT_HEATMAP_SETTINGS.intensity) {
  const base = Number.isFinite(intensity) && intensity > 0 ? intensity : DEFAULT_HEATMAP_SETTINGS.intensity
  return [
    'interpolate', ['linear'], ['zoom'],
    3, Math.round(base * 0.45 * 1000) / 1000,
    8, Math.round(base * 0.9 * 1000) / 1000,
    13, Math.round(base * 1.6 * 1000) / 1000,
  ]
}

/** Build MapLibre heatmap-opacity expression (optionally cross-fading to clickable sites at z=12–15). */
export function buildHeatmapOpacityExpression(opacity = DEFAULT_HEATMAP_SETTINGS.opacity, showSitesOnZoom = true) {
  const op = Number.isFinite(opacity) ? Math.max(0, Math.min(1, opacity)) : DEFAULT_HEATMAP_SETTINGS.opacity
  if (!showSitesOnZoom) return op
  return [
    'interpolate', ['linear'], ['zoom'],
    12, op,
    15, 0,
  ]
}

/** Linear-interpolated percentile on a sorted ascending numeric array. */
export function percentile(sortedValues, p) {
  const n = sortedValues.length
  if (n === 0) return 0
  if (n === 1) return sortedValues[0]
  const pos = Math.max(0, Math.min(n - 1, p * (n - 1)))
  const lo = Math.floor(pos)
  const hi = Math.ceil(pos)
  if (lo === hi) return sortedValues[lo]
  return sortedValues[lo] + (sortedValues[hi] - sortedValues[lo]) * (pos - lo)
}

/**
 * Pre-aggregate occurrence features by `siteGridKm` (default 1 km) and compute
 * P95-normalized `log1p(metric)` weights with a visible minimum floor (`>= 0.28`).
 *
 * Returns a FeatureCollection with one centroid Point feature per active site cell
 * (5x fewer features for WebGL on GBIF+Sanger, eliminating stacked duplicate inflation),
 * plus `._stats` metadata (`siteCount`, `metric`, `p95Log`, `denomLog`, `maxMetric`).
 */
export function withHeatmapWeights(
  collection,
  { gridKm = DEFAULT_SITE_GRID_KM, metric = 'individuals', sitesOut = null } = {}
) {
  const features = collection?.features
  if (!Array.isArray(features) || features.length === 0) {
    const empty = { ...(collection || { type: 'FeatureCollection' }), type: 'FeatureCollection', features: [] }
    empty._stats = { siteCount: 0, metric, p95Log: 0, denomLog: Math.log1p(P95_FLOOR_COUNT), maxMetric: 0 }
    return empty
  }

  const activeMetric = metric === 'species' ? 'species' : 'individuals'
  const cells = new Map()

  for (let i = 0; i < features.length; i++) {
    const feature = features[i]
    const coords = feature?.geometry?.coordinates
    if (!Array.isArray(coords) || !Number.isFinite(coords[0]) || !Number.isFinite(coords[1])) continue
    const lng = coords[0]
    const lat = coords[1]
    const key = siteKeyFor(coords, gridKm)
    const props = feature.properties || {}

    let cell = cells.get(key)
    if (!cell) {
      cell = {
        key,
        sumLng: lng,
        sumLat: lat,
        firstLng: lng,
        firstLat: lat,
        allIdentical: true,
        recordCount: 0,
        individualKeys: null,
        unkeyed: 0,
        speciesSet: null,
        locality: null,
        country: null,
        records: [],
      }
      cells.set(key, cell)
    } else {
      cell.sumLng += lng
      cell.sumLat += lat
      if (cell.allIdentical && (lng !== cell.firstLng || lat !== cell.firstLat)) {
        cell.allIdentical = false
      }
    }

    cell.recordCount++
    cell.records.push(feature)

    const indKey = getIndividualKey(props)
    if (indKey) {
      if (!cell.individualKeys) cell.individualKeys = new Set()
      cell.individualKeys.add(indKey)
    } else {
      cell.unkeyed++
    }

    if (isSpeciesLevelRecord(props)) {
      const spName = props.scientific_name.trim()
      if (!cell.speciesSet) cell.speciesSet = new Set()
      cell.speciesSet.add(spName)
    }

    if (!cell.locality && props.collection_location && props.collection_location !== 'Unknown') {
      cell.locality = props.collection_location
    }
    if (!cell.country && props.country && props.country !== 'Unknown') {
      cell.country = props.country
    }
  }

  const entries = []
  const logValues = []
  let maxMetric = 0

  for (const cell of cells.values()) {
    const individuals = (cell.individualKeys ? cell.individualKeys.size : 0) + cell.unkeyed
    const speciesCount = cell.speciesSet ? cell.speciesSet.size : 0
    const metricValue = activeMetric === 'species' ? speciesCount : individuals
    if (metricValue <= 0) continue

    const logVal = Math.log1p(metricValue)
    if (metricValue > maxMetric) maxMetric = metricValue
    logValues.push(logVal)
    entries.push({ cell, individuals, speciesCount, metricValue, logVal })
  }

  if (entries.length === 0) {
    const empty = { ...(collection || { type: 'FeatureCollection' }), type: 'FeatureCollection', features: [] }
    empty._stats = { siteCount: 0, metric: activeMetric, p95Log: 0, denomLog: Math.log1p(P95_FLOOR_COUNT), maxMetric: 0 }
    return empty
  }

  logValues.sort((a, b) => a - b)
  const p95Log = percentile(logValues, 0.95)
  const denomLog = Math.max(Math.log1p(P95_FLOOR_COUNT), p95Log)

  const outFeatures = new Array(entries.length)
  for (let i = 0; i < entries.length; i++) {
    const { cell, individuals, speciesCount, metricValue, logVal } = entries[i]
    const norm = Math.min(1, logVal / denomLog)
    const heatWeight = Math.max(MIN_HEAT_WEIGHT, norm * PEAK_HEAT_WEIGHT)
    const coordinates = cell.allIdentical
      ? [cell.firstLng, cell.firstLat]
      : [cell.sumLng / cell.recordCount, cell.sumLat / cell.recordCount]

    if (sitesOut) {
      sitesOut.set(cell.key, {
        key: cell.key,
        coordinates,
        records: cell.records,
        individuals,
        speciesCount,
        recordCount: cell.recordCount,
        allIdentical: cell.allIdentical,
      })
    }

    outFeatures[i] = {
      type: 'Feature',
      geometry: { type: 'Point', coordinates },
      properties: {
        site_key: cell.key,
        heat_weight: heatWeight,
        individuals,
        species_count: speciesCount,
        record_count: cell.recordCount,
        metric_value: metricValue,
        collection_location: cell.locality,
        country: cell.country,
      },
    }
  }

  const result = {
    type: 'FeatureCollection',
    features: outFeatures,
  }
  result._stats = {
    siteCount: outFeatures.length,
    metric: activeMetric,
    p95Log,
    denomLog,
    maxMetric,
  }
  return result
}
