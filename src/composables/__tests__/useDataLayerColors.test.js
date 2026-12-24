// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  buildClusterOutlineExpression, buildPointColorExpression, buildRangePointCirclePaint,
  buildSiteIconSize, figureBaseRadius, iconBorderWidth, mergeRadius, mergedPieNameExpression, mergedSizeFactorExpression,
  resolveSiteMarkerStyle, siteFeatureCollection, visibleSiteRadius,
} from '../useDataLayer'
import { resolveExportSiteStyling } from '../../utils/rExport'
import { getColoredShapeImageName } from '../../utils/shapes'

const style = { pointSize: 10, borderWidth: 2, borderColor: '#ffffff', fillOpacity: 0.4, borderOpacity: 0.8 }

// The few MapLibre expression operators the merged-pie name uses, evaluated for one marker's properties.
function evaluate(expression, properties) {
  if (!Array.isArray(expression)) return expression
  const [op, ...args] = expression
  const value = arg => evaluate(arg, properties)
  switch (op) {
    case 'get': return properties[args[0]]
    case 'concat': return args.map(value).join('')
    case 'case': return value(args[0]) ? value(args[1]) : value(args[2])
    case '>': return value(args[0]) > value(args[1])
    case '+': return args.map(value).reduce((sum, v) => sum + v, 0)
    case '*': return value(args[0]) * value(args[1])
    case '/': return value(args[0]) / value(args[1])
    case 'max': return Math.max(...args.map(value))
    case 'round': return Math.round(value(args[0]))
    default: throw Error(`operator ${op} not handled`)
  }
}

describe('range point color expressions', () => {
  const colorMap = { casabranca: '#111111', travella: '#222222' }
  const speciesColorMap = { 'Mechanitis polymnia': '#aabbcc' }
  const collapsedSpecies = ['Mechanitis polymnia']

  it('colours a collapsed species before checking subspecies', () => {
    expect(buildPointColorExpression({
      colorMap, colorAttribute: 'subspecies', speciesColorMap, collapsedSpecies,
    })).toEqual([
      'case',
      ['==', ['get', 'scientific_name'], 'Mechanitis polymnia'], '#aabbcc',
      ['match', ['get', 'subspecies'], 'casabranca', '#111111', 'travella', '#222222', '#6b7280'],
    ])
  })

  it('restores range point radii', () => {
    const paint = buildRangePointCirclePaint({
      radii: [[3, 1.5], [6, 2.5], [10, 4], [14, 6]],
      colorMap, colorAttribute: 'subspecies', speciesColorMap, collapsedSpecies,
      opacity: 0.5, strokeWidth: 0.5, strokeOpacity: 0.3,
    })
    expect(paint['circle-radius']).toEqual(['interpolate', ['linear'], ['zoom'], 3, 1.5, 6, 2.5, 10, 4, 14, 6])
    expect(paint['circle-color'][2]).toBe('#aabbcc')
    expect(paint['circle-opacity']).toBe(0.5)
  })
})

