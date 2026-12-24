// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { COMBINED_GROUP } from '../colorPlan'
import { buildFigurePies, figureRadiusPt, figureSlices, markerSizeTiers, MIN_FIGURE_RADIUS_PT, pagePies } from '../figurePies'

// Web Mercator on a page: 100 degrees of longitude are 250 pt wide.
const SCALE = 2.5
const mercator = lat => Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360)) * 180 / Math.PI
const project = ([lng, lat]) => ({ x: (lng + 100) * SCALE, y: -mercator(lat) * SCALE })
const unproject = ([x, y]) => ({ lng: x / SCALE - 100, lat: Math.atan(Math.sinh(-y / SCALE * Math.PI / 180)) * 180 / Math.PI })
const page = { project, unproject, radiusPt: MIN_FIGURE_RADIUS_PT }

const site = (key, lng, lat, counts) => ({ key, coordinates: [lng, lat],
  segments: Object.entries(counts).map(([group, count]) => ({ key: group, count })) })

/** Repeatable pseudo-random sites, clumped as real records are. */
function manySites(n) {
  let seed = 7
  const next = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  return Array.from({ length: n }, (_, i) => {
    const clump = Math.floor(next() * 25)
    const counts = { [`source${Math.floor(next() * 5)}`]: 1 + Math.floor(next() ** 4 * 900) }
    if (next() > 0.7) counts.source9 = 1 + Math.floor(next() * 20)
    return site(`site-${String(i).padStart(4, '0')}`, -85 + (clump % 5) * 11 + next() * 9, -25 + Math.floor(clump / 5) * 8 + next() * 7, counts)
  })
}
const totals = items => items.reduce((sum, counts) => {
  for (const [key, count] of Object.entries(counts)) sum[key] = (sum[key] || 0) + count
  return sum
}, {})

