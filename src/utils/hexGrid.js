/**
 * Zero-dependency O(N) Axial Flat-Top Hexagonal Binning in Web Mercator (EPSG:3857).
 *
 * Projects coordinates directly to Web Mercator meters, performs O(1) cube-rounded
 * axial hashing (q, r) with zero empty cells, computes individuals, speciesCount,
 * recordCount, and topSpecies per cell, and unprojects the 6 hex vertices back to WGS84.
 */
import { getIndividualKey } from './clusterStats'
import { HEX_STOPS } from './heatmap'
import { isSpeciesLevelRecord } from './taxonRank'

const EARTH_RADIUS_M = 6378137
const MAX_MERCATOR_LAT = 85.05112878
const DEG2RAD = Math.PI / 180
const RAD2DEG = 180 / Math.PI
const SQRT3 = Math.sqrt(3)

// Precomputed flat-top hex unit vertex offsets (counter-clockwise, starting at 0°).
const COS60 = [1, 0.5, -0.5, -1, -0.5, 0.5]
const SIN60 = [0, SQRT3 / 2, SQRT3 / 2, 0, -SQRT3 / 2, -SQRT3 / 2]

/** Project WGS84 [lng, lat] to Web Mercator [x, y] meters. */
export function lngLatToMercator(lng, lat) {
  const clampedLat = lat > MAX_MERCATOR_LAT ? MAX_MERCATOR_LAT : (lat < -MAX_MERCATOR_LAT ? -MAX_MERCATOR_LAT : lat)
  const x = EARTH_RADIUS_M * lng * DEG2RAD
  const y = EARTH_RADIUS_M * Math.log(Math.tan(Math.PI / 4 + (clampedLat * DEG2RAD) / 2))
  return [x, y]
}

/** Inverse-project Web Mercator [x, y] meters to WGS84 [lng, lat]. */
export function mercatorToLngLat(x, y) {
  const rawLng = (x / EARTH_RADIUS_M) * RAD2DEG
  const lng = rawLng > 180 ? 180 : (rawLng < -180 ? -180 : rawLng)
  const lat = (2 * Math.atan(Math.exp(y / EARTH_RADIUS_M)) - Math.PI / 2) * RAD2DEG
  return [lng, lat]
}

/**
 * Convert Web Mercator meters (x, y) to integer flat-top axial coordinates (q, r)
 * via exact cube rounding.
 */
export function mercatorToAxial(x, y, sizeM) {
  const qf = ((2 / 3) * x) / sizeM
  const rf = ((-1 / 3) * x + (SQRT3 / 3) * y) / sizeM
  const sf = -qf - rf

  let q = Math.round(qf)
  let r = Math.round(rf)
  const s = Math.round(sf)

  const dq = Math.abs(q - qf)
  const dr = Math.abs(r - rf)
  const ds = Math.abs(s - sf)

  if (dq > dr && dq > ds) {
    q = -r - s
  } else if (dr > ds) {
    r = -q - s
  }
  return [q, r]
}

/** Return Web Mercator center [cx, cy] of flat-top hex (q, r) of radius sizeM. */
export function axialToMercatorCenter(q, r, sizeM) {
  return [sizeM * 1.5 * q, sizeM * SQRT3 * (r + q / 2)]
}

/** Build closed 7-vertex WGS84 Polygon exterior ring for flat-top hex (q, r). */
export function axialHexPolygonRing(q, r, sizeM) {
  const cx = sizeM * 1.5 * q
  const cy = sizeM * SQRT3 * (r + q / 2)
  const ring = new Array(7)
  for (let k = 0; k < 6; k++) {
    ring[k] = mercatorToLngLat(cx + sizeM * COS60[k], cy + sizeM * SIN60[k])
  }
  ring[6] = ring[0]
  return ring
}

/**
 * Exact log-scale colorbar ticks for a max value >= 1:
 * - max <= 1: [1]
 * - max in [2, 3]: [1, max]
 * - max >= 4: [1, Math.round(Math.sqrt(max)), max] (exact geometric midpoint -> 50% of log ramp)
 */
