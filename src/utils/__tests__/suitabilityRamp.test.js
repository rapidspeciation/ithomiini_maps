import { describe, expect, it } from 'vitest'
import { SUITABILITY_MIN, SUITABILITY_RAMPS, colorbarStops, compositedColor, suitabilityColor } from '../suitabilityRamp'

const luminance = rgb => rgb.map(v => v / 255).map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0)
const steps = Array.from({ length: 19 }, (_, i) => 0.1 + i * 0.05)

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
