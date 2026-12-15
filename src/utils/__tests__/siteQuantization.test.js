import { describe, expect, it } from 'vitest'
import { OTHER_COLOR } from '../colorPlan'
import { foldMinorSegments } from '../sites'
import {
  PIE_STEPS,
  quantizeMergedGroupCounts,
  quantizePieSegments,
  resolveMergedPieSegments,
  resolveUnmergedPieSegments,
} from '../siteQuantization'

describe('siteQuantization', () => {
  it('quantizes uneven 70/20/10 proportions into 24ths and normalizes sum to 1', () => {
    const raw = [
      { key: 'a', color: '#0072B2', count: 70, fraction: 0.7 },
      { key: 'b', color: '#E69F00', count: 20, fraction: 0.2 },
      { key: 'c', color: '#009E73', count: 10, fraction: 0.1 },
    ]
    const out = resolveUnmergedPieSegments(raw)
    expect(out).toHaveLength(3)
    // Math.round(0.7*24)=17, Math.round(0.2*24)=5, Math.round(0.1*24)=2 -> sum = 24
    expect(out[0].fraction).toBeCloseTo(17 / 24, 10)
    expect(out[1].fraction).toBeCloseTo(5 / 24, 10)
    expect(out[2].fraction).toBeCloseTo(2 / 24, 10)
    expect(out.reduce((sum, s) => sum + s.fraction, 0)).toBeCloseTo(1, 10)
  })

  it('enforces minimum 1/24th slice for tiny non-zero segments', () => {
    const out = quantizePieSegments([
      { color: '#111111', fraction: 0.99 },
      { color: '#222222', fraction: 0.01 },
    ])
    // 24 and 1 -> sum 25
    expect(out[0].fraction).toBeCloseTo(24 / 25, 10)
    expect(out[1].fraction).toBeCloseTo(1 / 25, 10)
  })

  it('folds minor segments under 10% into Other before 24th-quantizing for unmerged sites', () => {
    const raw = [
      { key: 'a', color: '#0072B2', count: 85, fraction: 0.85 },
      { key: 'b', color: '#E69F00', count: 9, fraction: 0.09 },
      { key: 'c', color: '#009E73', count: 6, fraction: 0.06 },
    ]
    const out = resolveUnmergedPieSegments(raw)
    expect(out).toHaveLength(2)
    expect(out[0].color).toBe('#0072B2')
    expect(out[1].color).toBe(OTHER_COLOR)
    // 0.85 -> 20, 0.15 -> 4 -> sum 24
    expect(out[0].fraction).toBeCloseTo(20 / 24, 10)
    expect(out[1].fraction).toBeCloseTo(4 / 24, 10)
  })

  it('keeps segments at exactly 10% boundary without folding', () => {
    const raw = [
      { key: 'a', color: '#0072B2', count: 90, fraction: 0.9 },
      { key: 'b', color: '#E69F00', count: 10, fraction: 0.1 },
    ]
    const out = resolveUnmergedPieSegments(raw)
    expect(out.map(s => s.color)).toEqual(['#0072B2', '#E69F00'])
  })

  it('matches merged marker order: quantize counts to 24ths first, then foldMinorSegments', () => {
    const colors = ['#0072B2', '#E69F00', '#009E73', OTHER_COLOR]
    // Counts where group 2 is 2/100 (2% < 10%) -> quantizes to 1/24 (4.17% < 10%) -> folds into Other
    const counts = [70, 20, 2, 8]
    const steps = quantizeMergedGroupCounts(counts, PIE_STEPS)
    expect(steps).toEqual([17, 5, 1, 2])
    const fromRaw = resolveMergedPieSegments(counts, colors)
    const fromSteps = resolveMergedPieSegments(steps, colors, { alreadyQuantized: true })
    expect(fromRaw).toEqual(fromSteps)

    // Compare directly against MapLibre drawMissingMergedPie logic
    const manual = foldMinorSegments(
      steps.map((count, index) => ({ color: colors[index], count })).filter(s => s.count > 0)
    )
    expect(fromRaw).toEqual(manual)
    expect(fromRaw.map(s => s.color)).toEqual(['#0072B2', '#E69F00', OTHER_COLOR])
    expect(fromRaw[0].fraction).toBeCloseTo(17 / 25, 10)
    expect(fromRaw[1].fraction).toBeCloseTo(5 / 25, 10)
    expect(fromRaw[2].fraction).toBeCloseTo(3 / 25, 10)
  })

  it('falls back to 100% OTHER_COLOR on empty inputs', () => {
    expect(resolveUnmergedPieSegments([])).toEqual([{ color: OTHER_COLOR, fraction: 1 }])
    expect(resolveMergedPieSegments([0, 0], ['#111111', '#222222'])).toEqual([{ color: OTHER_COLOR, fraction: 1 }])
  })
})
