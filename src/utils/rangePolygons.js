import { concave, convex, buffer, area, featureCollection, point } from '@turf/turf'
import { buildHexGrid } from './hexGrid'
import { log } from './logger'

const GROUP_KEYS = {
  species: 'scientific_name',
  subspecies: 'subspecies',
  genus: 'genus',
  mimicry: 'mimicry_ring',
}

let _cache = { key: null, result: null }

function cacheKey(features, settings) {
  const len = features.length
  const first = features[0]?.properties?.id || ''
  const last = features[len - 1]?.properties?.id || ''
  return `${settings.method || 'hulls'}|${len}|${first}|${last}|${settings.groupBy}|${settings.bufferKm}|${settings.minPoints}|${settings.hexSize || 50}|${settings.metric || 'records'}`
}

function groupFeatures(features, groupBy) {
  const key = GROUP_KEYS[groupBy] || GROUP_KEYS.species
  const groups = new Map()

  for (const feature of features) {
    const value = feature.properties[key]
    if (!value || value === 'Unknown' || value === 'NA' || value === 'null' || value === 'NaN') continue

    if (!groups.has(value)) {
      groups.set(value, [])
    }
    groups.get(value).push(feature)
  }

  return groups
}

// >= 10 points → concave hull (alpha shape) for tighter fit
// 3-9 points → convex hull (stable with few points)
// Concave can throw on degenerate inputs; convex is always the fallback
function generateHull(features, maxEdgeKm = 500) {
  if (features.length < 3) return null

  const points = featureCollection(
    features.map(f => point(f.geometry.coordinates))
  )

  let hull = null

  if (features.length >= 10) {
    try {
      hull = concave(points, { maxEdge: maxEdgeKm, units: 'kilometers' })
    } catch {
      // degenerate input — fall through to convex
    }
  }

  if (!hull) {
    try {
      hull = convex(points)
    } catch {
      return null
    }
  }

  return hull
}

function applyBuffer(polygon, radiusKm) {
  if (!polygon || radiusKm <= 0) return polygon

  try {
    const buffered = buffer(polygon, radiusKm, { units: 'kilometers' })
    return buffered || polygon
  } catch {
    return polygon
  }
}

function calculateAreaKm2(polygon) {
  if (!polygon) return 0
  try {
    return area(polygon) / 1_000_000
  } catch {
    return 0
  }
}

export function generateHexBins(geojson, settings = {}) {
  if (!geojson?.features?.length) {
    const empty = featureCollection([])
    empty._maxCount = 0
    empty._maxValue = 0
    empty._ticks = []
    return empty
  }

  const { hexSize = 50, metric = 'records' } = settings

  const key = cacheKey(geojson.features, { ...settings, method: 'hexbin', metric })
  if (_cache.key === key && _cache.result) {
    return _cache.result
  }

  log.perf.start('generateHexBins')

  const result = buildHexGrid(geojson, { hexSizeKm: hexSize, metric })

  _cache = { key, result }

  log.perf.end('generateHexBins', `${result.features.length} non-empty hex cells, max=${result._maxCount}`)

  return result
}

export function generateRangePolygons(geojson, settings, colorMap = {}) {
  if (!geojson?.features?.length) {
    return featureCollection([])
  }

  const { groupBy = 'species', bufferKm = 25, minPoints = 3 } = settings

  const key = cacheKey(geojson.features, settings)
  if (_cache.key === key && _cache.result) {
    return _cache.result
  }

  log.perf.start('generateRangePolygons')
  const groups = groupFeatures(geojson.features, groupBy)
  const polygonFeatures = []

  for (const [groupName, features] of groups) {
    if (features.length < Math.max(3, minPoints)) continue

    const hull = generateHull(features, 500)
    if (!hull) continue

    const buffered = applyBuffer(hull, bufferKm)
    if (!buffered) continue

    const areaKm2 = calculateAreaKm2(buffered)

    buffered.properties = {
      group_name: groupName,
      group_by: groupBy,
      point_count: features.length,
      area_km2: Math.round(areaKm2 * 100) / 100,
      color: colorMap[groupName] || '#6b7280',
    }

    polygonFeatures.push(buffered)
  }

  const result = featureCollection(polygonFeatures)

  _cache = { key, result }

  log.perf.end('generateRangePolygons', `${groups.size} groups → ${polygonFeatures.length} polygons`)

  return result
}

export function invalidateRangeCache() {
  _cache = { key: null, result: null }
}
