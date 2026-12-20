// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { performance } from 'node:perf_hooks'
import {
  axialHexPolygonRing,
  axialToMercatorCenter,
  buildHexGrid,
  computeLogTicks,
  interpolateHexColor,
  lngLatToMercator,
  mercatorToAxial,
  mercatorToLngLat,
} from '../hexGrid'
import { generateHexBins, invalidateRangeCache } from '../rangePolygons'
import { HEX_GRID_RAMPS } from '../heatmap'

const pt = (lng, lat, properties = {}) => ({
  type: 'Feature',
  geometry: { type: 'Point', coordinates: [lng, lat] },
  properties,
})

describe('axial flat-top Web Mercator hex geometry', () => {
  it('round-trips lng/lat <-> Web Mercator accurately across Neotropical latitudes', () => {
    for (const [lng, lat] of [[-105, 25], [-78.5, 0], [-60, -5], [-43.2, -22.9], [-58.4, -34.6]]) {
      const [x, y] = lngLatToMercator(lng, lat)
      const [outLng, outLat] = mercatorToLngLat(x, y)
      expect(outLng).toBeCloseTo(lng, 6)
      expect(outLat).toBeCloseTo(lat, 6)
    }
  })

  it('maps hex centers back to exact integer axial coordinates and generates closed 7-vertex rings', () => {
    const sizeM = 50_000
    for (const [q, r] of [[0, 0], [-145, 72], [88, -110]]) {
      const [cx, cy] = axialToMercatorCenter(q, r, sizeM)
      expect(mercatorToAxial(cx, cy, sizeM)).toEqual([q, r])

      const ring = axialHexPolygonRing(q, r, sizeM)
      expect(ring).toHaveLength(7)
      expect(ring[6]).toEqual(ring[0])
    }
  })

  it('tiles neighboring flat-top hexes edge-to-edge with shared vertices', () => {
    const sizeM = 50_000
    const a = axialHexPolygonRing(10, -5, sizeM)
    const b = axialHexPolygonRing(11, -5, sizeM)
    // Edge (0 -> 1) of (q, r) coincides with reversed edge (4 -> 3) of (q+1, r)
    expect(a[0][0]).toBeCloseTo(b[4][0], 8)
    expect(a[0][1]).toBeCloseTo(b[4][1], 8)
    expect(a[1][0]).toBeCloseTo(b[3][0], 8)
    expect(a[1][1]).toBeCloseTo(b[3][1], 8)
  })
})

