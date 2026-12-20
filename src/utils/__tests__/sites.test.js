// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { haversineDistance } from '../clusterStats'
import { OTHER_COLOR, planColors } from '../colorPlan'
import {
  DEFAULT_SITE_GRID_KM,
  foldMinorSegments,
  groupRecordsBySite,
  markerSizeFactor,
  MERGED_SIZE_CAP,
  mergeSiteSummaries,
  normalizeSiteGridKm,
  parseSiteGridParam,
  pieSignature,
  SITE_GRID_OPTIONS,
  siteGridLabelFor,
  siteGridParamFor,
  siteKeyFor,
  summarizeSites,
} from '../sites'

const record = (id, lng, lat, extra = {}) => ({
  type: 'Feature', geometry: { type: 'Point', coordinates: [lng, lat] },
  properties: { id, scientific_name: 'Mechanitis polymnia', subspecies: 'casabranca', collection_location: 'Mindo', country: 'Ecuador', ...extra },
})

describe('sites', () => {
  it('groups records within the popup coordinate tolerance into one site', () => {
    const sites = groupRecordsBySite([
      record('a', -78.77001, -0.05), record('b', -78.77004, -0.05), record('c', -77, -1),
      { type: 'Feature', geometry: { type: 'Point', coordinates: [NaN, 1] }, properties: {} },
    ])
    expect([...sites.keys()]).toEqual([siteKeyFor([-78.77001, -0.05]), siteKeyFor([-77, -1])])
    expect(sites.get(siteKeyFor([-78.77, -0.05])).records.map(r => r.properties.id)).toEqual(['a', 'b'])
  })

  it('grows markers with the logarithm of individuals and caps them', () => {
    expect(markerSizeFactor(1)).toBe(1)
    expect(markerSizeFactor(10)).toBeCloseTo(1.35)
    expect(markerSizeFactor(100)).toBeCloseTo(1.7)
    expect(markerSizeFactor(683)).toBe(1.8)
  })

  it('summarises individuals, species and legend-ordered pie segments', () => {
    const features = [
      record('a', -78, -1, { subspecies: 'casabranca' }),
      record('a', -78, -1, { subspecies: 'casabranca' }), // duplicate record of one individual
      record('b', -78, -1, { subspecies: 'veritabilis', scientific_name: 'Ithomia salapia' }),
      record('c', -77, -2, { subspecies: 'veritabilis', scientific_name: 'Ithomia salapia' }),
    ]
    const plan = planColors(features, { attribute: 'subspecies' })
    const { sites } = summarizeSites(groupRecordsBySite(features), { plan })
    const mixed = sites.find(site => site.recordCount === 3)
    expect(mixed).toMatchObject({ individuals: 2, speciesCount: 2, locality: 'Mindo', country: 'Ecuador', fill: null })
    expect(mixed.segments.map(segment => [segment.label, segment.count])).toEqual([['casabranca', 2], ['veritabilis', 1]])
    expect(sites.find(site => site.recordCount === 1).fill).toBe(plan.colorForRecord({ subspecies: 'veritabilis' }))
  })

  it('can keep equal marker sizes', () => {
    const features = [record('a', -78, -1), record('b', -78, -1), record('c', -77, -2)]
    const plan = planColors(features, { attribute: 'subspecies' })
    const { sites } = summarizeSites(groupRecordsBySite(features), { plan, sizeByIndividuals: false })
    expect(sites.map(site => [site.individuals, site.sizeFactor])).toEqual([[2, 1], [1, 1]])
  })

  it('greys sites whose records are all outside the coloured groups', () => {
    const plan = { groups: [], groupForRecord: () => ({ key: 'other', label: 'Other', color: OTHER_COLOR }) }
    const { sites } = summarizeSites(groupRecordsBySite([record('a', 0, 0)]), { plan })
    expect(sites[0].fill).toBe(OTHER_COLOR)
  })

  it('folds small and surplus slices into grey Other', () => {
    const segment = (key, color, count) => ({ key, label: key, color, count })
    const folded = foldMinorSegments([
      segment('a', '#111111', 50), segment('b', '#222222', 5), segment('other', OTHER_COLOR, 45),
    ])
    expect(folded.map(({ key, count }) => [key, count])).toEqual([['a', 50], ['other', 50]])
    expect(folded[1].fraction).toBeCloseTo(0.5)
    const many = foldMinorSegments(['a', 'b', 'c', 'd', 'e', 'f'].map((key, index) => segment(key, `#00000${index}`, 20 - index)))
    expect(many.map(item => item.key)).toEqual(['a', 'b', 'c', 'd', 'other'])
    expect(many.at(-1).count).toBe(15 + 16)
  })

  it('merges nearby sites into one marker with summed individuals and segments', () => {
    const features = [
      record('a', -78, -1, { subspecies: 'casabranca' }),
      record('b', -78.02, -1, { subspecies: 'veritabilis', scientific_name: 'Ithomia salapia', collection_location: 'Tena' }),
      record('c', -78.02, -1, { subspecies: 'veritabilis', scientific_name: 'Ithomia salapia', collection_location: 'Tena' }),
    ]
    const plan = planColors(features, { attribute: 'subspecies' })
    const { sites } = summarizeSites(groupRecordsBySite(features), { plan })
    const order = new Map(plan.groups.map((group, index) => [group.key, index]))
    const merged = mergeSiteSummaries(sites, [-78.01, -1], { order })
    expect(merged).toMatchObject({ individuals: 3, recordCount: 3, speciesCount: 2, siteCount: 2, locality: 'Tena', fill: null })
    expect(merged.segments.map(item => [item.label, item.count])).toEqual([['veritabilis', 2], ['casabranca', 1]])
    expect(merged.sizeFactor).toBeCloseTo(markerSizeFactor(3, MERGED_SIZE_CAP))
    expect(markerSizeFactor(5000, MERGED_SIZE_CAP)).toBe(2.2)
  })

  it('quantizes pie compositions so similar sites share an image', () => {
    const a = pieSignature([{ color: '#111111', fraction: 0.5 }, { color: '#222222', fraction: 0.5 }])
    const b = pieSignature([{ color: '#111111', fraction: 0.51 }, { color: '#222222', fraction: 0.49 }])
    expect(a).toBe(b)
    expect(pieSignature([{ color: '#111111', fraction: 0.001 }])).toBe('#111111:1')
  })

  it('excludes genus-only, higher-rank and legacy higher_rank_only rows from speciesCount while keeping all observations', () => {
    const features = [
      record('sp-1', -78, -1, { scientific_name: 'Epityches eupompe', genus: 'Epityches', species: 'eupompe', taxon_rank: 'SPECIES' }),
      record('gen-1', -78, -1, { scientific_name: 'Epityches sp.', genus: 'Epityches', species: 'sp.', taxon_rank: 'GENUS', subspecies: null }),
      record('fam-1', -78, -1, { scientific_name: 'Nymphalidae', genus: 'Unknown', species: '(family)', taxon_rank: 'FAMILY', tribe: null, subspecies: null }),
      record('leg-1', -78, -1, { scientific_name: "Epityches d'Almeida, 1938", genus: 'Epityches', species: "d'Almeida,", curation_status: 'higher_rank_only', subspecies: null }),
      record('ord-1', -78.02, -1, { scientific_name: 'Lepidoptera', genus: 'Unknown', species: 'sp.', taxon_rank: 'ORDER', family: null, tribe: null, subspecies: null }),
    ]
    const plan = planColors(features, { attribute: 'species' })
    const { sites } = summarizeSites(groupRecordsBySite(features), { plan })
    const mixed = sites.find(site => site.recordCount === 4)
    const orderOnly = sites.find(site => site.recordCount === 1)

    expect(mixed).toMatchObject({ individuals: 4, recordCount: 4, speciesCount: 1 })
    expect(orderOnly).toMatchObject({ individuals: 1, recordCount: 1, speciesCount: 0 })

    const merged = mergeSiteSummaries(sites, [-78.01, -1])
    expect(merged).toMatchObject({ individuals: 5, recordCount: 5, speciesCount: 1, siteCount: 2 })
    expect(merged.records).toHaveLength(5)
  })

  it('exports configurable grid presets with 1 km default and parses/normalizes tokens cleanly', () => {
    expect(DEFAULT_SITE_GRID_KM).toBe(1)
    expect(SITE_GRID_OPTIONS.map(o => [o.value, o.label, o.param])).toEqual([
      [0, 'Exact', 'exact'],
      [1, '1 km', '1'],
      [2.5, '2.5 km', '2.5'],
      [10, '10 km', '10'],
    ])
    expect(parseSiteGridParam('exact')).toBe(0)
    expect(parseSiteGridParam('1')).toBe(1)
    expect(parseSiteGridParam('2.5')).toBe(2.5)
    expect(parseSiteGridParam('10')).toBe(10)
    expect(parseSiteGridParam('5')).toBe(null)
    expect(parseSiteGridParam('')).toBe(null)
    expect(normalizeSiteGridKm(0)).toBe(0)
    expect(normalizeSiteGridKm(2.5)).toBe(2.5)
    expect(normalizeSiteGridKm('exact')).toBe(0)
    expect(normalizeSiteGridKm(null)).toBe(1)
    expect(normalizeSiteGridKm(999)).toBe(1)
    expect(siteGridParamFor(0)).toBe('exact')
    expect(siteGridParamFor(2.5)).toBe('2.5')
    expect(siteGridLabelFor(1)).toBe('1 km')
    expect(siteGridLabelFor(10)).toBe('10 km')
  })

  it('bins records across Exact (0), 1 km, 2.5 km, and 10 km grids', () => {
    // Points spaced along the equator: 0 m, 400 m, 1.8 km, 6.0 km from origin.
    const f0 = record('p0', 0.0001, 0.0001)
    const f400m = record('p400m', 0.0037, 0.0001) // ~400 m east
    const f1800m = record('p1800m', 0.0163, 0.0001) // ~1.8 km east
    const f6000m = record('p6000m', 0.0540, 0.0001) // ~6.0 km east
    const all = [f0, f400m, f1800m, f6000m]

    // Exact (0): 5-decimal key (~1.1 m) keeps all 4 distinct, normalizes -0.00000
    expect(siteKeyFor([0, 0], 0)).toBe('exact:0.00000,0.00000')
    expect(siteKeyFor([-1e-8, -1e-8], 0)).toBe('exact:0.00000,0.00000')
    expect(groupRecordsBySite(all, { gridKm: 0 }).size).toBe(4)

    // 1 km (default): p0 + p400m collapse into 1 cell; p1800m and p6000m stay distinct -> 3 cells
    expect(groupRecordsBySite(all).size).toBe(3)
    expect(groupRecordsBySite(all, { gridKm: 1 }).size).toBe(3)

    // 2.5 km: p0 + p400m + p1800m collapse into 1 cell; p6000m distinct -> 2 cells
    expect(groupRecordsBySite(all, { gridKm: 2.5 }).size).toBe(2)

    // 10 km: all 4 within 6 km collapse into 1 cell
    expect(groupRecordsBySite(all, { gridKm: 10 }).size).toBe(1)
  })

  it('applies cos(lat) longitudinal scaling so 1 km cells have ~1 km east-west width at 0° and 30° S', () => {
    const measureCellWidthKm = (lat, gridKm) => {
      const startKey = siteKeyFor([0.00001, lat], gridKm)
      let lng = 0.00001
      // Step in tiny increments to find the east boundary of the cell.
      while (siteKeyFor([lng, lat], gridKm) === startKey && lng < 1) {
        lng += 0.00005
      }
      return haversineDistance(lat, 0.00001, lat, lng)
    }

    const widthEquator = measureCellWidthKm(0, 1)
    const widthSouth30 = measureCellWidthKm(-30, 1)
    expect(widthEquator).toBeGreaterThan(0.98)
    expect(widthEquator).toBeLessThan(1.02)
    expect(widthSouth30).toBeGreaterThan(0.98)
    expect(widthSouth30).toBeLessThan(1.02)

    // Two points separated by 0.0095° longitude (~1.06 km at 0°, ~0.91 km at 30° S):
    // must be in different 1 km cells at 0° (cell width ~0.00898°),
    // yet share one 1 km cell at 30° S (cell width ~0.01037°).
    expect(siteKeyFor([0.0001, 0.001], 1)).not.toBe(siteKeyFor([0.0096, 0.001], 1))
    expect(siteKeyFor([0.0001, -30.001], 1)).toBe(siteKeyFor([0.0096, -30.001], 1))
  })

  it('places grouped site markers at the order-independent arithmetic centroid with spreadKm', () => {
    const a = record('a', 0.001, 0.001)
    const b = record('b', 0.005, 0.003)
    const c = record('c', 0.003, 0.005)

    const forward = [...groupRecordsBySite([a, b, c], { gridKm: 1 }).values()][0]
    const reverse = [...groupRecordsBySite([c, b, a], { gridKm: 1 }).values()][0]
    const permuted = [...groupRecordsBySite([b, c, a], { gridKm: 1 }).values()][0]

    expect(forward.coordinates[0]).toBeCloseTo(0.003, 12)
    expect(forward.coordinates[1]).toBeCloseTo(0.003, 12)
    expect(reverse.coordinates[0]).toBeCloseTo(forward.coordinates[0], 12)
    expect(reverse.coordinates[1]).toBeCloseTo(forward.coordinates[1], 12)
    expect(permuted.coordinates[0]).toBeCloseTo(forward.coordinates[0], 12)
    expect(permuted.coordinates[1]).toBeCloseTo(forward.coordinates[1], 12)

    const expectedSpread = haversineDistance(0.003, 0.003, 0.001, 0.001)
    expect(forward.spreadKm).toBeCloseTo(expectedSpread, 6)
    expect(forward.spreadKm).toBeGreaterThan(0.2)

    // Single-record and single-coordinate sites preserve exact coordinates and spreadKm === 0.
    const single = [...groupRecordsBySite([record('only', -78.1234567, -1.2345678)], { gridKm: 1 }).values()][0]
    expect(single.coordinates).toEqual([-78.1234567, -1.2345678])
    expect(single.spreadKm).toBe(0)

    const stacked = [...groupRecordsBySite([
      record('s1', -78.77, -0.05),
      record('s2', -78.77, -0.05),
      record('s3', -78.77, -0.05),
    ], { gridKm: 1 }).values()][0]
    expect(stacked.coordinates).toEqual([-78.77, -0.05])
    expect(stacked.spreadKm).toBe(0)

    // summarizeSites propagates spreadKm to site summaries.
    const plan = planColors([a, b, c], { attribute: 'subspecies' })
    const { sites } = summarizeSites(groupRecordsBySite([a, b, c], { gridKm: 1 }), { plan })
    expect(sites[0].spreadKm).toBeCloseTo(expectedSpread, 6)
  })
})
