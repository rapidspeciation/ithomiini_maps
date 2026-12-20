// @vitest-environment node
import { describe, it, expect, vi } from 'vitest'
import { readClusterLeaves } from '../clusterLeaves'
import { PEAK_HEAT_WEIGHT, withHeatmapWeights } from '../heatmap'

describe('exact cluster membership', () => {
  it('uses the Promise API without a timeout or neighbouring-point approximation', async () => {
    const leaves = [{ properties: { collection_location: 'Suchipakari' } }]
    const source = { getClusterLeaves: vi.fn().mockResolvedValue(leaves) }
    expect(await readClusterLeaves(source, 17, 106)).toBe(leaves)
    expect(source.getClusterLeaves).toHaveBeenCalledWith(17, 106, 0)
  })
  it('does not invent membership when the source rejects a stale cluster', async () => {
    await expect(readClusterLeaves({ getClusterLeaves: () => Promise.reject(new Error('stale')) }, 17, 2)).rejects.toThrow('stale')
  })
})
describe('heatmap scaling', () => {
  const point = (x, y, extra = {}) => ({ geometry: { coordinates: [x, y] }, properties: extra })

  it('pre-aggregates stacked records and keeps single records visible via P95 normalization', () => {
    const stacked = Array.from({ length: 99 }, (_, i) => point(1, 2, { id: `S${i}` }))
    const weighted = withHeatmapWeights({ type: 'FeatureCollection', features: [...stacked, point(2, 3, { id: 'L1' })] })
    expect(weighted.features).toHaveLength(2)
    const busy = weighted.features.find(f => f.properties.individuals === 99)
    const lone = weighted.features.find(f => f.properties.individuals === 1)
    expect(busy.properties.heat_weight).toBeCloseTo(PEAK_HEAT_WEIGHT)
    expect(lone.properties.heat_weight).toBeGreaterThanOrEqual(0.28)
    expect(lone.properties.heat_weight).toBeLessThan(busy.properties.heat_weight)
  })

  it('handles empty collections and keeps site metadata', () => {
    expect(withHeatmapWeights({ type: 'FeatureCollection', features: [] }).features).toEqual([])
    const [feature] = withHeatmapWeights({ features: [{ geometry: { coordinates: [0, 0] }, properties: { id: 'a' } }] }).features
    expect(feature.properties.individuals).toBe(1)
    expect(feature.properties.heat_weight).toBeGreaterThanOrEqual(0.28)
  })

  it('groups nearby heatmap records using configurable gridKm', () => {
    // Two records 400 m apart collapse at 1 km grid but stay separate at gridKm=0
    const nearA = point(0.0001, 0.0001, { id: 'A' })
    const nearB = point(0.0037, 0.0001, { id: 'B' })
    const far = point(2, 3, { id: 'C' })
    const exact = withHeatmapWeights({ type: 'FeatureCollection', features: [nearA, nearB, far] }, { gridKm: 0 })
    const grid1 = withHeatmapWeights({ type: 'FeatureCollection', features: [nearA, nearB, far] }, { gridKm: 1 })
    expect(exact.features).toHaveLength(3)
    expect(grid1.features).toHaveLength(2)
    const merged = grid1.features.find(f => f.properties.individuals === 2)
    expect(merged.geometry.coordinates[0]).toBeCloseTo(0.0019, 5)
    expect(merged.geometry.coordinates[1]).toBeCloseTo(0.0001, 5)
  })
})

import { parseSharedMapView } from '../sharedMapView'
describe('shared camera', () => {
  it('restores geographic views and rejects invalid coordinates', () => {
    expect(parseSharedMapView('-77.7,-1.03,9')).toEqual({ center: [-77.7, -1.03], zoom: 9 })
    for (const value of [null, 'table', '999,1,9', '1,90,9', '1,2,99', '1,2,NaN']) expect(parseSharedMapView(value)).toBeNull()
  })
})
