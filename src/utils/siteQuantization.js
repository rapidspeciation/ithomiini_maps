import { OTHER_COLOR } from './colorPlan'
import { foldMinorSegments } from './sites'

export const PIE_STEPS = 24

/**
 * Quantize already-folded pie segments into integer steps (minimum 1 step per
 * slice) and renormalize fractions so SVG pies match MapLibre's cached pie
 * sprites to the degree.
 */
export function quantizePieSegments(segments, resolution = PIE_STEPS) {
  if (!Array.isArray(segments) || segments.length === 0) {
    return [{ color: OTHER_COLOR, fraction: 1 }]
  }
  const quantized = segments.map(segment => ({
    ...segment,
    steps: Math.max(1, Math.round((Number(segment.fraction) || 0) * resolution)),
  }))
  const total = quantized.reduce((sum, segment) => sum + segment.steps, 0)
  return quantized.map(({ steps, ...segment }) => ({
    ...segment,
    fraction: steps / total,
  }))
}

/**
 * Resolve an ordinary unmerged site's pie segments: fold minor slices (< 10%
 * or beyond top 4) into Other, then quantize into 24ths.
 */
export function resolveUnmergedPieSegments(rawSegments, resolution = PIE_STEPS) {
  const folded = foldMinorSegments(rawSegments || [])
  const source = folded.length ? folded : [{ color: OTHER_COLOR, fraction: 1 }]
  return quantizePieSegments(source, resolution)
}

/**
 * Quantize per-color-group record counts for a merged marker into integer
 * 24th-steps (matching MapLibre's `mergedPieNameExpression` exactly).
 */
export function quantizeMergedGroupCounts(counts, resolution = PIE_STEPS) {
  const list = Array.isArray(counts) ? counts.map(value => Number(value) || 0) : []
  const total = Math.max(1, list.reduce((sum, count) => sum + count, 0))
  return list.map(count => (count > 0 ? Math.max(1, Math.round((resolution * count) / total)) : 0))
}

/**
 * Resolve a merged marker's pie segments from either raw per-group counts or
 * already-quantized 24th-steps: quantize first (if raw), then fold minor slices
 * into Other (matching MapLibre's `drawMissingMergedPie` exactly).
 */
export function resolveMergedPieSegments(countsOrSteps, colors = [], { alreadyQuantized = false, resolution = PIE_STEPS } = {}) {
  const steps = alreadyQuantized
    ? (Array.isArray(countsOrSteps) ? countsOrSteps.map(value => Number(value) || 0) : [])
    : quantizeMergedGroupCounts(countsOrSteps, resolution)
  const segments = steps
    .map((count, index) => ({ color: colors[index] || OTHER_COLOR, count }))
    .filter(segment => segment.count > 0)
  return segments.length ? foldMinorSegments(segments) : [{ color: OTHER_COLOR, fraction: 1 }]
}
