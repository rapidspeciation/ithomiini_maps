import { describe, expect, it } from 'vitest'
import { SDM_ZONE, SUITABILITY_MIN, SUITABILITY_RAMPS, colorbarStops, compositedColor, novelClimateColor, novelHatch, suitabilityColor, suitabilityLabel, zoneColor, zoneKeyColors } from '../suitabilityRamp'

const luminance = rgb => rgb.map(v => v / 255).map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0)
const steps = Array.from({ length: 19 }, (_, i) => 0.1 + i * 0.05)

describe('prediction zones', () => {
  it('keeps the core ramp, mutes analogous climate and never colours novel climate by suitability', () => {
    for (const dark of [false, true]) {
      const core = zoneColor('warm', 0.8, SDM_ZONE.CORE, 5, 5, dark)
      expect(core).toEqual(suitabilityColor('warm', 0.8, dark))
      expect(zoneColor('warm', 0.8, SDM_ZONE.ANALOG, 5, 5, dark)).toEqual([...core.slice(0, 3), 0.55])
      for (const ramp of SUITABILITY_RAMPS) {
        for (const value of [0, 0.5, 1]) expect(zoneColor(ramp, value, SDM_ZONE.NOVEL, 5, 9, dark)).toEqual(novelClimateColor(5, 9, dark))
      }
    }
    expect(zoneColor('warm', 1, SDM_ZONE.NODATA, 0, 0)[3]).toBe(0)
  })

  it('hatches along both diagonals', () => {
    const isLine = (x, y) => novelClimateColor(x, y)[3] > 0.5
    for (const shift of [0, 12, 60]) {
      for (let i = 0; i < 12; i++) {
        expect(isLine(shift + i, i)).toBe(true)
        expect(isLine(shift + i, 60 - i)).toBe(true)
      }
    }
    expect(isLine(6, 0)).toBe(false)
    expect(isLine(0, 6)).toBe(false)
  })

  it('gives two species opposite diagonals that together make the cross', () => {
    expect([novelHatch(0, 1), novelHatch(0, 2), novelHatch(1, 2)]).toEqual(['x', '/', '\\'])
    const isLine = (x, y, hatch) => novelClimateColor(x, y, false, hatch)[3] > 0.5
    for (let y = 0; y < 24; y++) {
      for (let x = 0; x < 24; x++) {
        expect(isLine(x, y, '/') || isLine(x, y, '\\')).toBe(isLine(x, y, 'x'))
      }
      // Rows run down: '/' moves left and '\\' moves right.
      expect(isLine(60 - y, y, '/')).toBe(true)
      expect(isLine(60 + y, y, '\\')).toBe(true)
    }
    expect(isLine(5, 5, '/')).toBe(false)
    expect(isLine(7, 5, '\\')).toBe(false)
  })

  it('labels the hover by zone, without a percentage for novel climate', () => {
    expect(suitabilityLabel({ value: 0.824, zone: SDM_ZONE.CORE })).toBe('82%')
    expect(suitabilityLabel({ value: 0.824, zone: SDM_ZONE.ANALOG })).toBe('82% (outside 3\u00b0 range)')
    expect(suitabilityLabel({ value: 0.824, zone: SDM_ZONE.NOVEL })).toBe('Novel climate (extrapolation)')
  })

  it('gives the key one core and one analog colour per species', () => {
    const key = zoneKeyColors(2, { opacity: 0.6 })
    expect(key.core).toHaveLength(2)
    expect(new Set([...key.core, ...key.analog, key.novel.line, key.novel.tint]).size).toBe(6)
  })
})

describe('suitability ramp', () => {
  it('is transparent below the display cut, fades in to 0.3 and is solid after it', () => {
    expect(suitabilityColor('warm', SUITABILITY_MIN - 0.001)[3]).toBe(0)
    expect(suitabilityColor('warm', NaN)[3]).toBe(0)
    expect(suitabilityColor('warm', SUITABILITY_MIN)[3]).toBeCloseTo(0.35)
    expect(suitabilityColor('warm', 0.3)[3]).toBe(1)
    expect(suitabilityColor('warm', 1).slice(0, 3)).toEqual([140, 60, 0])
  })

  it('composites the ramp over land with the fade and the layer opacity', () => {
    expect(compositedColor('warm', 0, { opacity: 0.6 })).toEqual([250, 250, 248])
    // 140 * 0.6 + 250 * 0.4, and so on.
    expect(compositedColor('warm', 1, { opacity: 0.6 })).toEqual([184, 136, 99])
    expect(compositedColor('warm', 1, { opacity: 0.6, dark: true })).toEqual([159, 147, 116])
  })

  it('gets steadily darker on light land and steadily brighter on dark land', () => {
    for (const ramp of SUITABILITY_RAMPS) {
      for (const dark of [false, true]) {
        const values = steps.map(value => luminance(compositedColor(ramp, value, { dark, opacity: 0.6 })))
        for (let i = 1; i < values.length; i++) expect((values[i] - values[i - 1]) * (dark ? 1 : -1), `${ramp} ${dark} ${steps[i]}`).toBeGreaterThan(0)
      }
    }
  })

  it('gives the colorbar the colours of the map, with a step where the map starts drawing', () => {
    const stops = colorbarStops('warm', { opacity: 0.6 })
    const land = 'rgb(250,250,248)'
    expect(stops.slice(0, 2)).toEqual([{ offset: 0, color: land }, { offset: SUITABILITY_MIN, color: land }])
    expect(stops[2].offset).toBe(SUITABILITY_MIN)
    expect(stops[2].color).not.toBe(land)
    expect(stops.at(-1)).toEqual({ offset: 1, color: 'rgb(184,136,99)' })
  })
})
