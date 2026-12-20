// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  buildHeatmapIntensityExpression,
  buildHeatmapOpacityExpression,
  buildHeatmapRadiusExpression,
  DEFAULT_HEATMAP_SETTINGS,
  HEATMAP_RAMPS,
  HEX_GRID_RAMPS,
  MIN_HEAT_WEIGHT,
  normalizeHeatmapSettings,
  P95_FLOOR_COUNT,
  PEAK_HEAT_WEIGHT,
  percentile,
  resolveHeatmapRamp,
  resolveHexRamp,
  withHeatmapWeights,
} from '../heatmap'

const pt = (lng, lat, properties = {}) => ({
  type: 'Feature',
  geometry: { type: 'Point', coordinates: [lng, lat] },
  properties,
})

describe('heatmap P95 normalization & site pre-aggregation', () => {
  it('handles empty collections cleanly', () => {
    const res = withHeatmapWeights({ type: 'FeatureCollection', features: [] })
    expect(res.features).toEqual([])
    expect(res._stats.siteCount).toBe(0)
  })

  it('pre-aggregates nearby records by siteGridKm and places markers at arithmetic centroid', () => {
    // Two records ~400 m apart collapse at 1 km grid but stay separate at gridKm=0 (Exact)
    const a = pt(0.0001, 0.0001, { id: 'A1', scientific_name: 'Mechanitis polymnia' })
    const b = pt(0.0037, 0.0001, { id: 'A2', scientific_name: 'Ithomia salapia' })
    const far = pt(2, 3, { id: 'B1', scientific_name: 'Mechanitis polymnia' })

    const exact = withHeatmapWeights({ type: 'FeatureCollection', features: [a, b, far] }, { gridKm: 0 })
    const grid1 = withHeatmapWeights({ type: 'FeatureCollection', features: [a, b, far] }, { gridKm: 1 })

    expect(exact.features).toHaveLength(3)
    expect(grid1.features).toHaveLength(2)

    const merged = grid1.features.find(f => f.properties.record_count === 2)
    expect(merged).toBeDefined()
    expect(merged.geometry.coordinates[0]).toBeCloseTo(0.0019, 5)
    expect(merged.geometry.coordinates[1]).toBeCloseTo(0.0001, 5)
    expect(merged.properties.individuals).toBe(2)
    expect(merged.properties.species_count).toBe(2)
  })

  it('uses P95 normalization with log1p(5) floor so extreme hotspots never crush single-record sites', () => {
    // 25 normal sites (1-4 individuals) + 1 extreme hotspot (4,000 individuals)
    const features = []
    for (let i = 0; i < 25; i++) {
      const n = (i % 4) + 1
      for (let j = 0; j < n; j++) {
        features.push(pt(-78 + i * 0.5, -1, { id: `S${i}_${j}`, scientific_name: 'Mechanitis polymnia' }))
      }
    }
    for (let k = 0; k < 4000; k++) {
      features.push(pt(-60, -5, { id: `HOT_${k}`, scientific_name: 'Mechanitis polymnia' }))
    }

    const res = withHeatmapWeights({ type: 'FeatureCollection', features }, { gridKm: 1 })
    expect(res.features).toHaveLength(26)

    const loneSite = res.features.find(f => f.properties.individuals === 1)
    const hotSite = res.features.find(f => f.properties.individuals === 4000)

    expect(hotSite.properties.heat_weight).toBeCloseTo(PEAK_HEAT_WEIGHT, 5)
    // Because P95 ignores the single 4000-record outlier, a 1-record site stays bright (well above MIN_HEAT_WEIGHT)
    expect(loneSite.properties.heat_weight).toBeGreaterThan(0.55)
    expect(loneSite.properties.heat_weight).toBeLessThan(hotSite.properties.heat_weight)
  })

  it('enforces the visible minimum weight floor (>= 0.28) even when P95 is huge', () => {
    const features = [pt(-78, 0, { id: 'LONE' })]
    // 20 mega-sites with 50,000 unkeyed records would make log1p(1)/log1p(50000) * 2.5 ≈ 0.16 without the floor
    for (let s = 1; s <= 20; s++) {
      for (let k = 0; k < 500; k++) {
        features.push(pt(-78 + s, 0, { id: `M${s}_${k}` }))
      }
    }
    const res = withHeatmapWeights({ type: 'FeatureCollection', features }, { gridKm: 1 })
    const lone = res.features.find(f => f.properties.individuals === 1)
    expect(lone.properties.heat_weight).toBeGreaterThanOrEqual(MIN_HEAT_WEIGHT)
    expect(MIN_HEAT_WEIGHT).toBeGreaterThanOrEqual(0.28)
  })

  it('prevents sparse single-record datasets from saturating via the log1p(5) floor', () => {
    const features = [pt(-78, 0, { id: 'A' }), pt(-77, 0, { id: 'B' })]
    const res = withHeatmapWeights({ type: 'FeatureCollection', features }, { gridKm: 1 })
    expect(res._stats.denomLog).toBeCloseTo(Math.log1p(P95_FLOOR_COUNT), 6)
    const expectedWeight = (Math.log1p(1) / Math.log1p(P95_FLOOR_COUNT)) * PEAK_HEAT_WEIGHT
    expect(res.features[0].properties.heat_weight).toBeCloseTo(expectedWeight, 5)
    expect(res.features[0].properties.heat_weight).toBeLessThan(PEAK_HEAT_WEIGHT)
  })

  it('deduplicates individuals by specimen id and supports species richness metric', () => {
    const features = [
      // Site 1: 3 records of the same individual (1 individual, 1 species)
      pt(-78, -1, { id: 'CAM001', scientific_name: 'Mechanitis polymnia' }),
      pt(-78, -1, { id: 'CAM001', scientific_name: 'Mechanitis polymnia' }),
      pt(-78, -1, { id: 'CAM001', scientific_name: 'Mechanitis polymnia' }),
      // Site 2: 3 distinct species (3 individuals, 3 species)
      pt(-76, -1, { id: 'CAM002', scientific_name: 'Mechanitis polymnia' }),
      pt(-76, -1, { id: 'CAM003', scientific_name: 'Ithomia salapia' }),
      pt(-76, -1, { id: 'CAM004', scientific_name: 'Tithorea harmonia' }),
      // Site 3: genus-only record (1 individual, 0 species)
      pt(-74, -1, { id: 'CAM005', scientific_name: 'Ithomia', taxon_rank: 'GENUS' }),
    ]

    const byInd = withHeatmapWeights({ type: 'FeatureCollection', features }, { gridKm: 1, metric: 'individuals' })
    expect(byInd.features).toHaveLength(3)
    const site1Ind = byInd.features.find(f => Math.abs(f.geometry.coordinates[0] + 78) < 0.01)
    expect(site1Ind.properties.individuals).toBe(1)
    expect(site1Ind.properties.record_count).toBe(3)

    const bySp = withHeatmapWeights({ type: 'FeatureCollection', features }, { gridKm: 1, metric: 'species' })
    // Genus-only site excluded in species richness mode
    expect(bySp.features).toHaveLength(2)
    const site2Sp = bySp.features.find(f => Math.abs(f.geometry.coordinates[0] + 76) < 0.01)
    const site1Sp = bySp.features.find(f => Math.abs(f.geometry.coordinates[0] + 78) < 0.01)
    expect(site2Sp.properties.metric_value).toBe(3)
    expect(site1Sp.properties.metric_value).toBe(1)
    expect(site2Sp.properties.heat_weight).toBeGreaterThan(site1Sp.properties.heat_weight)
  })

  it('returns plain MapLibre-worker-serializable GeoJSON with no Map/Set properties while populating sitesOut', () => {
    const sitesOut = new Map()
    const res = withHeatmapWeights(
      { type: 'FeatureCollection', features: [pt(-78, -1, { id: 'CAM001', scientific_name: 'Mechanitis polymnia' })] },
      { gridKm: 1, sitesOut }
    )
    for (const val of Object.values(res)) {
      expect(val instanceof Map).toBe(false)
      expect(val instanceof Set).toBe(false)
    }
    expect(sitesOut.size).toBe(1)
    expect(() => structuredClone(res)).not.toThrow()
  })
})