export function computeLogTicks(maxValue) {
  const max = Math.floor(Number(maxValue) || 0)
  if (max <= 0) return []
  if (max === 1) return [1]
  const mid = Math.round(Math.sqrt(max))
  if (mid > 1 && mid < max) {
    return [1, mid, max]
  }
  return [1, max]
}

/** Parse a hex color string (#rrggbb) into [r, g, b]. */
function hexToRgb(hex) {
  const clean = hex.startsWith('#') ? hex.slice(1) : hex
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ]
}

/** Linearly interpolate a 6-stop hex color ramp at normalized density ∈ [0, 1]. */
export function interpolateHexColor(density, ramp) {
  const colors = Array.isArray(ramp) && ramp.length === HEX_STOPS.length ? ramp : ['#fed976', '#feb24c', '#fd8d3c', '#fc4e2a', '#e31a1c', '#800026']
  const d = Math.max(0, Math.min(1, Number(density) || 0))
  for (let i = 1; i < HEX_STOPS.length; i++) {
    if (d <= HEX_STOPS[i]) {
      const t = (d - HEX_STOPS[i - 1]) / (HEX_STOPS[i] - HEX_STOPS[i - 1])
      const [r0, g0, b0] = hexToRgb(colors[i - 1])
      const [r1, g1, b1] = hexToRgb(colors[i])
      const r = Math.round(r0 + (r1 - r0) * t)
      const g = Math.round(g0 + (g1 - g0) * t)
      const b = Math.round(b0 + (b1 - b0) * t)
      return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`
    }
  }
  return colors[colors.length - 1]
}

/**
 * Bin a GeoJSON Point FeatureCollection into flat-top Web Mercator hexagons in O(N).
 *
 * Options:
 * - `hexSizeKm`: corner-to-corner width (diameter) of each hex in km (default 50, clamped [5, 500])
 * - `metric`: `'individuals' | 'species' | 'records'` (default `'individuals'`)
 *
 * Each returned Polygon feature carries:
 * `{ hex_id, q, r, count, recordCount, individuals, speciesCount, topSpecies, topSpeciesCount, metric, value, density, centerLng, centerLat }`
 */
export function buildHexGrid(geojson, { hexSizeKm = 50, metric = 'individuals' } = {}) {
  const features = geojson?.features
  const activeMetric = metric === 'species' ? 'species' : metric === 'records' ? 'records' : 'individuals'
  const sizeKm = Number.isFinite(Number(hexSizeKm)) ? Math.max(5, Math.min(500, Number(hexSizeKm))) : 50

  if (!Array.isArray(features) || features.length === 0) {
    const empty = { type: 'FeatureCollection', features: [] }
    empty._maxCount = 0
    empty._maxValue = 0
    empty._metric = activeMetric
    empty._hexSizeKm = sizeKm
    empty._ticks = []
    return empty
  }

  // hexSizeKm is hex width (corner-to-corner diameter); outer radius is half the width.
  const sizeM = (sizeKm * 1000) / 2
  const invSizeM = 1 / sizeM
  const k23 = (2 / 3) * invSizeM
  const k13 = (-1 / 3) * invSizeM
  const ks3 = (SQRT3 / 3) * invSizeM

  const cells = new Map()

  for (let i = 0; i < features.length; i++) {
    const feature = features[i]
    const coords = feature?.geometry?.coordinates
    if (!Array.isArray(coords)) continue
    const lng = coords[0]
    const lat = coords[1]
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue

    // Inline Mercator + cube-rounding for maximum throughput on 267k+ records.
    const clampedLat = lat > MAX_MERCATOR_LAT ? MAX_MERCATOR_LAT : (lat < -MAX_MERCATOR_LAT ? -MAX_MERCATOR_LAT : lat)
    const x = EARTH_RADIUS_M * lng * DEG2RAD
    const y = EARTH_RADIUS_M * Math.log(Math.tan(Math.PI / 4 + (clampedLat * DEG2RAD) / 2))

    const qf = k23 * x
    const rf = k13 * x + ks3 * y
    const sf = -qf - rf

    let q = Math.round(qf)
    let r = Math.round(rf)
    const s = Math.round(sf)

    const dq = Math.abs(q - qf)
    const dr = Math.abs(r - rf)
    const ds = Math.abs(s - sf)
    if (dq > dr && dq > ds) {
      q = -r - s
    } else if (dr > ds) {
      r = -q - s
    }

    // Pack signed integer (q, r) into a single exact JS safe integer key (avoids 267k string allocations).
    // At sizeKm >= 5 km, |q|, |r| <= ~5000, well within ±33M (2^25).
    const packedKey = (q + 33554432) * 67108864 + (r + 33554432)
    let cell = cells.get(packedKey)
    if (!cell) {
      cell = {
        q,
        r,
        recordCount: 0,
        individualKeys: null,
        unkeyed: 0,
        speciesCounts: null,
      }
      cells.set(packedKey, cell)
    }

    cell.recordCount++
    const props = feature.properties
    if (props) {
      const indKey = getIndividualKey(props)
      if (indKey) {
        if (!cell.individualKeys) cell.individualKeys = new Set()
        cell.individualKeys.add(indKey)
      } else {
        cell.unkeyed++
      }

      if (isSpeciesLevelRecord(props)) {
        const sp = props.scientific_name.trim()
        if (!cell.speciesCounts) cell.speciesCounts = new Map()
        cell.speciesCounts.set(sp, (cell.speciesCounts.get(sp) || 0) + 1)
      }
    } else {
      cell.unkeyed++
    }
  }

  let maxValue = 0
  const populated = []

  for (const cell of cells.values()) {
    const individuals = (cell.individualKeys ? cell.individualKeys.size : 0) + cell.unkeyed
    const speciesCount = cell.speciesCounts ? cell.speciesCounts.size : 0
    const value = activeMetric === 'species'
      ? speciesCount
      : activeMetric === 'records'
        ? cell.recordCount
        : individuals

    if (value <= 0) continue

    let topSpecies = null
    let topSpeciesCount = 0
    if (cell.speciesCounts) {
      for (const [sp, spCount] of cell.speciesCounts) {
        if (spCount > topSpeciesCount || (spCount === topSpeciesCount && topSpecies !== null && sp < topSpecies)) {
          topSpecies = sp
          topSpeciesCount = spCount
        }
      }
    }

    if (value > maxValue) maxValue = value
    populated.push({ cell, individuals, speciesCount, topSpecies, topSpeciesCount, value })
  }

  const logMax = maxValue > 1 ? Math.log(maxValue) : 0
  const hexFeatures = new Array(populated.length)

  for (let i = 0; i < populated.length; i++) {
    const { cell, individuals, speciesCount, topSpecies, topSpeciesCount, value } = populated[i]
    const density = maxValue <= 1 ? 1 : (value <= 1 ? 0 : Math.log(value) / logMax)
    const [cx, cy] = axialToMercatorCenter(cell.q, cell.r, sizeM)
    const [centerLng, centerLat] = mercatorToLngLat(cx, cy)

    hexFeatures[i] = {
      type: 'Feature',
      geometry: {
        type: 'Polygon',
        coordinates: [axialHexPolygonRing(cell.q, cell.r, sizeM)],
      },
      properties: {
        hex_id: `${cell.q}:${cell.r}`,
        q: cell.q,
        r: cell.r,
        count: cell.recordCount,
        recordCount: cell.recordCount,
        individuals,
        speciesCount,
        topSpecies,
        topSpeciesCount,
        metric: activeMetric,
        value,
        density,
        centerLng,
        centerLat,
      },
    }
  }

  const result = { type: 'FeatureCollection', features: hexFeatures }
  result._maxCount = maxValue
  result._maxValue = maxValue
  result._metric = activeMetric
  result._hexSizeKm = sizeKm
  result._ticks = computeLogTicks(maxValue)
  return result
}
