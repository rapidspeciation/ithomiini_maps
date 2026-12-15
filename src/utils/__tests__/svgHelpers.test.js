import { describe, expect, it } from 'vitest'
import {
  arcPath,
  escapeXml,
  multiPolygonPath,
  outwardStrokeRadius,
  parseCssColor,
  pieWedgePath,
  polygonPath,
  polylinePath,
  round2,
  round8,
  shapeSvgPath,
  stackedHaloText,
} from '../svgHelpers'

describe('svgHelpers', () => {
  it('rounds coordinates cleanly and normalizes -0 / NaN', () => {
    expect(round2(12.3456)).toBe(12.35)
    expect(round2(-0.0001)).toBe(0)
    expect(Object.is(round2(-0.0001), -0)).toBe(false)
    expect(round2(NaN)).toBe(0)
    expect(round8(Math.cos(25 * Math.PI / 180))).toBe(0.90630779)
    expect(Object.is(round8(-1e-12), -0)).toBe(false)
  })

  it('escapes XML special characters', () => {
    expect(escapeXml(`Tithorea & <"harmonia"> 'Ecuador'`)).toBe(
      'Tithorea &amp; &lt;&quot;harmonia&quot;&gt; &apos;Ecuador&apos;'
    )
  })

  it('parses every supported CSS color format into #rrggbb + numeric opacity', () => {
    expect(parseCssColor('#abc')).toEqual({ hex: '#aabbcc', opacity: 1 })
    expect(parseCssColor('#abc8')).toEqual({ hex: '#aabbcc', opacity: 0.533 })
    expect(parseCssColor('#1F2933')).toEqual({ hex: '#1f2933', opacity: 1 })
    expect(parseCssColor('#1f293380')).toEqual({ hex: '#1f2933', opacity: 0.502 })
    expect(parseCssColor('rgb(17, 24, 39)')).toEqual({ hex: '#111827', opacity: 1 })
    expect(parseCssColor('rgba(255, 255, 255, 0.75)')).toEqual({ hex: '#ffffff', opacity: 0.75 })
    expect(parseCssColor('rgb(17 24 39 / 80%)')).toEqual({ hex: '#111827', opacity: 0.8 })
    expect(parseCssColor('rgb(100% 0% 50% / 0.5)')).toEqual({ hex: '#ff0080', opacity: 0.5 })
    expect(parseCssColor('transparent')).toEqual({ hex: '#000000', opacity: 0 })
    expect(parseCssColor('var(--color-accent)', '#0072B2')).toEqual({ hex: '#0072b2', opacity: 1 })
  })

  it('computes MapLibre outward circle-stroke offset radius r + sw / 2', () => {
    expect(outwardStrokeRadius(12, 1.5)).toBe(12.75)
    expect(outwardStrokeRadius(4, 0.5)).toBe(4.25)
    expect(outwardStrokeRadius(10, 0)).toBe(10)
  })

  it('builds exact SVG paths for circle, square, triangle, and rhombus', () => {
    expect(shapeSvgPath('square', 100, 50, 10)).toBe('M90 40H110V60H90Z')
    expect(shapeSvgPath('triangle', 100, 50, 10)).toBe('M100 41.34L110 58.66L90 58.66Z')
    expect(shapeSvgPath('rhombus', 100, 50, 10)).toBe('M100 40L110 50L100 60L90 50Z')
    expect(shapeSvgPath('circle', 100, 50, 10)).toContain('A10 10 0 1 0')
  })

  it('builds pie wedges for full circle, 50/50, and 70/20/10 (>180° and <180°)', () => {
    const full = pieWedgePath(50, 50, 10, -Math.PI / 2, Math.PI * 1.5)
    expect(full).toContain('A10 10 0 1 0')

    const large70 = pieWedgePath(50, 50, 10, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * 0.7)
    expect(large70).toContain('A10 10 0 1 1')

    const small20 = pieWedgePath(50, 50, 10, 0, Math.PI * 2 * 0.2)
    expect(small20).toContain('A10 10 0 0 1')

    const half = pieWedgePath(50, 50, 10, -Math.PI / 2, Math.PI / 2)
    expect(half).toBe('M50 50L50 40A10 10 0 0 1 50 60Z')
  })

  it('builds open arcs for cluster composition rings', () => {
    const quarter = arcPath(100, 100, 15, -Math.PI / 2, 0)
    expect(quarter).toBe('M100 85A15 15 0 0 1 115 100')
    const major = arcPath(100, 100, 15, -Math.PI / 2, Math.PI)
    expect(major).toContain('A15 15 0 1 1')
  })

  it('builds polygon, multipolygon (with holes), and polyline paths', () => {
    const poly = polygonPath([
      [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]],
      [[2, 2], [4, 2], [4, 4], [2, 4], [2, 2]],
    ])
    expect(poly).toBe('M0 0L10 0L10 10L0 10ZM2 2L4 2L4 4L2 4Z')
    const multi = multiPolygonPath([[[[0, 0], [1, 0], [1, 1]]], [[[5, 5], [6, 5], [6, 6]]]])
    expect(multi).toBe('M0 0L1 0L1 1ZM5 5L6 5L6 6Z')
    expect(polylinePath([[1, 2], [3.456, 4.5]])).toBe('M1 2L3.46 4.5')
  })

  it('emits stacked halo text without paint-order or dominant-baseline and halos before foreground', () => {
    const xml = stackedHaloText({
      x: 120,
      y: 80,
      lines: ['Anangu Boca', 'del Rio'],
      lineHeight: 14.4,
      fontSize: 12,
      fill: '#1d2b28',
      haloColor: 'rgba(255, 255, 255, 0.92)',
      haloWidth: 3,
    })
    expect(xml).not.toContain('paint-order')
    expect(xml).not.toContain('dominant-baseline')
    expect(xml).not.toContain('rgba(')
    const firstHaloIdx = xml.indexOf('fill="none"')
    const firstFillIdx = xml.indexOf('fill="#1d2b28"')
    expect(firstHaloIdx).toBeGreaterThanOrEqual(0)
    expect(firstFillIdx).toBeGreaterThan(firstHaloIdx)
    // Two lines spaced by 14.4 px, and halo opacity 0.92 not double-multiplied
    expect(xml).toContain('stroke-opacity="0.92"')
    const yMatches = [...xml.matchAll(/\by="([\d.]+)"/g)].map(m => Number(m[1]))
    expect(yMatches).toHaveLength(4)
    expect(yMatches[1] - yMatches[0]).toBeCloseTo(14.4, 2)
  })
})