describe('heatmap expressions, palettes, and settings normalization', () => {
  it('builds zoom-adaptive radius, intensity, and opacity expressions', () => {
    const rad = buildHeatmapRadiusExpression(28)
    expect(rad.slice(0, 3)).toEqual(['interpolate', ['exponential', 1.4], ['zoom']])
    expect(rad[4]).toBe(Math.round(28 * 0.45)) // z=3
    expect(rad[8]).toBe(28)                     // z=10
    expect(rad[10]).toBe(Math.round(28 * 1.45)) // z=14

    const inten = buildHeatmapIntensityExpression(1)
    expect(inten).toEqual(['interpolate', ['linear'], ['zoom'], 3, 0.45, 8, 0.9, 13, 1.6])

    expect(buildHeatmapOpacityExpression(0.8, true)).toEqual(['interpolate', ['linear'], ['zoom'], 12, 0.8, 15, 0])
    expect(buildHeatmapOpacityExpression(0.8, false)).toBe(0.8)
  })

  it('resolves YlOrRd light, Inferno dark, and Viridis ramps', () => {
    expect(resolveHeatmapRamp('auto', false)).toBe(HEATMAP_RAMPS.light)
    expect(resolveHeatmapRamp('auto', true)).toBe(HEATMAP_RAMPS.dark)
    expect(resolveHeatmapRamp('viridis', false)).toBe(HEATMAP_RAMPS.viridisLight)
    expect(resolveHeatmapRamp('viridis', true)).toBe(HEATMAP_RAMPS.viridisDark)

    expect(resolveHexRamp('auto', false)).toBe(HEX_GRID_RAMPS.light)
    expect(resolveHexRamp('auto', true)).toBe(HEX_GRID_RAMPS.dark)
    expect(resolveHexRamp('viridis', false)).toBe(HEX_GRID_RAMPS.viridisLight)
    expect(resolveHexRamp('viridis', true)).toBe(HEX_GRID_RAMPS.viridisDark)
  })

  it('normalizes settings and migrates untouched legacy defaults', () => {
    expect(normalizeHeatmapSettings()).toEqual(DEFAULT_HEATMAP_SETTINGS)
    const migrated = normalizeHeatmapSettings({ radius: 40, intensity: 1, opacity: 0.7 })
    expect(migrated.radius).toBe(28)
    expect(migrated.opacity).toBe(0.8)
    expect(migrated.style).toBe('kde')

    const clamped = normalizeHeatmapSettings({ style: 'bogus', metric: 'foo', palette: 'bar', radius: 999, hexSize: 5 })
    expect(clamped).toMatchObject({ style: 'kde', metric: 'individuals', palette: 'auto', radius: 60, hexSize: 10 })
  })

  it('computes exact linear-interpolated percentiles', () => {
    expect(percentile([], 0.95)).toBe(0)
    expect(percentile([7], 0.95)).toBe(7)
    expect(percentile([0, 10], 0.95)).toBeCloseTo(9.5, 6)
  })
})