describe('buildHexGrid O(N) aggregation, metrics, and ticks', () => {
  it('returns empty FeatureCollection with zero metadata for empty input', () => {
    const res = buildHexGrid({ type: 'FeatureCollection', features: [] })
    expect(res.features).toEqual([])
    expect(res._maxCount).toBe(0)
    expect(res._ticks).toEqual([])
  })

  it('computes individuals, speciesCount, recordCount, topSpecies, and exact log-scale density', () => {
    const features = [
      // Cell A: 4 records, 3 unique individuals (ID1 duplicated), 2 species (Mechanitis polymnia x3, Ithomia salapia x1)
      pt(-77.6, -1.0, { id: 'ID1', scientific_name: 'Mechanitis polymnia' }),
      pt(-77.6, -1.0, { id: 'ID1', scientific_name: 'Mechanitis polymnia' }),
      pt(-77.601, -1.001, { id: 'ID2', scientific_name: 'Mechanitis polymnia' }),
      pt(-77.602, -1.001, { id: 'ID3', scientific_name: 'Ithomia salapia' }),
      // Cell B: 1 individual, 1 species
      pt(-70.0, -5.0, { id: 'ID4', scientific_name: 'Tithorea harmonia' }),
      // Cell C: 100 individuals of 1 species (max cell -> density = 1, Cell B = 1 -> density = 0)
      ...Array.from({ length: 100 }, (_, i) => pt(-60.0, -3.0, { id: `C_${i}`, scientific_name: 'Oleria onega' })),
      // Cell D: genus-only record (excluded when metric='species')
      pt(-50.0, -10.0, { id: 'G1', scientific_name: 'Ithomia', taxon_rank: 'GENUS' }),
    ]

    const byInd = buildHexGrid({ type: 'FeatureCollection', features }, { hexSizeKm: 50, metric: 'individuals' })
    expect(byInd.features).toHaveLength(4)
    expect(byInd._maxValue).toBe(100)
    expect(byInd._ticks).toEqual([1, 10, 100])

    const cellA = byInd.features.find(f => f.properties.recordCount === 4)
    const cellB = byInd.features.find(f => f.properties.topSpecies === 'Tithorea harmonia')
    const cellC = byInd.features.find(f => f.properties.individuals === 100)

    expect(cellA.properties).toMatchObject({
      individuals: 3,
      speciesCount: 2,
      recordCount: 4,
      topSpecies: 'Mechanitis polymnia',
      topSpeciesCount: 3,
      value: 3,
    })
    expect(cellB.properties.density).toBe(0)
    expect(cellC.properties.density).toBe(1)
    expect(cellA.properties.density).toBeCloseTo(Math.log(3) / Math.log(100), 6)

    const bySp = buildHexGrid({ type: 'FeatureCollection', features }, { hexSizeKm: 50, metric: 'species' })
    expect(bySp.features).toHaveLength(3) // Cell D excluded
    expect(bySp._maxValue).toBe(2)
    expect(bySp._ticks).toEqual([1, 2])

    // Verify hexSizeKm=50 corresponds to ~50 km corner-to-corner width (not 100 km)
    const ring = cellA.geometry.coordinates[0]
    const lngs = ring.map(p => p[0])
    const widthKm = (Math.max(...lngs) - Math.min(...lngs)) * 111.32 * Math.cos(-1.0 * Math.PI / 180)
    expect(widthKm).toBeGreaterThan(45)
    expect(widthKm).toBeLessThan(55)
  })

  it('computes exact log-scale ticks and interpolates ramp colors smoothly', () => {
    expect(computeLogTicks(0)).toEqual([])
    expect(computeLogTicks(1)).toEqual([1])
    expect(computeLogTicks(2)).toEqual([1, 2])
    expect(computeLogTicks(3)).toEqual([1, 2, 3])
    expect(computeLogTicks(4)).toEqual([1, 2, 4])
    expect(computeLogTicks(100)).toEqual([1, 10, 100])
    expect(computeLogTicks(1000)).toEqual([1, 32, 1000])

    const ramp = HEX_GRID_RAMPS.light
    expect(interpolateHexColor(0, ramp)).toBe(ramp[0])
    expect(interpolateHexColor(1, ramp)).toBe(ramp[5])
    expect(interpolateHexColor(0.5, ramp)).toMatch(/^#[0-9a-f]{6}$/)
  })

  it('keeps Ranges generateHexBins compatible and fast via the O(N) engine', () => {
    invalidateRangeCache()
    const features = [
      pt(-77.6, -1.0, { id: 'R1', scientific_name: 'Mechanitis polymnia' }),
      pt(-77.6, -1.0, { id: 'R2', scientific_name: 'Ithomia salapia' }),
      pt(-60.0, -5.0, { id: 'R3', scientific_name: 'Tithorea harmonia' }),
    ]
    const bins = generateHexBins({ type: 'FeatureCollection', features }, { hexSize: 50 })
    expect(bins.features).toHaveLength(2)
    expect(bins._maxCount).toBe(2)
    expect(bins.features.map(f => f.properties.count).sort((a, b) => a - b)).toEqual([1, 2])
  })

  it('bins 100k+ records quickly in O(N)', () => {
    const N = 100_000
    const species = ['Mechanitis polymnia', 'Ithomia salapia', 'Tithorea harmonia', 'Greta oto']
    const features = new Array(N)
    for (let i = 0; i < N; i++) {
      features[i] = pt(-80 + (i % 400) * 0.08, -15 + Math.floor(i / 400) * 0.08, {
        id: `P${i}`,
        scientific_name: species[i % species.length],
        taxon_rank: 'SPECIES',
      })
    }
    const t0 = performance.now()
    const res = buildHexGrid({ type: 'FeatureCollection', features }, { hexSizeKm: 50, metric: 'individuals' })
    const elapsedMs = performance.now() - t0
    expect(res.features.length).toBeGreaterThan(50)
    expect(res.features.reduce((sum, f) => sum + f.properties.recordCount, 0)).toBe(N)
    // Generous CI ceiling while proving O(N) (typically ~20-80ms in Vitest worker)
    expect(elapsedMs).toBeLessThan(1500)
  })
})
