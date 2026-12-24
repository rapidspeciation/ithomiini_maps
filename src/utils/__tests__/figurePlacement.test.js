import { describe, expect, it } from 'vitest'
import { anyOverlap, coversLess, legendColumn, legendCover } from '../figurePlacement'

describe('figure legend placement', () => {
  const box = { x: 0, y: 0, width: 80, height: 40 }
  it('counts the sites a legend touches, their records, and the habitat under it', () => {
    const markers = [
      { x: 20, y: 20, radius: 5, records: [1, 2, 3] },
      { x: 84, y: 20, radius: 5, records: [4] }, // its edge reaches under the legend
      { x: 200, y: 20, radius: 5, records: [5] },
    ]
    expect(legendCover([box], { markers })).toEqual({ sites: 2, records: 4, habitat: 0 })
    expect(legendCover([box], { markers: [], suitability: () => 0.5 }).habitat).toBeCloseTo(80 * 40 * 0.5)
    expect(legendCover([box], { markers: [], reserved: [{ x: 70, y: 30, width: 50, height: 50 }] }).habitat).toBe(100)
  })

  it('prefers a complete legend without overlaps, then fewer markers, records and habitat', () => {
    const cover = { cut: 0, records: 5, sites: 1, habitat: 100 }
    expect(coversLess(cover, { ...cover, cut: 1, records: 0 })).toBe(true)
    expect(coversLess({ ...cover, records: 40, sites: 0 }, cover)).toBe(true)
    expect(coversLess({ ...cover, records: 4 }, cover)).toBe(true)
    expect(coversLess({ ...cover, habitat: 50 }, cover)).toBe(true)
    expect(coversLess(cover, { ...cover })).toBe(false)
  })

  it('sees elements on top of each other, not touching ones', () => {
    expect(anyOverlap([box, { ...box, y: 40 }])).toBe(false)
    expect(anyOverlap([box, { ...box, y: 100 }, { ...box, y: 30 }])).toBe(true)
  })

  it('makes room beside the records only when neither side has it', () => {
    expect(legendColumn({ left: 150, right: 40 }, 140, 10)).toBeNull()
    // The free width moves to one side; the map keeps its scale while that is enough.
    expect(legendColumn({ left: 100, right: 100 }, 140, 10)).toEqual({ left: 140, right: 60 })
    expect(legendColumn({ left: 40, right: 60 }, 140, 10)).toEqual({ right: 140, left: 10 })
  })
})