describe('site markers', () => {
  const site = {
    key: '-1.0000,-77.0000', coordinates: [-77, -1], individuals: 94, recordCount: 101,
    speciesCount: 2, sizeFactor: 2.18, fill: null, locality: 'Suchipakari', country: 'Ecuador',
  }

  it('writes one feature per site with size, sort order and optional icon', () => {
    const { features } = siteFeatureCollection([site], () => 'site-pie:x')
    expect(features).toHaveLength(1)
    expect(features[0].properties).toMatchObject({
      site_key: site.key, individuals: 94, record_count: 101, size_factor: 2.18,
      sort_key: -94, fill: '#6b7280', marker_icon: 'site-pie:x', collection_location: 'Suchipakari',
    })
    expect(siteFeatureCollection([site]).features[0].properties).not.toHaveProperty('marker_icon')
  })

  it('sizes icons to the same outer radius as circles', () => {
    const size = buildSiteIconSize(style)
    // At zoom 10 a size-1 site has radius 9 plus a 1 px half border: 10 / 16.
    const expression = size[size.indexOf(10) + 1]
    expect(expression).toEqual(['/', ['+', ['*', 9, ['get', 'size_factor']], 1], 16])
    expect(visibleSiteRadius(style, 10)).toBeCloseTo(10)
    expect(visibleSiteRadius(style, 10, 2)).toBeCloseTo(19)
    expect(visibleSiteRadius(style, 3)).toBeCloseTo(5.28)
  })

  it('uses distinct image signatures for independent opacity changes', () => {
    const original = getColoredShapeImageName('circle', '#aabbcc', '#ffffff', 2, 0.4, 0.8)
    expect(getColoredShapeImageName('circle', '#aabbcc', '#ffffff', 2, 0.5, 0.8)).not.toBe(original)
    expect(getColoredShapeImageName('circle', '#aabbcc', '#ffffff', 2, 0.4, 0.7)).not.toBe(original)
  })

  it('sizes cluster outlines by the individuals they contain', () => {
    expect(buildClusterOutlineExpression()).toEqual([
      'step', ['get', 'individuals'], 'cluster-outline-12',
      20, 'cluster-outline-16', 50, 'cluster-outline-20',
      100, 'cluster-outline-25', 500, 'cluster-outline-32',
    ])
  })

  it('names merged pies from quantized group counts and sizes them from summed individuals', () => {
    const name = mergedPieNameExpression('merged-pie:3:', 3)
    expect(name.slice(0, 2)).toEqual(['concat', 'merged-pie:3:'])
    // One count expression per group, separated by commas.
    expect(name.filter(part => part === ',')).toHaveLength(2)
    expect(JSON.stringify(name)).toContain('["get","g2"]')
    // Pie slices in 24ths of the merged records: 3 of 4 records -> 18, 1 of 4 -> 6, absent -> 0;
    // a group present with 1 of 100 records still gets one slice.
    expect(evaluate(name, { g0: 3, g1: 1, g2: 0 })).toBe('merged-pie:3:18,6,0')
    expect(evaluate(name, { g0: 99, g1: 1, g2: 0 })).toBe('merged-pie:3:24,1,0')
    expect(mergedSizeFactorExpression(false)).toBe(1)
    expect(mergedSizeFactorExpression(true)[1]).toBe(2.2)
  })

  it('resolves single-species site styling in useDataLayer and rExport regardless of record order', () => {
    const genusRec = { properties: { scientific_name: 'Epityches sp.', genus: 'Epityches', species: 'sp.', taxon_rank: 'GENUS' } }
    const familyRec = { properties: { scientific_name: 'Nymphalidae', genus: 'Unknown', species: '(family)', taxon_rank: 'FAMILY', tribe: null } }
    const legacyHrRec = { properties: { scientific_name: "Epityches d'Almeida, 1938", genus: 'Epityches', species: "d'Almeida,", curation_status: 'higher_rank_only' } }
    const spA = { properties: { scientific_name: 'Epityches eupompe', genus: 'Epityches', species: 'eupompe', taxon_rank: 'SPECIES' } }
    const spB = { properties: { scientific_name: 'Ithomia salapia', genus: 'Ithomia', species: 'salapia', taxon_rank: 'SPECIES' } }

    const borderColors = { 'Epityches eupompe': '#123456', 'Epityches sp.': '#ff0000' }
    const shapes = { 'Epityches eupompe': 'triangle', 'Epityches sp.': 'square' }
    const getGroupShape = sp => shapes[sp] || 'circle'

    const mixedSite = { speciesCount: 1, records: [genusRec, familyRec, spA] }
    const noSpeciesSite = { speciesCount: 0, records: [genusRec, familyRec, legacyHrRec] }
    const twoSpeciesSite = { speciesCount: 2, records: [spA, spB] }

    // useDataLayer marker style
    expect(resolveSiteMarkerStyle(mixedSite, {
      shapesEnabled: true, speciesBordersEnabled: true, speciesBorderColors: borderColors, getGroupShape, defaultBorderColor: '#ffffff',
    })).toEqual({ species: 'Epityches eupompe', stroke: '#123456', shape: 'triangle' })
    expect(resolveSiteMarkerStyle(noSpeciesSite, {
      shapesEnabled: true, speciesBordersEnabled: true, speciesBorderColors: borderColors, getGroupShape, defaultBorderColor: '#ffffff',
    })).toEqual({ species: null, stroke: '#ffffff', shape: 'circle' })
    expect(resolveSiteMarkerStyle(twoSpeciesSite, {
      shapesEnabled: true, speciesBordersEnabled: true, speciesBorderColors: borderColors, getGroupShape, defaultBorderColor: '#ffffff',
    })).toEqual({ species: null, stroke: '#ffffff', shape: 'circle' })

    // rExport site styling (identical rank-aware single-species behavior)
    const exportStyle = resolveExportSiteStyling({
      shapesEnabled: true,
      getGroupShape,
      speciesBorderColors: borderColors,
      shapeBorderColors: borderColors,
      defaultBorderColor: '#ffffff',
    })
    expect(exportStyle.shapeFor(mixedSite)).toBe('triangle')
    expect(exportStyle.strokeFor(mixedSite)).toBe('#123456')
    expect(exportStyle.shapeFor(noSpeciesSite)).toBe('circle')
    expect(exportStyle.strokeFor(noSpeciesSite)).toBe('#ffffff')
    expect(exportStyle.shapeFor(twoSpeciesSite)).toBe('circle')
    expect(exportStyle.strokeFor(twoSpeciesSite)).toBe('#ffffff')
  })
})

describe('figure markers on different screens', () => {
  // The same picture on a phone (374 px of paper) and a laptop (970 px): the zoom differs by the width ratio.
  const screens = [970, 374, 825].map(width => ({ scale: width / 970, shift: Math.log2(width / 970) }))

  it('gives a marker the same printed radius on every screen, never under 2.4 mm across', () => {
    const radius = zoom => screens.map(({ scale, shift }) => figureBaseRadius({
      ...style, pointSize: 10 * scale, borderWidth: 2 * scale, zoomShift: shift,
    }, zoom + shift, 1.9 * scale))
    for (const value of radius(2.6)) expect(value * 2 * 25.4 / 72).toBeGreaterThanOrEqual(2.4)
    for (const value of radius(8)) expect(value).toBeCloseTo(radius(8)[0], 6)
    expect(radius(8)[0]).toBeGreaterThan(radius(2.6)[0])
    expect(mergeRadius({ pointSize: 10 })).toBe(20)
  })

  it('draws a marker at the same share of the paper', () => {
    const shares = screens.map(({ scale, shift }) => visibleSiteRadius({
      ...style, pointSize: 10 * scale, borderWidth: 2 * scale, zoomShift: shift,
    }, 4 + shift) / scale)
    for (const share of shares) expect(share).toBeCloseTo(shares[0], 6)
    // The icon is scaled as a whole, so its border is the same drawing everywhere.
    for (const { scale } of screens) expect(iconBorderWidth({ borderWidth: 2 * scale, markerScale: scale })).toBeCloseTo(2, 9)
    expect(iconBorderWidth({ borderWidth: 2 })).toBe(2)
  })
})