describe('figure pies', () => {
  const sites = manySites(1500)
  const pies = buildFigurePies(sites, page)

  it('keeps every record and every site, per colour group', () => {
    expect(pies.length).toBeGreaterThan(15)
    expect(pies.length).toBeLessThan(sites.length / 5)
    expect(totals(pies.map(pie => pie.counts))).toEqual(totals(sites.map(({ segments }) =>
      Object.fromEntries(segments.map(({ key, count }) => [key, count])))))
    for (const pie of pies) expect(pie.records).toBe(Object.values(pie.counts).reduce((sum, count) => sum + count, 0))
    expect(pies.flatMap(pie => pie.siteKeys).sort()).toEqual(sites.map(({ key }) => key).sort())
    expect(new Set(pies.map(pie => pie.id)).size).toBe(pies.length)
  })

  it('leaves at least 0.8 pt between the outer edges of any two markers', () => {
    for (const [i, a] of pies.entries()) {
      for (const b of pies.slice(i + 1)) expect(Math.hypot(a.x - b.x, a.y - b.y) - a.rPt - b.rPt).toBeGreaterThanOrEqual(0.8)
    }
  })

  it('gives the same markers whatever the order of the sites', () => {
    const shuffled = [...sites].sort((a, b) => (a.key.split('').reverse().join('') < b.key.split('').reverse().join('') ? -1 : 1))
    expect(shuffled.map(({ key }) => key)).not.toEqual(sites.map(({ key }) => key))
    expect(buildFigurePies(shuffled, page)).toEqual(pies)
  })

  it('places a merged marker at the mean of its sites and keeps a single one where it is', () => {
    const [merged, alone] = buildFigurePies([site('b', -60.4, 0, { gbif: 1 }), site('a', -60, 0, { gbif: 500 }), site('c', -40, 5, { gbif: 1 })], page)
    expect(merged).toMatchObject({ siteKeys: ['a', 'b'], records: 501 })
    // Weighted by sites, not by records.
    expect(merged.lng).toBeCloseTo(-60.2, 9)
    expect(alone).toMatchObject({ siteKeys: ['c'], lng: -40, lat: 5 })
  })

  it('sizes single and merged sites with one rule, capped at 2.2 from about 2,700 records', () => {
    expect(figureRadiusPt(1)).toBe(MIN_FIGURE_RADIUS_PT)
    // 2.4 mm across at least.
    expect(2 * MIN_FIGURE_RADIUS_PT * 25.4 / 72).toBeGreaterThanOrEqual(2.4)
    expect(figureRadiusPt(100, 1)).toBeCloseTo(1.7)
    expect(figureRadiusPt(2600, 1)).toBeLessThan(2.2)
    for (const records of [2700, 2e6]) expect(figureRadiusPt(records, 1)).toBe(2.2)
    const [single] = buildFigurePies([site('a', 0, 0, { gbif: 5000 })], page)
    const [merged] = buildFigurePies([site('a', 0, 0, { gbif: 2500 }), site('b', 0.1, 0, { gbif: 2500 })], page)
    expect(single.rPt).toBe(MIN_FIGURE_RADIUS_PT * 2.2)
    expect(merged.rPt).toBe(single.rPt)
  })

  it('joins sites on both sides of the antimeridian', () => {
    for (const centerLng of [null, 179]) {
      const [pie, ...rest] = buildFigurePies([site('east', 179.9, -17, { gbif: 1 }), site('west', -179.9, -17, { gbif: 1 })], { ...page, centerLng })
      expect(rest).toEqual([])
      expect(Math.abs(pie.lng)).toBeCloseTo(180, 6)
    }
  })

  const sources = ['iNaturalist', 'Other GBIF', 'UNAM', 'Doré', 'Meier'].map((label, i) => ({ key: label, label, color: `#00000${i}` }))

  it('draws one source as a whole circle', () => {
    expect(figureSlices({ UNAM: 12 }, sources)).toEqual([{ key: 'UNAM', label: 'UNAM', color: '#000002', count: 12, fraction: 1 }])
  })

  it('draws up to four sources at their exact shares in legend order, and combines the rest', () => {
    const slices = figureSlices({ Meier: 7, Doré: 150, UNAM: 133, 'Other GBIF': 210, iNaturalist: 500 }, sources)
    expect(slices.map(({ label, count }) => [label, count])).toEqual([
      ['iNaturalist', 500], ['Other GBIF', 210], ['UNAM', 133], ['Doré', 150], [COMBINED_GROUP.label, 7]])
    expect(slices.map(({ fraction }) => fraction)).toEqual([0.5, 0.21, 0.133, 0.15, 0.007])
    expect(slices.at(-1).color).toBe('#A89F94')
    // Exactly 10% keeps its own slice; just under does not.
    expect(figureSlices({ iNaturalist: 90, UNAM: 10 }, sources).map(({ key }) => key)).toEqual(['iNaturalist', 'UNAM'])
    expect(figureSlices({ iNaturalist: 91, UNAM: 9 }, sources).map(({ key }) => key)).toEqual(['iNaturalist', 'combined'])
    // Five sources over 10%: the four largest stay.
    expect(figureSlices({ iNaturalist: 30, 'Other GBIF': 25, UNAM: 20, Doré: 13, Meier: 12 }, sources).map(({ count }) => count)).toEqual([30, 25, 20, 13, 12])
  })

  it('lists marker sizes up to the largest marker on the page', () => {
    const drawn = [{ x: 5, y: 5, rPt: 5, records: 1200 }, { x: 900, y: 5, rPt: 7, records: 90000 }]
    const onPage = pagePies(drawn, { width: 200, height: 100 })
    expect(onPage).toHaveLength(1)
    expect(markerSizeTiers(onPage, figureRadiusPt).map(({ label }) => label)).toEqual(['10', '100', '1,000'])
    expect(markerSizeTiers(drawn, figureRadiusPt).at(-1)).toEqual({ records: 2700, label: '2,700+', rPt: MIN_FIGURE_RADIUS_PT * 2.2 })
  })
})
